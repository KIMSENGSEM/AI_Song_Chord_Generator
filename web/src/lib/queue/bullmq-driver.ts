/**
 * BullMQ driver (used when REDIS_URL is set). Redis only carries "run job <id>" messages and retry
 * timing; the processing_jobs row stays the source of truth for status, progress and results.
 */
import { Queue, UnrecoverableError, Worker, type Job } from "bullmq";
import { getRedis } from "@/lib/redis";
import { BACKOFF_BASE_MS } from "./backoff";

export const QUEUE_NAME = "processing-jobs";

export interface BullJobData {
  jobId: string;
}

const g = globalThis as unknown as { platformBullQueue?: Queue<BullJobData> };

function queue(): Queue<BullJobData> {
  const connection = getRedis();
  if (!connection) throw new Error("REDIS_URL is not set");
  g.platformBullQueue ??= new Queue<BullJobData>(QUEUE_NAME, { connection });
  return g.platformBullQueue;
}

/** Enqueue a message for an existing row. Uses the row id as the BullMQ job id (idempotent). */
export async function bullDispatch(row: { id: string; type: string }, maxAttempts: number): Promise<string> {
  const job = await queue().add(
    row.type,
    { jobId: row.id },
    {
      jobId: row.id,
      attempts: maxAttempts,
      backoff: { type: "exponential", delay: BACKOFF_BASE_MS },
      removeOnComplete: { age: 24 * 3600, count: 1000 },
      removeOnFail: { age: 7 * 24 * 3600 },
    },
  );
  return job.id ?? row.id;
}

/** Remove a finished BullMQ job so the same id can be dispatched again (manual retry). */
export async function bullRemove(jobId: string): Promise<void> {
  const job = await queue().getJob(jobId);
  if (job) await job.remove().catch(() => undefined);
}

export type BullProcessor = (job: Job<BullJobData>, signal: AbortSignal | undefined) => Promise<unknown>;

export function createBullWorker(processor: BullProcessor, concurrency: number): Worker<BullJobData> {
  const connection = getRedis();
  if (!connection) throw new Error("REDIS_URL is not set");
  return new Worker<BullJobData>(QUEUE_NAME, (job, _token, signal) => processor(job, signal), {
    connection,
    concurrency,
  });
}

export { UnrecoverableError };
