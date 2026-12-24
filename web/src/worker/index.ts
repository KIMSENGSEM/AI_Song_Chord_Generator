/**
 * Background worker runtime (Platform team).
 *
 *   npm run worker       # production
 *   npm run worker:dev   # restarts on file changes
 *
 * Picks the queue driver like the app does (BullMQ when REDIS_URL is set, otherwise Postgres polling),
 * runs up to WORKER_CONCURRENCY jobs at once, aborts a job after JOB_TIMEOUT_SEC, and on SIGINT/SIGTERM
 * stops taking work, aborts running jobs' ctx.signal and puts unfinished jobs back in the queue.
 * Started through ./preload.mjs so modules guarded by `server-only` can be imported here.
 */
import { randomBytes } from "node:crypto";
import { hostname } from "node:os";
import { db } from "@/lib/db";
import { env } from "@/lib/env";
import { logger } from "@/lib/logger";
import { queueDriver } from "@/lib/queue";
import { completeJob, failJob, releaseJob, startJob, type ClaimedJob } from "@/lib/queue/job-store";
import { runPostgresConsumer } from "@/lib/queue/postgres-driver";
import { readMaxAttempts } from "@/lib/queue/backoff";
import { handlers } from "./handlers";
import { executeJob, type ExecOutcome } from "./execute";
import { notifyJobFinished } from "@/lib/telegram/notify";

/** Tell the user on Telegram (if linked) once a job reaches a terminal state. Never throws. */
function notifyFinished(jobId: string) {
  notifyJobFinished(jobId).catch((err) => logger.warn("job.notify_failed", { jobId, error: String(err) }));
}

const workerId = `${hostname()}:${process.pid}:${randomBytes(3).toString("hex")}`;
const SHUTDOWN_GRACE_MS = 30_000;

function errorMessage(err: unknown) {
  return err instanceof Error ? err.message : String(err);
}

async function main() {
  const cfg = env();
  const prisma = db();
  const driver = queueDriver();
  const timeoutMs = cfg.JOB_TIMEOUT_SEC * 1000;
  const shutdown = new AbortController();

  logger.info("worker.start", { workerId, driver, concurrency: cfg.WORKER_CONCURRENCY, jobTimeoutSec: cfg.JOB_TIMEOUT_SEC });

  let stopping = false;
  let finished: Promise<void> = Promise.resolve();
  const stop = (signal: string) => {
    if (stopping) {
      logger.warn("worker.force_exit", { signal });
      process.exit(1);
    }
    stopping = true;
    logger.info("worker.stopping", { signal });
    shutdown.abort();
    const force = setTimeout(() => {
      logger.error("worker.shutdown_timeout", { graceMs: SHUTDOWN_GRACE_MS });
      process.exit(1);
    }, SHUTDOWN_GRACE_MS);
    force.unref();
    finished
      .then(() => prisma.$disconnect())
      .then(() => {
        logger.info("worker.stopped", { workerId });
        process.exit(0);
      })
      .catch((err) => {
        logger.error("worker.shutdown_failed", { error: errorMessage(err) });
        process.exit(1);
      });
  };
  process.on("SIGINT", () => stop("SIGINT"));
  process.on("SIGTERM", () => stop("SIGTERM"));

  const exec = async (job: ClaimedJob): Promise<ExecOutcome> => {
    const started = Date.now();
    logger.info("job.start", { jobId: job.id, type: job.type, attempt: job.attempts, workerId });
    const outcome = await executeJob(prisma, handlers, job, { timeoutMs, shutdownSignal: shutdown.signal });
    const meta = { jobId: job.id, type: job.type, attempt: job.attempts, durationMs: Date.now() - started };
    if (outcome.kind === "completed") logger.info("job.completed", meta);
    else if (outcome.kind === "shutdown") logger.warn("job.interrupted", meta);
    else logger.warn(outcome.kind === "timeout" ? "job.timeout" : "job.error", { ...meta, error: errorMessage(outcome.error) });
    return outcome;
  };

  if (driver === "postgres") {
    finished = runPostgresConsumer({
      prisma,
      concurrency: cfg.WORKER_CONCURRENCY,
      signal: shutdown.signal,
      // Heartbeats run every 15 s; allow a few missed beats before requeueing.
      staleSec: 90,
      run: async (job) => {
        try {
          const outcome = await exec(job);
          if (outcome.kind === "completed") {
            await completeJob(prisma, job.id, outcome.result);
            notifyFinished(job.id);
          } else if (outcome.kind === "shutdown") await releaseJob(prisma, job.id);
          else {
            const permanent = outcome.kind === "error" && outcome.permanent;
            const r = await failJob(prisma, job, outcome.error, { permanent });
            if (r.status === "FAILED") notifyFinished(job.id);
            logger.info(r.status === "FAILED" ? "job.failed" : "job.retry_scheduled", {
              jobId: job.id,
              ...(r.status === "PENDING" ? { retryInMs: r.retryInMs } : {}),
            });
          }
        } catch (err) {
          // Recording the outcome failed (DB down?). Stale recovery will requeue the job later.
          logger.error("job.record_failed", { jobId: job.id, error: errorMessage(err) });
        }
      },
    });
    await finished;
    return;
  }

  // BullMQ: Redis delivers "run <jobId>" messages; the row is still the source of truth.
  const { createBullWorker, UnrecoverableError } = await import("@/lib/queue/bullmq-driver");
  const worker = createBullWorker(async (bullJob) => {
    const attempt = bullJob.attemptsMade + 1;
    const job = await startJob(prisma, bullJob.data.jobId, attempt);
    if (!job) {
      logger.warn("job.skipped", { jobId: bullJob.data.jobId, reason: "row missing or not runnable" });
      return null;
    }
    const outcome = await exec(job);
    if (outcome.kind === "completed") {
      await completeJob(prisma, job.id, outcome.result);
      notifyFinished(job.id);
      return outcome.result;
    }
    if (outcome.kind === "shutdown") {
      await releaseJob(prisma, job.id);
      throw new Error("Worker shutting down"); // BullMQ retries it
    }
    const permanent = outcome.kind === "error" && outcome.permanent;
    const lastAttempt = attempt >= readMaxAttempts(job.payload);
    const r = await failJob(prisma, job, outcome.error, { permanent, externalRetry: true });
    const msg = errorMessage(outcome.error);
    if (r.status === "FAILED" || lastAttempt) {
      notifyFinished(job.id);
      throw new UnrecoverableError(msg);
    }
    throw new Error(msg);
  }, cfg.WORKER_CONCURRENCY);
  worker.on("error", (err) => logger.error("worker.bullmq_error", { error: errorMessage(err) }));

  // Stale-row recovery also matters with BullMQ (e.g. abandoned UPLOADING rows).
  const { recoverStaleJobs } = await import("@/lib/queue/job-store");
  const recovery = setInterval(() => {
    recoverStaleJobs(prisma, { staleSec: 90, uploadTimeoutSec: 3600, processing: false }).catch((err) =>
      logger.error("queue.recovery_failed", { error: errorMessage(err) }),
    );
  }, 60_000);

  finished = new Promise<void>((resolve) => {
    shutdown.signal.addEventListener("abort", () => {
      clearInterval(recovery);
      worker.close().then(resolve, resolve);
    });
  });
  await finished;
}

main().catch((err) => {
  logger.error("worker.crashed", { error: errorMessage(err) });
  process.exit(1);
});
