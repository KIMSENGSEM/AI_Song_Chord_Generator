/**
 * Postgres queue driver: the worker polls processing_jobs with SELECT … FOR UPDATE SKIP LOCKED
 * (see claimJobs in ./job-store). No Redis needed. Also runs stale-job recovery periodically.
 */
import type { PrismaClient } from "@/generated/prisma/client";
import { logger } from "@/lib/logger";
import { claimJobs, recoverStaleJobs, type ClaimedJob } from "./job-store";

export interface PostgresConsumerOptions {
  prisma: PrismaClient;
  concurrency: number;
  /** Idle poll interval. */
  pollMs?: number;
  /** PROCESSING jobs without a heartbeat for this long are requeued. */
  staleSec?: number;
  /** UPLOADING jobs older than this are failed. */
  uploadTimeoutSec?: number;
  recoverEveryMs?: number;
  /** Runs one claimed job to completion (including writing its outcome). Must not throw. */
  run: (job: ClaimedJob) => Promise<void>;
  /** Stop claiming when aborted; the returned promise resolves once in-flight jobs settle. */
  signal: AbortSignal;
}

function sleep(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve) => {
    if (signal.aborted) return resolve();
    const t = setTimeout(done, ms);
    function done() {
      clearTimeout(t);
      signal.removeEventListener("abort", done);
      resolve();
    }
    signal.addEventListener("abort", done, { once: true });
  });
}

export async function runPostgresConsumer(opts: PostgresConsumerOptions): Promise<void> {
  const pollMs = opts.pollMs ?? 1000;
  const recoverEveryMs = opts.recoverEveryMs ?? 30_000;
  const inFlight = new Set<Promise<void>>();
  let lastRecovery = 0;
  let wake: (() => void) | null = null;

  while (!opts.signal.aborted) {
    try {
      if (Date.now() - lastRecovery >= recoverEveryMs) {
        lastRecovery = Date.now();
        const r = await recoverStaleJobs(opts.prisma, {
          staleSec: opts.staleSec ?? 120,
          uploadTimeoutSec: opts.uploadTimeoutSec ?? 3600,
        });
        if (r.requeued || r.failed || r.abandonedUploads) logger.warn("queue.recovered", r);
      }
      const free = opts.concurrency - inFlight.size;
      const claimed = free > 0 ? await claimJobs(opts.prisma, free) : [];
      for (const job of claimed) {
        const p = opts.run(job).finally(() => {
          inFlight.delete(p);
          wake?.();
        });
        inFlight.add(p);
      }
      if (claimed.length === free && free > 0) continue; // more work may be waiting
      // Idle or at capacity: wait for the poll interval or for a slot to free up.
      const ctrl = new AbortController();
      const onStop = () => ctrl.abort();
      opts.signal.addEventListener("abort", onStop, { once: true });
      wake = () => ctrl.abort();
      await sleep(pollMs, ctrl.signal);
      wake = null;
      opts.signal.removeEventListener("abort", onStop);
    } catch (err) {
      logger.error("queue.poll_failed", { error: err instanceof Error ? err.message : String(err) });
      await sleep(Math.max(pollMs, 5000), opts.signal);
    }
  }
  await Promise.allSettled([...inFlight]);
}
