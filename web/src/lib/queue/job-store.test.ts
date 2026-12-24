/**
 * Queue state machine against a real PostgreSQL (SKIP LOCKED needs the real thing).
 * Runs when TEST_DATABASE_URL points at a migrated database (best a throwaway one: stale-job recovery
 * is database-wide), e.g.
 *   npx prisma dev -n platform-db -d   →   TEST_DATABASE_URL=postgres://…/template1?sslmode=disable npm test
 */
import { PrismaPg } from "@prisma/adapter-pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PrismaClient } from "@/generated/prisma/client";
import type { JobHandler } from "./types";
import { PermanentJobError } from "./types";
import { claimJobs, completeJob, failJob, recoverStaleJobs, releaseJob, writeProgress } from "./job-store";
import { executeJob, createProgressReporter } from "@/worker/execute";

const url = process.env.TEST_DATABASE_URL;
const prisma = url ? new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) }) : (null as unknown as PrismaClient);

describe.skipIf(!url)("job store (Postgres)", () => {
  let userId: string;
  let songId: string;

  beforeAll(async () => {
    const user = await prisma.user.create({ data: { name: "queue-test" } });
    userId = user.id;
    songId = (await prisma.song.create({ data: { userId, title: "Queue test" } })).id;
  });
  afterAll(async () => {
    if (userId) await prisma.user.delete({ where: { id: userId } }); // cascades songs + jobs
    await prisma.$disconnect();
  });
  beforeEach(async () => {
    await prisma.processingJob.deleteMany({ where: { userId } });
  });
  // Test jobs are due "in the past" (year 2000) so they sort before any other row in the database,
  // and every claim asks for exactly as many jobs as the test created: other rows are never touched.
  const PAST = (offsetMs = 0) => new Date(Date.UTC(2000, 0, 1) + offsetMs);

  const mkJob = (data: Partial<{ runAfter: Date; payload: object; status: "PENDING" | "PROCESSING" | "UPLOADING"; attempts: number; createdAt: Date }> = {}) =>
    prisma.processingJob.create({
      data: { userId, songId, type: "AUDIO_ANALYSIS", payload: { songId, uploadId: "u" }, ...data },
    });

  it("claims due jobs oldest run_after first, skips future ones, marks PROCESSING", async () => {
    const later = await mkJob({ runAfter: PAST(5000) });
    await prisma.processingJob.update({ where: { id: later.id }, data: { progress: 30 } }); // left over from a crashed attempt
    const earlier = await mkJob({ runAfter: PAST(1000) });
    const future = await mkJob({ runAfter: new Date(Date.now() + 60_000) });
    const claimed = await claimJobs(prisma, 2);
    expect(claimed.map((j) => j.id)).toEqual([earlier.id, later.id]);
    expect(claimed[0]).toMatchObject({ userId, type: "AUDIO_ANALYSIS", attempts: 1 });
    const row = await prisma.processingJob.findUniqueOrThrow({ where: { id: earlier.id } });
    expect(row.status).toBe("PROCESSING");
    expect(row.startedAt).not.toBeNull();
    expect((await prisma.processingJob.findUniqueOrThrow({ where: { id: later.id } })).progress).toBe(0);
    expect((await prisma.processingJob.findUniqueOrThrow({ where: { id: future.id } })).status).toBe("PENDING");
  });

  it("never hands the same job to two concurrent claimers (SKIP LOCKED)", async () => {
    for (let i = 0; i < 12; i++) await mkJob({ runAfter: PAST(i) });
    const results = await Promise.all(Array.from({ length: 6 }, () => claimJobs(prisma, 2)));
    const ids = results.flat().map((j) => j.id);
    expect(ids.length).toBe(12);
    expect(new Set(ids).size).toBe(12);
  });

  it("retries with exponential backoff, then fails after max attempts", async () => {
    await mkJob({ runAfter: PAST() });
    let [job] = await claimJobs(prisma, 1);
    const r1 = await failJob(prisma, job, new Error("transient"), { permanent: false, random: () => 0.5 });
    expect(r1).toEqual({ status: "PENDING", retryInMs: 5000 });
    let row = await prisma.processingJob.findUniqueOrThrow({ where: { id: job.id } });
    expect(row.status).toBe("PENDING");
    expect(row.errorMessage).toBe("Attempt 1 failed: transient");
    expect(row.runAfter.getTime() - Date.now()).toBeGreaterThan(3000);
    expect(row.runAfter.getTime() - Date.now()).toBeLessThan(7000);

    await prisma.processingJob.update({ where: { id: job.id }, data: { runAfter: PAST() } });
    [job] = await claimJobs(prisma, 1);
    expect(job.attempts).toBe(2);
    const r2 = await failJob(prisma, job, new Error("again"), { permanent: false, random: () => 0.5 });
    expect(r2).toEqual({ status: "PENDING", retryInMs: 10_000 });

    await prisma.processingJob.update({ where: { id: job.id }, data: { runAfter: PAST() } });
    [job] = await claimJobs(prisma, 1);
    expect(job.attempts).toBe(3);
    expect(await failJob(prisma, job, new Error("final"), { permanent: false })).toEqual({ status: "FAILED" });
    row = await prisma.processingJob.findUniqueOrThrow({ where: { id: job.id } });
    expect(row).toMatchObject({ status: "FAILED", errorMessage: "final", attempts: 3 });
    expect(row.finishedAt).not.toBeNull();
  });

  it("honours a per-job max attempts", async () => {
    await mkJob({ runAfter: PAST(), payload: { songId, uploadId: "u", __maxAttempts: 1 } });
    const [job] = await claimJobs(prisma, 1);
    expect(await failJob(prisma, job, new Error("x"), { permanent: false })).toEqual({ status: "FAILED" });
  });

  it("fails permanent errors immediately", async () => {
    await mkJob({ runAfter: PAST() });
    const [job] = await claimJobs(prisma, 1);
    expect(await failJob(prisma, job, new PermanentJobError("bad input"), { permanent: true })).toEqual({ status: "FAILED" });
  });

  it("completes with result and progress 100; progress writes are clamped", async () => {
    await mkJob({ runAfter: PAST() });
    const [job] = await claimJobs(prisma, 1);
    await writeProgress(prisma, job.id, 150);
    expect((await prisma.processingJob.findUniqueOrThrow({ where: { id: job.id } })).progress).toBe(100);
    await writeProgress(prisma, job.id, 40);
    await completeJob(prisma, job.id, { analysisId: "a", chordSheetId: "c" });
    const row = await prisma.processingJob.findUniqueOrThrow({ where: { id: job.id } });
    expect(row).toMatchObject({ status: "COMPLETED", progress: 100, result: { analysisId: "a", chordSheetId: "c" } });
  });

  it("releases a job on shutdown without counting the attempt", async () => {
    await mkJob({ runAfter: PAST() });
    const [job] = await claimJobs(prisma, 1);
    await releaseJob(prisma, job.id);
    const row = await prisma.processingJob.findUniqueOrThrow({ where: { id: job.id } });
    expect(row).toMatchObject({ status: "PENDING", attempts: 0 });
  });

  it("recovers stale PROCESSING jobs and abandoned uploads", async () => {
    const stale = await mkJob({ status: "PROCESSING", attempts: 1 });
    const exhausted = await mkJob({ status: "PROCESSING", attempts: 3 });
    const fresh = await mkJob({ status: "PROCESSING", attempts: 1 });
    const upload = await mkJob({ status: "UPLOADING", createdAt: new Date(Date.now() - 2 * 3600_000) });
    await prisma.$executeRaw`UPDATE processing_jobs SET updated_at = now() - interval '10 minutes' WHERE id IN (${stale.id}, ${exhausted.id})`;
    const r = await recoverStaleJobs(prisma, { staleSec: 120, uploadTimeoutSec: 3600 });
    // Counts include any other stale rows in the database, so only lower bounds are checked.
    expect(r.requeued).toBeGreaterThanOrEqual(1);
    expect(r.failed).toBeGreaterThanOrEqual(1);
    expect(r.abandonedUploads).toBeGreaterThanOrEqual(1);
    const status = async (id: string) => (await prisma.processingJob.findUniqueOrThrow({ where: { id } })).status;
    expect(await status(stale.id)).toBe("PENDING");
    expect(await status(exhausted.id)).toBe("FAILED");
    expect(await status(fresh.id)).toBe("PROCESSING");
    expect(await status(upload.id)).toBe("FAILED");
  });

  describe("executeJob (worker runtime)", () => {
    const run = async (handler: JobHandler<"AUDIO_ANALYSIS">, opts: { timeoutMs?: number; shutdown?: AbortController } = {}) => {
      await mkJob({ runAfter: PAST(), payload: { songId, uploadId: "u", __maxAttempts: 2 } });
      const [job] = await claimJobs(prisma, 1);
      const handlers = { AUDIO_ANALYSIS: handler } as never;
      const outcome = await executeJob(prisma, handlers, job, {
        timeoutMs: opts.timeoutMs ?? 5000,
        shutdownSignal: (opts.shutdown ?? new AbortController()).signal,
        progressIntervalMs: 50,
        abortGraceMs: 200,
      });
      return { job, outcome };
    };

    it("passes the payload without reserved keys and persists progress", async () => {
      let seen: unknown;
      const { job, outcome } = await run(async (ctx) => {
        seen = ctx.payload;
        await ctx.progress(37);
        await new Promise((r) => setTimeout(r, 120));
        return { analysisId: "a", chordSheetId: "c" };
      });
      expect(seen).toEqual({ songId, uploadId: "u" });
      expect(outcome).toEqual({ kind: "completed", result: { analysisId: "a", chordSheetId: "c" } });
      expect((await prisma.processingJob.findUniqueOrThrow({ where: { id: job.id } })).progress).toBe(37);
    });

    it("classifies PermanentJobError", async () => {
      const { outcome } = await run(async () => {
        throw new PermanentJobError("engine not configured");
      });
      expect(outcome).toMatchObject({ kind: "error", permanent: true });
    });

    it("times out a handler that ignores its signal", async () => {
      const started = Date.now();
      const { outcome } = await run(() => new Promise(() => {}), { timeoutMs: 300 });
      expect(outcome.kind).toBe("timeout");
      expect(Date.now() - started).toBeLessThan(2000);
    });

    it("aborts ctx.signal on shutdown", async () => {
      const shutdown = new AbortController();
      let aborted = false;
      setTimeout(() => shutdown.abort(), 100);
      const { outcome } = await run(
        (ctx) =>
          new Promise((_, reject) => {
            ctx.signal.addEventListener("abort", () => {
              aborted = true;
              reject(new Error("stopped"));
            });
          }),
        { shutdown },
      );
      expect(aborted).toBe(true);
      expect(outcome).toEqual({ kind: "shutdown" });
    });
  });
});

describe("createProgressReporter", () => {
  it("throttles writes and keeps the latest value", async () => {
    const writes: number[] = [];
    const p = createProgressReporter(async (v) => {
      writes.push(v);
    }, 100);
    await p.report(10);
    await p.report(20);
    await p.report(30);
    expect(writes).toEqual([10]);
    await new Promise((r) => setTimeout(r, 150));
    expect(writes).toEqual([10, 30]);
    await p.report(30); // unchanged value is not rewritten
    await new Promise((r) => setTimeout(r, 150));
    expect(writes).toEqual([10, 30]);
    await p.cancel();
  });
});
