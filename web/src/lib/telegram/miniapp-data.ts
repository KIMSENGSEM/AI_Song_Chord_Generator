import "server-only";
import { db } from "@/lib/db";
import { sheetDocumentSchema, type SheetDocument } from "@/lib/sheet/model";

/** Reads for the Mini App screens. Every query is scoped to the signed-in userId. */

export async function getMiniAppLibrary(userId: string) {
  const [songs, sheets] = await Promise.all([
    db().song.findMany({
      where: { userId, deletedAt: null },
      orderBy: { createdAt: "desc" },
      take: 30,
      select: {
        id: true,
        title: true,
        artist: true,
        createdAt: true,
        jobs: {
          where: { type: "AUDIO_ANALYSIS" },
          orderBy: { createdAt: "desc" },
          take: 1,
          select: { status: true, progress: true },
        },
      },
    }),
    db().chordSheet.findMany({
      where: { userId, deletedAt: null },
      orderBy: { updatedAt: "desc" },
      take: 30,
      select: { id: true, title: true, artist: true, keySignature: true, updatedAt: true },
    }),
  ]);
  return { songs: songs.map(({ jobs, ...s }) => ({ ...s, job: jobs[0] ?? null })), sheets };
}

export async function getMiniAppSong(userId: string, songId: string) {
  const song = await db().song.findFirst({
    where: { id: songId, userId, deletedAt: null },
    select: {
      id: true,
      title: true,
      artist: true,
      createdAt: true,
      jobs: {
        where: { type: "AUDIO_ANALYSIS" },
        orderBy: { createdAt: "desc" },
        take: 1,
        select: { id: true, status: true, progress: true, errorMessage: true },
      },
      analyses: {
        orderBy: { createdAt: "desc" },
        take: 1,
        select: {
          id: true,
          keySignature: true,
          bpm: true,
          timeSignature: true,
          progressions: { orderBy: { startMs: "asc" }, take: 24, select: { id: true, section: true, ordinal: true, chords: true } },
          chords: { orderBy: { position: "asc" }, take: 48, select: { symbol: true } },
        },
      },
      chordSheets: {
        where: { deletedAt: null },
        orderBy: { updatedAt: "desc" },
        take: 1,
        select: { id: true },
      },
    },
  });
  if (!song) return null;
  const { jobs, analyses, chordSheets, ...rest } = song;
  return { ...rest, job: jobs[0] ?? null, analysis: analyses[0] ?? null, sheetId: chordSheets[0]?.id ?? null };
}

export async function getMiniAppSheet(userId: string, sheetId: string) {
  const sheet = await db().chordSheet.findFirst({
    where: { id: sheetId, userId, deletedAt: null },
    select: { id: true, title: true, artist: true, keySignature: true, bpm: true, timeSignature: true, songId: true, content: true },
  });
  if (!sheet) return null;
  const parsed = sheetDocumentSchema.safeParse(sheet.content);
  const doc: SheetDocument | null = parsed.success ? parsed.data : null;
  return { ...sheet, content: undefined, doc };
}

export async function getMiniAppJob(userId: string, jobId: string) {
  return db().processingJob.findFirst({
    where: { id: jobId, userId },
    select: { id: true, type: true, status: true, progress: true, errorMessage: true, songId: true, chordSheetId: true, result: true },
  });
}
