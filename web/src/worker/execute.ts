/**
 * Runs one job's handler with a JobContext: throttled progress writes, heartbeat, per-job timeout and
 * shutdown abort. Returns an outcome; the caller (driver glue in ./index.ts) records it on the row.
 */
import type { PrismaClient } from "@/generated/prisma/client";
import type { JobType } from "@/generated/prisma/enums";
import { clampProgress, handlerPayload } from "@/lib/queue/backoff";
import { heartbeat, writeProgress, type ClaimedJob } from "@/lib/queue/job-store";
import type { JobContext, JobHandler } from "@/lib/queue/types";
import { logger } from "@/lib/logger";

export type ExecOutcome =
  | { kind: "completed"; result: unknown }
  | { kind: "error"; error: unknown; permanent: boolean }
  | { kind: "timeout"; error: Error }
  | { kind: "shutdown" };

export interface ExecOptions {
  timeoutMs: number;
  shutdownSignal: AbortSignal;
  progressIntervalMs?: number;
  heartbeatMs?: number;
  /** After an abort, how long to wait for the handler to settle before giving up on it. */
  abortGraceMs?: number;
}

export function isPermanentError(err: unknown): boolean {
  return err instanceof Error && err.name === "PermanentJobError";
}

/** Throttled progress writer: at most one write per interval, always keeps the latest value. */
export function createProgressReporter(write: (pct: number) => Promise<void>, intervalMs: number) {
  let last = -1;
  let pending: number | null = null;
  let lastWriteAt = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let chain = Promise.resolve();

  const flush = () => {
    timer = null;
    if (pending === null || pending === last) return chain;
    const value = pending;
    pending = null;
    last = value;
    lastWriteAt = Date.now();
    chain = chain.then(() => write(value)).catch((err) => {
      logger.warn("job.progress_write_failed", { error: err instanceof Error ? err.message : String(err) });
    });
    return chain;
  };

  return {
    report(pct: number): Promise<void> {
      pending = clampProgress(pct);
      const wait = intervalMs - (Date.now() - lastWriteAt);
      if (wait <= 0) return flush();
      timer ??= setTimeout(flush, wait);
      return Promise.resolve();
    },
    /** Stop the timer without writing (the final status write supersedes progress). */
    cancel() {
      if (timer) clearTimeout(timer);
      timer = null;
      pending = null;
      return chain;
    },
  };
}

export async function executeJob(
  prisma: PrismaClient,
  handlers: { [T in JobType]: JobHandler<T> },
  job: ClaimedJob,
  opts: ExecOptions,
): Promise<ExecOutcome> {
  const handler = handlers[job.type] as JobHandler<JobType> | undefined;
  if (!handler) return { kind: "error", error: new Error(`No handler for job type ${job.type}`), permanent: true };

  const ctrl = new AbortController();
  const timeoutError = new Error(`Job timed out after ${Math.round(opts.timeoutMs / 1000)}s`);
  const onShutdown = () => ctrl.abort(new Error("Worker shutting down"));
  if (opts.shutdownSignal.aborted) return { kind: "shutdown" };
  opts.shutdownSignal.addEventListener("abort", onShutdown, { once: true });
  const timeout = setTimeout(() => ctrl.abort(timeoutError), opts.timeoutMs);
  const beat = setInterval(() => {
    heartbeat(prisma, job.id).catch(() => undefined);
  }, opts.heartbeatMs ?? 15_000);
  const progress = createProgressReporter((pct) => writeProgress(prisma, job.id, pct), opts.progressIntervalMs ?? 1000);

  const ctx: JobContext<JobType> = {
    jobId: job.id,
    userId: job.userId,
    payload: handlerPayload(job.payload),
    attempt: job.attempts,
    progress: (pct) => progress.report(pct),
    signal: ctrl.signal,
  };

  const run = Promise.resolve().then(() => handler(ctx));
  run.catch(() => undefined); // observed below; avoid unhandled rejection if we stop waiting
  const aborted = new Promise<"aborted">((resolve) => {
    if (ctrl.signal.aborted) resolve("aborted");
    ctrl.signal.addEventListener("abort", () => resolve("aborted"), { once: true });
  });

  try {
    const first = await Promise.race([run.then((r) => ({ ok: true as const, r }), (e) => ({ ok: false as const, e })), aborted]);
    if (first !== "aborted") {
      if (first.ok) return { kind: "completed", result: first.r };
      // A handler that throws because its signal fired still counts as timeout/shutdown below.
      if (!ctrl.signal.aborted) return { kind: "error", error: first.e, permanent: isPermanentError(first.e) };
    } else {
      // Give a cooperative handler a moment to stop cleanly.
      const grace = new Promise((r) => setTimeout(r, opts.abortGraceMs ?? 5000));
      await Promise.race([run.catch(() => undefined), grace]);
    }
    return ctrl.signal.reason === timeoutError ? { kind: "timeout", error: timeoutError } : { kind: "shutdown" };
  } finally {
    clearTimeout(timeout);
    clearInterval(beat);
    opts.shutdownSignal.removeEventListener("abort", onShutdown);
    await progress.cancel();
  }
}
