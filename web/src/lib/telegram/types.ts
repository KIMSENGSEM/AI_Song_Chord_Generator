/**
 * Data access contract used by the bot, the notifier and the Mini App endpoints.
 * The Prisma implementation is in ./repo.ts; tests use an in-memory fake.
 * Every method that returns user data takes the owning userId and filters by it.
 */
import type { JobStatus, JobType, PageOrientation } from "@/generated/prisma/enums";
import type { JobPayloads } from "@/lib/queue/types";

export interface TgProfile {
  username?: string;
  firstName: string;
  lastName?: string;
}

export interface LinkedTelegram {
  userId: string;
  chatId: bigint | null;
}

export type LinkOutcome = "linked" | "already_linked" | "telegram_in_use" | "user_has_other_telegram" | "user_not_found";

export interface LibraryItems {
  songs: { id: string; title: string; artist: string | null; createdAt: Date }[];
  sheets: { id: string; title: string; keySignature: string | null; updatedAt: Date }[];
}

export interface SheetRef {
  id: string;
  title: string;
  version: number;
  orientation: PageOrientation;
}

export interface NotifyJob {
  id: string;
  type: JobType;
  status: JobStatus;
  userId: string;
  chatId: bigint | null;
  payload: unknown;
  result: unknown;
  errorMessage: string | null;
  songId: string | null;
  songTitle: string | null;
  chordSheetId: string | null;
}

export interface AnalysisSummary {
  keySignature: string | null;
  bpm: number | null;
  timeSignature: string | null;
  progressions: { section: string; ordinal: number; chords: string[] }[];
  /** First detected chord symbols in order (used when no section progressions exist). */
  chords: string[];
}

export interface ExportFile {
  id: string;
  storageKey: string;
  chordSheetId: string;
  sheetTitle: string;
}

export interface NewUpload {
  id: string;
  storageKey: string;
  originalFilename: string;
  mimeType: string;
  sizeBytes: number;
  checksumSha256: string;
}

export interface TelegramRepo {
  findByTelegramId(telegramId: bigint): Promise<LinkedTelegram | null>;
  /** Remember the private chat id so the app can message the user later. */
  setChatId(telegramId: bigint, chatId: bigint): Promise<void>;
  clearChatId(userId: string): Promise<void>;
  linkAccount(input: { userId: string; telegramId: bigint; chatId: bigint; profile: TgProfile }): Promise<LinkOutcome>;
  recentLibrary(userId: string, take: number): Promise<LibraryItems>;
  /** Analyses left this period, or null when the user has no subscription row (treated as allowed). */
  quotaRemaining(userId: string): Promise<number | null>;
  createSongWithUpload(input: { userId: string; songId: string; title: string; artist?: string; upload: NewUpload }): Promise<void>;
  deleteSong(userId: string, songId: string): Promise<void>;
  findSheetForUser(userId: string, sheetId: string): Promise<SheetRef | null>;
  /** A stored chord-only PDF that matches the sheet's current version and orientation. */
  findReadyPdf(userId: string, sheet: SheetRef): Promise<ExportFile | null>;
  findActivePdfJob(userId: string, sheetId: string): Promise<{ id: string } | null>;
  getJobForNotify(jobId: string): Promise<NotifyJob | null>;
  getAnalysisSummary(userId: string, analysisId: string): Promise<AnalysisSummary | null>;
  getExport(userId: string, exportId: string): Promise<ExportFile | null>;
}

/** Marker stored in a PDF_GENERATION job payload when the PDF must be delivered to the user's Telegram chat. */
export type TelegramPdfPayload = JobPayloads["PDF_GENERATION"] & { notify?: "telegram" };
