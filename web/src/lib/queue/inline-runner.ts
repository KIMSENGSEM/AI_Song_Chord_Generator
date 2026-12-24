import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";
import { after } from "next/server";
import { db } from "@/lib/db";
import { env } from "@/lib/env";
import { logger } from "@/lib/logger";
import { notifyJobFinished } from "@/lib/telegram/notify";
import { handlers } from "@/worker/handlers";
import { executeJob } from "@/worker/execute";
import { claimJobs, completeJob, failJob, recoverStaleJobs } from "./job-store";

/**
 * Serverless job runner: on Vercel there is no long-running worker process, so queued jobs are run
 * inside a function invocation (POST /api/internal/jobs/run, maxDuration 300 s). The same claim /
 * execute / record logic as src/worker is used, so the Postgres row stays the source of truth and
 * several concurrent runners are safe (claims use FOR UPDATE SKIP LOCKED).
 *
 * The runner is "kicked" right after a job is queued and when a page polls a user's pending jobs.
 * Outside Vercel (local dev, Docker) the regular `npm run worker` process is used instead.
 */
export const RUNNER_PATH = "/api/internal/jobs/run";
const SAFETY_MS = 20_000;

function errorMessage(err: unknown) {
  return err instanceof Error ? err.message : String(err);
}

/** Secret for the runner endpoint, derived from AUTH_SECRET (no extra env var to manage). */
export function runnerSecret(): string {
  return createHmac("sha256", env().AUTH_SECRET).update("inline-job-runner-v1").digest("base64url");
}

export function isRunnerAuthorized(header: string | null): boolean {
  const supplied = Buffer.from(header?.startsWith("Bearer ") ? header.slice(7) : "");
  const expected = Buffer.from(runnerSecret());
  return supplied.length === expected.length && timingSafeEqual(supplied, expected);
}

/** Run queued jobs one at a time until none are runnable or the time budget is nearly used. */
export async function runQueuedJobs(budgetMs: number): Promise<{ ran: number }> {
  const deadline = Date.now() + budgetMs;
  const prisma = db();
  try {
    await recoverStaleJobs(prisma, { staleSec: 90, uploadTimeoutSec: 60 * 60 });
  } catch (err) {
    logger.warn("runner.recover_failed", { error: errorMessage(err) });
  }

  let ran = 0;
  while (deadline - Date.now() > SAFETY_MS * 2) {
    const [job] = await claimJobs(prisma, 1);
    if (!job) break;
    const timeoutMs = Math.min(env().JOB_TIMEOUT_SEC * 1000, deadline - Date.now() - SAFETY_MS);
    const started = Date.now();
    logger.info("job.start", { jobId: job.id, type: job.type, attempt: job.attempts, runner: "inline" });
    const outcome = await executeJob(prisma, handlers, job, { timeoutMs, shutdownSignal: new AbortController().signal });
    const meta = { jobId: job.id, type: job.type, attempt: job.attempts, durationMs: Date.now() - started };
    try {
      if (outcome.kind === "completed") {
        await completeJob(prisma, job.id, outcome.result);
        logger.info("job.completed", meta);
        await notifyJobFinished(job.id).catch((err) => logger.warn("job.notify_failed", { jobId: job.id, error: errorMessage(err) }));
      } else {
        const error = outcome.kind === "shutdown" ? new Error("Runner stopped") : outcome.error;
        const permanent = outcome.kind === "error" && outcome.permanent;
        const r = await failJob(prisma, job, error, { permanent });
        logger.warn(outcome.kind === "timeout" ? "job.timeout" : "job.error", { ...meta, error: errorMessage(error), next: r.status });
        if (r.status === "FAILED") {
          await notifyJobFinished(job.id).catch((err) => logger.warn("job.notify_failed", { jobId: job.id, error: errorMessage(err) }));
        }
      }
    } catch (err) {
      // Recording failed; stale recovery requeues the job on a later run.
      logger.error("job.record_failed", { jobId: job.id, error: errorMessage(err) });
    }
    ran++;
  }
  return { ran };
}

let lastKickAt = 0;

/**
 * Ask a fresh function invocation to run queued jobs. Runs after the current response is sent
 * (`after`), so it never slows the request down. No-op outside Vercel, where the worker polls.
 */
export function kickJobRunner(reason: string, opts: { throttleMs?: number; immediate?: boolean } = {}): void {
  if (!process.env.VERCEL) return;
  const now = Date.now();
  if (opts.throttleMs && now - lastKickAt < opts.throttleMs) return;
  lastKickAt = now;
  const send = async () => {
    try {
      const res = await fetch(`${env().APP_URL.replace(/\/+$/, "")}${RUNNER_PATH}`, {
        method: "POST",
        headers: { authorization: `Bearer ${runnerSecret()}` },
        signal: AbortSignal.timeout(10_000),
      });
      logger.info("runner.kicked", { reason, status: res.status });
    } catch (err) {
      logger.warn("runner.kick_failed", { reason, error: errorMessage(err) });
    }
  };
  // Long-lived responses (SSE) would delay `after` until they close: send right away instead.
  if (opts.immediate) {
    void send();
    return;
  }
  try {
    after(send);
  } catch {
    // Not inside a request (e.g. a script): send directly.
    void send();
  }
}

/** Kick the runner if this user has a job waiting to run (used by job-status polling). */
export async function kickIfUserHasPendingJobs(userId: string, opts: { immediate?: boolean } = {}): Promise<void> {
  if (!process.env.VERCEL) return;
  const pending = await db().processingJob.count({
    where: { userId, status: "PENDING", runAfter: { lte: new Date() } },
  });
  if (pending > 0) kickJobRunner("poll", { throttleMs: 15_000, immediate: opts.immediate });
}
