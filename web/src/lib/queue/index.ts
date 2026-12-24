/**
 * Job queue entry point (Platform team). Import `enqueueJob` from "@/lib/queue".
 *
 * enqueueJob creates the processing_jobs row (status PENDING, payload, songId/chordSheetId) and
 * dispatches it: BullMQ when REDIS_URL is set, otherwise the worker picks it up from Postgres
 * (SELECT … FOR UPDATE SKIP LOCKED). Run the worker with `npm run worker`.
 */
import "server-only";
import type { Prisma } from "@/generated/prisma/client";
import type { JobStatus, JobType } from "@/generated/prisma/enums";
import { db } from "@/lib/db";
import { logger } from "@/lib/logger";
import type { EnqueueOptions, JobPayloads } from "./types";
import { DEFAULT_MAX_ATTEMPTS, MAX_ATTEMPTS_KEY, readMaxAttempts } from "./backoff";

export { PermanentJobError } from "./types";
export type { EnqueueOptions, JobContext, JobHandler, JobPayloads, JobResults } from "./types";

export type QueueDriver = "bullmq" | "postgres";
export const queueDriver = (): QueueDriver => (process.env.REDIS_URL ? "bullmq" : "postgres");

type Tx = Prisma.TransactionClient;

function storedPayload<T extends JobType>(payload: JobPayloads[T], opts?: EnqueueOptions) {
  const max = opts?.maxAttempts;
  if (max !== undefined && (!Number.isInteger(max) || max < 1 || max > 20)) throw new Error("maxAttempts must be 1–20");
  return (max && max !== DEFAULT_MAX_ATTEMPTS ? { ...payload, [MAX_ATTEMPTS_KEY]: max } : { ...payload }) as Prisma.InputJsonObject;
}

/**
 * Create the job row inside an existing transaction (so it commits together with e.g. the song).
 * Call `dispatchJob(id)` AFTER the transaction commits. Use status "UPLOADING" when the input file
 * is still being uploaded; `markUploaded` then moves it to PENDING and dispatches it.
 */
export async function createJobRow<T extends JobType>(
  tx: Tx,
  userId: string,
  type: T,
  payload: JobPayloads[T],
  opts?: EnqueueOptions & { status?: Extract<JobStatus, "PENDING" | "UPLOADING"> },
): Promise<{ jobId: string }> {
  if (!opts?.songId === !opts?.chordSheetId) throw new Error("enqueueJob needs exactly one of songId or chordSheetId");
  const row = await tx.processingJob.create({
    data: {
      userId,
      type,
      status: opts?.status ?? "PENDING",
      payload: storedPayload(payload, opts),
      songId: opts?.songId ?? null,
      chordSheetId: opts?.chordSheetId ?? null,
    },
    select: { id: true },
  });
  return { jobId: row.id };
}

/**
 * Hand a PENDING row to the active driver. Postgres: the worker polls; on Vercel (no worker
 * process) the serverless runner is kicked instead — see ./inline-runner.ts.
 */
export async function dispatchJob(jobId: string): Promise<void> {
  if (queueDriver() !== "bullmq") {
    if (process.env.VERCEL) {
      const { kickJobRunner } = await import("./inline-runner");
      kickJobRunner(`dispatch:${jobId}`);
    }
    return;
  }
  const row = await db().processingJob.findUnique({ where: { id: jobId }, select: { id: true, type: true, payload: true } });
  if (!row) return;
  const { bullDispatch } = await import("./bullmq-driver");
  const queueJobId = await bullDispatch(row, readMaxAttempts(row.payload));
  await db().processingJob.update({ where: { id: jobId }, data: { queueJobId } });
}

/** Create a PENDING job and dispatch it. */
export async function enqueueJob<T extends JobType>(
  userId: string,
  type: T,
  payload: JobPayloads[T],
  opts?: EnqueueOptions,
): Promise<{ jobId: string }> {
  const { jobId } = await createJobRow(db(), userId, type, payload, opts);
  await dispatchJob(jobId);
  logger.info("queue.enqueued", { jobId, type, driver: queueDriver() });
  return { jobId };
}

/** UPLOADING → PENDING, then dispatch. Returns false if the job is not the user's or not UPLOADING. */
export async function markUploaded(userId: string, jobId: string): Promise<boolean> {
  const { count } = await db().processingJob.updateMany({
    where: { id: jobId, userId, status: "UPLOADING" },
    data: { status: "PENDING", runAfter: new Date() },
  });
  if (count === 0) return false;
  await dispatchJob(jobId);
  return true;
}

/** Retry a FAILED job owned by the user from attempt 1. Returns false when not allowed. */
export async function retryJob(userId: string, jobId: string): Promise<boolean> {
  const { count } = await db().processingJob.updateMany({
    where: { id: jobId, userId, status: "FAILED" },
    data: { status: "PENDING", attempts: 0, progress: 0, errorMessage: null, result: undefined, runAfter: new Date(), startedAt: null, finishedAt: null },
  });
  if (count === 0) return false;
  if (queueDriver() === "bullmq") {
    const { bullRemove } = await import("./bullmq-driver");
    await bullRemove(jobId);
  }
  await dispatchJob(jobId);
  logger.info("queue.retried", { jobId });
  return true;
}
