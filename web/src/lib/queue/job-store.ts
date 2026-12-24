/**
 * State transitions of `processing_jobs` rows — the source of truth for status, progress and results
 * for both queue drivers. Functions take a PrismaClient so they run in Next, the worker and tests.
 *
 *   UPLOADING ─► PENDING ─► PROCESSING ─► COMPLETED
 *                   ▲            │
 *                   └── retry ◄──┴─► FAILED
 */
import type { PrismaClient } from "@/generated/prisma/client";
import type { JobType } from "@/generated/prisma/enums";
import { backoffMs, clampProgress, jobErrorMessage, readMaxAttempts } from "./backoff";

export interface ClaimedJob {
  id: string;
  userId: string;
  type: JobType;
  payload: unknown;
  /** 1-based attempt number of this run. */
  attempts: number;
}

/**
 * Postgres driver: atomically claim up to `limit` due PENDING jobs (FOR UPDATE SKIP LOCKED, oldest
 * run_after first) and mark them PROCESSING. Safe with any number of concurrent workers.
 */
export async function claimJobs(prisma: PrismaClient, limit: number): Promise<ClaimedJob[]> {
  if (limit <= 0) return [];
  const rows = await prisma.$queryRaw<
    { id: string; user_id: string; type: JobType; payload: unknown; attempts: number }[]
  >`
    WITH next AS (
      SELECT id FROM processing_jobs
      WHERE status = 'PENDING' AND run_after <= now()
      ORDER BY run_after ASC, created_at ASC
      LIMIT ${limit}
      FOR UPDATE SKIP LOCKED
    )
    , claimed AS (
      UPDATE processing_jobs AS j
      SET status = 'PROCESSING', attempts = j.attempts + 1, progress = 0, started_at = now(), finished_at = NULL, updated_at = now()
      FROM next
      WHERE j.id = next.id
      RETURNING j.id, j.user_id, j.type::text AS type, j.payload, j.attempts, j.run_after, j.created_at
    )
    SELECT id, user_id, type, payload, attempts FROM claimed ORDER BY run_after ASC, created_at ASC`;
  return rows.map((r) => ({ id: r.id, userId: r.user_id, type: r.type, payload: r.payload, attempts: r.attempts }));
}

/** BullMQ driver: mark a PENDING row PROCESSING for the given attempt. Returns null if the row is not runnable. */
export async function startJob(prisma: PrismaClient, jobId: string, attempt: number): Promise<ClaimedJob | null> {
  const rows = await prisma.$queryRaw<
    { id: string; user_id: string; type: JobType; payload: unknown; attempts: number }[]
  >`
    UPDATE processing_jobs
    SET status = 'PROCESSING', attempts = ${attempt}, progress = 0, started_at = now(), finished_at = NULL, updated_at = now()
    WHERE id = ${jobId} AND status IN ('PENDING', 'PROCESSING')
    RETURNING id, user_id, type::text AS type, payload, attempts`;
  const r = rows[0];
  return r ? { id: r.id, userId: r.user_id, type: r.type, payload: r.payload, attempts: r.attempts } : null;
}

/** Persist progress (and act as a heartbeat: updated_at is what stale-job recovery looks at). */
export async function writeProgress(prisma: PrismaClient, jobId: string, pct: number): Promise<void> {
  await prisma.$executeRaw`
    UPDATE processing_jobs SET progress = ${clampProgress(pct)}, updated_at = now()
    WHERE id = ${jobId} AND status = 'PROCESSING'`;
}

export async function heartbeat(prisma: PrismaClient, jobId: string): Promise<void> {
  await prisma.$executeRaw`UPDATE processing_jobs SET updated_at = now() WHERE id = ${jobId} AND status = 'PROCESSING'`;
}

export async function completeJob(prisma: PrismaClient, jobId: string, result: unknown): Promise<void> {
  await prisma.processingJob.updateMany({
    where: { id: jobId, status: "PROCESSING" },
    data: {
      status: "COMPLETED",
      progress: 100,
      result: (result ?? {}) as object,
      errorMessage: null,
      finishedAt: new Date(),
    },
  });
}

export type FailureOutcome = { status: "PENDING"; retryInMs: number } | { status: "FAILED" };

/**
 * Record a failed attempt. Permanent errors, or the last allowed attempt, end in FAILED; otherwise the
 * job goes back to PENDING with run_after = now + exponential backoff (Postgres driver), or just
 * PENDING when `externalRetry` is set (BullMQ schedules the retry itself).
 */
export async function failJob(
  prisma: PrismaClient,
  job: Pick<ClaimedJob, "id" | "attempts" | "payload">,
  error: unknown,
  opts: { permanent: boolean; externalRetry?: boolean; random?: () => number },
): Promise<FailureOutcome> {
  const message = jobErrorMessage(error);
  const maxAttempts = readMaxAttempts(job.payload);
  if (opts.permanent || job.attempts >= maxAttempts) {
    await prisma.$executeRaw`
      UPDATE processing_jobs SET status = 'FAILED', error_message = ${message}, finished_at = now(), updated_at = now()
      WHERE id = ${job.id} AND status = 'PROCESSING'`;
    return { status: "FAILED" };
  }
  const delay = opts.externalRetry ? 0 : backoffMs(job.attempts, opts.random);
  await prisma.$executeRaw`
    UPDATE processing_jobs
    SET status = 'PENDING', error_message = ${`Attempt ${job.attempts} failed: ${message}`},
        run_after = now() + (${delay}::int * interval '1 millisecond'), updated_at = now()
    WHERE id = ${job.id} AND status = 'PROCESSING'`;
  return { status: "PENDING", retryInMs: delay };
}

/** Put a job back without counting the attempt (worker shutting down mid-job). */
export async function releaseJob(prisma: PrismaClient, jobId: string): Promise<void> {
  await prisma.$executeRaw`
    UPDATE processing_jobs
    SET status = 'PENDING', attempts = GREATEST(attempts - 1, 0), run_after = now(), updated_at = now()
    WHERE id = ${jobId} AND status = 'PROCESSING'`;
}

/**
 * Recover jobs whose worker died: PROCESSING rows with no heartbeat for `staleSec` go back to PENDING
 * (or FAILED when out of attempts). UPLOADING rows older than `uploadTimeoutSec` (an abandoned
 * direct upload) become FAILED.
 */
export async function recoverStaleJobs(
  prisma: PrismaClient,
  opts: { staleSec: number; uploadTimeoutSec: number; /** false under BullMQ, which has its own stalled-job check. */ processing?: boolean },
): Promise<{ requeued: number; failed: number; abandonedUploads: number }> {
  let requeued = 0;
  let failed = 0;
  if (opts.processing !== false) {
  requeued = await prisma.$executeRaw`
    UPDATE processing_jobs
    SET status = 'PENDING', run_after = now(), updated_at = now(),
        error_message = 'Worker stopped responding; retrying'
    WHERE status = 'PROCESSING' AND updated_at < now() - (${opts.staleSec}::int * interval '1 second')
      AND attempts < COALESCE((payload->>'__maxAttempts')::int, 3)`;
  failed = await prisma.$executeRaw`
    UPDATE processing_jobs
    SET status = 'FAILED', finished_at = now(), updated_at = now(),
        error_message = 'Worker stopped responding and no attempts are left'
    WHERE status = 'PROCESSING' AND updated_at < now() - (${opts.staleSec}::int * interval '1 second')`;
  }
  const abandonedUploads = await prisma.$executeRaw`
    UPDATE processing_jobs
    SET status = 'FAILED', finished_at = now(), updated_at = now(), error_message = 'The upload was not completed'
    WHERE status = 'UPLOADING' AND created_at < now() - (${opts.uploadTimeoutSec}::int * interval '1 second')`;
  return { requeued, failed, abandonedUploads };
}
