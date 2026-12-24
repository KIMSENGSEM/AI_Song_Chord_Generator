import "server-only";
import type { JobStatus, JobType } from "@/generated/prisma/enums";
import { db } from "@/lib/db";

/** Public shape of a job (API, SSE and useJobStatus). Never includes the payload or queue internals. */
export interface JobStatusDto {
  id: string;
  type: JobType;
  status: JobStatus;
  progress: number;
  songId: string | null;
  chordSheetId: string | null;
  errorMessage: string | null;
  result: unknown;
  attempts: number;
  createdAt: string;
  updatedAt: string;
  finishedAt: string | null;
}

export const TERMINAL_STATUSES: readonly JobStatus[] = ["COMPLETED", "FAILED"];

const jobSelect = {
  id: true,
  type: true,
  status: true,
  progress: true,
  songId: true,
  chordSheetId: true,
  errorMessage: true,
  result: true,
  attempts: true,
  createdAt: true,
  updatedAt: true,
  finishedAt: true,
} as const;

type JobRow = {
  id: string;
  type: JobType;
  status: JobStatus;
  progress: number;
  songId: string | null;
  chordSheetId: string | null;
  errorMessage: string | null;
  result: unknown;
  attempts: number;
  createdAt: Date;
  updatedAt: Date;
  finishedAt: Date | null;
};

export function toJobDto(j: JobRow): JobStatusDto {
  return {
    ...j,
    result: j.result ?? null,
    createdAt: j.createdAt.toISOString(),
    updatedAt: j.updatedAt.toISOString(),
    finishedAt: j.finishedAt?.toISOString() ?? null,
  };
}

export async function getJobForUser(userId: string, jobId: string): Promise<JobStatusDto | null> {
  const j = await db().processingJob.findFirst({ where: { id: jobId, userId }, select: jobSelect });
  return j ? toJobDto(j) : null;
}

export async function getJobsForUser(userId: string, jobIds: string[]): Promise<JobStatusDto[]> {
  if (jobIds.length === 0) return [];
  const rows = await db().processingJob.findMany({ where: { id: { in: jobIds }, userId }, select: jobSelect });
  return rows.map(toJobDto);
}

export async function listActiveJobs(userId: string, limit = 10): Promise<(JobStatusDto & { songTitle: string | null })[]> {
  const rows = await db().processingJob.findMany({
    where: { userId, status: { in: ["PENDING", "UPLOADING", "PROCESSING"] } },
    orderBy: { createdAt: "desc" },
    take: limit,
    select: { ...jobSelect, song: { select: { title: true } } },
  });
  return rows.map(({ song, ...j }) => ({ ...toJobDto(j), songTitle: song?.title ?? null }));
}
