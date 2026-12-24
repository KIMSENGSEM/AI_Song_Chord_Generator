import "server-only";
import type { Prisma } from "@/generated/prisma/client";
import { db } from "@/lib/db";
import { toJobDto, type JobStatusDto } from "./jobs";

export interface SongListQuery {
  q?: string;
  artist?: string;
  from?: Date;
  to?: Date;
  favoritesOnly?: boolean;
  page: number;
  pageSize: number;
}

export interface SongListItem {
  id: string;
  title: string;
  artist: string | null;
  durationMs: number | null;
  createdAt: string;
  isFavorite: boolean;
  latestJob: Pick<JobStatusDto, "id" | "status" | "progress" | "errorMessage"> | null;
  keySignature: string | null;
  bpm: number | null;
}

/** All reads are scoped to `userId` and exclude soft-deleted songs. */
export async function listSongs(userId: string, query: SongListQuery) {
  const where: Prisma.SongWhereInput = {
    userId,
    deletedAt: null,
    ...(query.q ? { title: { contains: query.q, mode: "insensitive" } } : {}),
    ...(query.artist ? { artist: { contains: query.artist, mode: "insensitive" } } : {}),
    ...(query.from || query.to
      ? { createdAt: { ...(query.from ? { gte: query.from } : {}), ...(query.to ? { lte: query.to } : {}) } }
      : {}),
    ...(query.favoritesOnly ? { favorites: { some: { userId } } } : {}),
  };
  const [total, rows] = await Promise.all([
    db().song.count({ where }),
    db().song.findMany({
      where,
      orderBy: { createdAt: "desc" },
      skip: (query.page - 1) * query.pageSize,
      take: query.pageSize,
      select: {
        id: true,
        title: true,
        artist: true,
        durationMs: true,
        createdAt: true,
        favorites: { where: { userId }, select: { id: true } },
        jobs: {
          where: { type: "AUDIO_ANALYSIS" },
          orderBy: { createdAt: "desc" },
          take: 1,
          select: { id: true, status: true, progress: true, errorMessage: true },
        },
        analyses: { orderBy: { createdAt: "desc" }, take: 1, select: { keySignature: true, bpm: true } },
      },
    }),
  ]);
  const items: SongListItem[] = rows.map((s) => ({
    id: s.id,
    title: s.title,
    artist: s.artist,
    durationMs: s.durationMs,
    createdAt: s.createdAt.toISOString(),
    isFavorite: s.favorites.length > 0,
    latestJob: s.jobs[0] ?? null,
    keySignature: s.analyses[0]?.keySignature ?? null,
    bpm: s.analyses[0]?.bpm ?? null,
  }));
  return { items, total, page: query.page, pageSize: query.pageSize, pageCount: Math.max(1, Math.ceil(total / query.pageSize)) };
}

/** Distinct artists for the library filter. */
export async function listArtists(userId: string): Promise<string[]> {
  const rows = await db().song.findMany({
    where: { userId, deletedAt: null, artist: { not: null } },
    distinct: ["artist"],
    orderBy: { artist: "asc" },
    select: { artist: true },
    take: 200,
  });
  return rows.map((r) => r.artist!).filter(Boolean);
}

export async function getSongDetail(userId: string, songId: string) {
  const s = await db().song.findFirst({
    where: { id: songId, userId, deletedAt: null },
    select: {
      id: true,
      title: true,
      artist: true,
      durationMs: true,
      createdAt: true,
      updatedAt: true,
      favorites: { where: { userId }, select: { id: true } },
      uploads: {
        orderBy: { createdAt: "desc" },
        take: 1,
        select: { id: true, originalFilename: true, mimeType: true, sizeBytes: true, checksumSha256: true, createdAt: true },
      },
      jobs: {
        orderBy: { createdAt: "desc" },
        take: 5,
        select: {
          id: true, type: true, status: true, progress: true, songId: true, chordSheetId: true, errorMessage: true,
          result: true, attempts: true, createdAt: true, updatedAt: true, finishedAt: true,
        },
      },
      analyses: {
        orderBy: { createdAt: "desc" },
        take: 1,
        select: {
          id: true,
          engine: true,
          engineVersion: true,
          keySignature: true,
          keyConfidence: true,
          bpm: true,
          timeSignature: true,
          createdAt: true,
          chords: {
            orderBy: { position: "asc" },
            select: { symbol: true, startMs: true, endMs: true, confidence: true, section: true },
          },
          progressions: {
            orderBy: { startMs: "asc" },
            select: { section: true, ordinal: true, startMs: true, endMs: true, chords: true },
          },
        },
      },
      chordSheets: {
        where: { deletedAt: null },
        orderBy: { updatedAt: "desc" },
        select: { id: true, title: true, mode: true, updatedAt: true },
      },
    },
  });
  if (!s) return null;
  const upload = s.uploads[0];
  return {
    id: s.id,
    title: s.title,
    artist: s.artist,
    durationMs: s.durationMs,
    createdAt: s.createdAt.toISOString(),
    updatedAt: s.updatedAt.toISOString(),
    isFavorite: s.favorites.length > 0,
    upload: upload
      ? {
          id: upload.id,
          originalFilename: upload.originalFilename,
          mimeType: upload.mimeType,
          sizeBytes: Number(upload.sizeBytes),
          checksumSha256: upload.checksumSha256,
          createdAt: upload.createdAt.toISOString(),
        }
      : null,
    jobs: s.jobs.map(toJobDto),
    analysis: s.analyses[0]
      ? { ...s.analyses[0], createdAt: s.analyses[0].createdAt.toISOString() }
      : null,
    chordSheets: s.chordSheets.map((c) => ({ ...c, updatedAt: c.updatedAt.toISOString() })),
  };
}

export type SongDetail = NonNullable<Awaited<ReturnType<typeof getSongDetail>>>;

/** Storage key of the song's latest upload, after the ownership check. */
export async function getSongAudio(userId: string, songId: string) {
  return db().songUpload.findFirst({
    where: { songId, song: { userId, deletedAt: null } },
    orderBy: { createdAt: "desc" },
    select: { storageKey: true, mimeType: true, originalFilename: true },
  });
}

export async function updateSong(userId: string, songId: string, data: { title?: string; artist?: string | null }) {
  const { count } = await db().song.updateMany({ where: { id: songId, userId, deletedAt: null }, data });
  return count > 0;
}

/** Soft delete; queued work for the song is cancelled. Stored audio is kept (restorable). */
export async function softDeleteSong(userId: string, songId: string) {
  return db().$transaction(async (tx) => {
    const { count } = await tx.song.updateMany({ where: { id: songId, userId, deletedAt: null }, data: { deletedAt: new Date() } });
    if (count === 0) return false;
    await tx.processingJob.updateMany({
      where: { songId, userId, status: { in: ["PENDING", "UPLOADING"] } },
      data: { status: "FAILED", errorMessage: "The song was deleted", finishedAt: new Date() },
    });
    await tx.favorite.deleteMany({ where: { userId, songId } });
    return true;
  });
}
