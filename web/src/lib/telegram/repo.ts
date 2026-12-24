import "server-only";
import { db } from "@/lib/db";
import type { LinkOutcome, SheetRef, TelegramRepo } from "./types";
import { analysisQuota } from "@/lib/quota";

function isUniqueViolation(err: unknown): boolean {
  return typeof err === "object" && err !== null && (err as { code?: unknown }).code === "P2002";
}

/** Prisma implementation of TelegramRepo. Every user-data query filters by userId. */
export const prismaTelegramRepo: TelegramRepo = {
  async findByTelegramId(telegramId) {
    const row = await db().telegramUser.findUnique({ where: { telegramId }, select: { userId: true, chatId: true } });
    return row ?? null;
  },

  async setChatId(telegramId, chatId) {
    await db().telegramUser.updateMany({ where: { telegramId, NOT: { chatId } }, data: { chatId } });
  },

  async clearChatId(userId) {
    await db().telegramUser.updateMany({ where: { userId }, data: { chatId: null } });
  },

  async linkAccount({ userId, telegramId, chatId, profile }): Promise<LinkOutcome> {
    try {
      return await db().$transaction(async (tx) => {
        const user = await tx.user.findUnique({ where: { id: userId }, select: { id: true } });
        if (!user) return "user_not_found";
        const byTelegram = await tx.telegramUser.findUnique({ where: { telegramId }, select: { userId: true } });
        if (byTelegram) {
          if (byTelegram.userId !== userId) return "telegram_in_use";
          await tx.telegramUser.update({ where: { telegramId }, data: { chatId } });
          return "already_linked";
        }
        const byUser = await tx.telegramUser.findUnique({ where: { userId }, select: { id: true } });
        if (byUser) return "user_has_other_telegram";
        await tx.telegramUser.create({
          data: {
            userId,
            telegramId,
            chatId,
            username: profile.username ?? null,
            firstName: profile.firstName,
            lastName: profile.lastName ?? null,
            lastAuthAt: new Date(),
          },
        });
        return "linked";
      });
    } catch (err) {
      // Lost a race with another link/login for the same Telegram id or user.
      if (isUniqueViolation(err)) return "telegram_in_use";
      throw err;
    }
  },

  async recentLibrary(userId, take) {
    const [songs, sheets] = await Promise.all([
      db().song.findMany({
        where: { userId, deletedAt: null },
        orderBy: { createdAt: "desc" },
        take,
        select: { id: true, title: true, artist: true, createdAt: true },
      }),
      db().chordSheet.findMany({
        where: { userId, deletedAt: null },
        orderBy: { updatedAt: "desc" },
        take,
        select: { id: true, title: true, keySignature: true, updatedAt: true },
      }),
    ]);
    return { songs, sheets };
  },

  async quotaRemaining(userId) {
    // Shared rule (src/lib/quota.ts): counts queued/running analyses and rolls the monthly period over.
    return (await analysisQuota(userId)).remaining;
  },

  async createSongWithUpload({ userId, songId, title, artist, upload }) {
    await db().song.create({
      data: {
        id: songId,
        userId,
        title,
        artist: artist ?? null,
        uploads: {
          create: {
            id: upload.id,
            storageKey: upload.storageKey,
            originalFilename: upload.originalFilename,
            mimeType: upload.mimeType,
            sizeBytes: BigInt(upload.sizeBytes),
            checksumSha256: upload.checksumSha256,
          },
        },
      },
    });
  },

  async deleteSong(userId, songId) {
    await db().song.deleteMany({ where: { id: songId, userId } });
  },

  async findSheetForUser(userId, sheetId) {
    return db().chordSheet.findFirst({
      where: { id: sheetId, userId, deletedAt: null },
      select: { id: true, title: true, version: true, orientation: true },
    });
  },

  async findReadyPdf(userId, sheet: SheetRef) {
    const pdf = await db().generatedPdf.findFirst({
      where: {
        userId,
        chordSheetId: sheet.id,
        kind: "CHORD_ONLY",
        format: "PDF",
        orientation: sheet.orientation,
        sheetVersion: sheet.version,
      },
      orderBy: { createdAt: "desc" },
      select: { id: true, storageKey: true, chordSheetId: true },
    });
    return pdf ? { ...pdf, sheetTitle: sheet.title } : null;
  },

  async findActivePdfJob(userId, sheetId) {
    return db().processingJob.findFirst({
      where: { userId, chordSheetId: sheetId, type: "PDF_GENERATION", status: { in: ["PENDING", "UPLOADING", "PROCESSING"] } },
      orderBy: { createdAt: "desc" },
      select: { id: true },
    });
  },

  async getJobForNotify(jobId) {
    const job = await db().processingJob.findUnique({
      where: { id: jobId },
      select: {
        id: true,
        type: true,
        status: true,
        userId: true,
        payload: true,
        result: true,
        errorMessage: true,
        songId: true,
        chordSheetId: true,
        song: { select: { title: true } },
        user: { select: { telegramUser: { select: { chatId: true } } } },
      },
    });
    if (!job) return null;
    return {
      id: job.id,
      type: job.type,
      status: job.status,
      userId: job.userId,
      chatId: job.user.telegramUser?.chatId ?? null,
      payload: job.payload,
      result: job.result,
      errorMessage: job.errorMessage,
      songId: job.songId,
      songTitle: job.song?.title ?? null,
      chordSheetId: job.chordSheetId,
    };
  },

  async getAnalysisSummary(userId, analysisId) {
    const a = await db().audioAnalysis.findFirst({
      where: { id: analysisId, song: { userId } },
      select: {
        keySignature: true,
        bpm: true,
        timeSignature: true,
        progressions: { orderBy: { startMs: "asc" }, take: 12, select: { section: true, ordinal: true, chords: true } },
        chords: { orderBy: { position: "asc" }, take: 64, select: { symbol: true } },
      },
    });
    if (!a) return null;
    return {
      keySignature: a.keySignature,
      bpm: a.bpm,
      timeSignature: a.timeSignature,
      progressions: a.progressions,
      chords: a.chords.map((c) => c.symbol),
    };
  },

  async getExport(userId, exportId) {
    const pdf = await db().generatedPdf.findFirst({
      where: { id: exportId, userId },
      select: { id: true, storageKey: true, chordSheetId: true, chordSheet: { select: { title: true } } },
    });
    return pdf ? { id: pdf.id, storageKey: pdf.storageKey, chordSheetId: pdf.chordSheetId, sheetTitle: pdf.chordSheet.title } : null;
  },
};
