import "server-only";
import { db } from "@/lib/db";

/** All dashboard reads, scoped to one user. Never call without an authenticated userId. */
export async function getDashboardData(userId: string) {
  const prisma = db();
  const [totalSongs, totalPdfs, recentSongs, recentSheets, activeJobs] = await Promise.all([
    prisma.song.count({ where: { userId, deletedAt: null } }),
    prisma.generatedPdf.count({ where: { userId } }),
    prisma.song.findMany({
      where: { userId, deletedAt: null },
      orderBy: { createdAt: "desc" },
      take: 5,
      select: { id: true, title: true, artist: true, createdAt: true },
    }),
    prisma.chordSheet.findMany({
      where: { userId, deletedAt: null },
      orderBy: { updatedAt: "desc" },
      take: 5,
      select: { id: true, title: true, artist: true, mode: true, keySignature: true, updatedAt: true },
    }),
    prisma.processingJob.findMany({
      where: { userId, status: { in: ["PENDING", "UPLOADING", "PROCESSING"] } },
      orderBy: { createdAt: "desc" },
      take: 5,
      select: { id: true, type: true, status: true, progress: true, songId: true, song: { select: { title: true } } },
    }),
  ]);
  return { totalSongs, totalPdfs, recentSongs, recentSheets, activeJobs };
}

export type DashboardData = Awaited<ReturnType<typeof getDashboardData>>;
