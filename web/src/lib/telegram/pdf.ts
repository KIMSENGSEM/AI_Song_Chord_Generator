import { InputFile, type Api } from "grammy";
import type { EnqueueOptions, JobPayloads } from "@/lib/queue/types";
import type { ObjectStorage } from "@/lib/storage/types";
import type { ExportFile, TelegramPdfPayload, TelegramRepo } from "./types";

export type EnqueuePdf = (
  userId: string,
  type: "PDF_GENERATION",
  payload: JobPayloads["PDF_GENERATION"],
  opts?: EnqueueOptions,
) => Promise<{ jobId: string }>;

export type PdfRequestResult =
  | { status: "not_found" }
  | { status: "ready"; file: ExportFile }
  | { status: "pending"; jobId: string; alreadyRunning: boolean };

/**
 * Return the sheet's chord-only PDF if one exists for its current version, otherwise queue one.
 * With `deliverToTelegram`, the queued job carries `notify: "telegram"` so notifyJobFinished sends the
 * finished PDF to the user's chat.
 */
export async function requestSheetPdf(
  deps: { repo: Pick<TelegramRepo, "findSheetForUser" | "findReadyPdf" | "findActivePdfJob">; enqueue: EnqueuePdf },
  input: { userId: string; sheetId: string; deliverToTelegram: boolean },
): Promise<PdfRequestResult> {
  const sheet = await deps.repo.findSheetForUser(input.userId, input.sheetId);
  if (!sheet) return { status: "not_found" };
  const ready = await deps.repo.findReadyPdf(input.userId, sheet);
  if (ready) return { status: "ready", file: ready };
  const active = await deps.repo.findActivePdfJob(input.userId, sheet.id);
  if (active) return { status: "pending", jobId: active.id, alreadyRunning: true };
  const payload: TelegramPdfPayload = { chordSheetId: sheet.id, kind: "CHORD_ONLY", orientation: sheet.orientation };
  if (input.deliverToTelegram) payload.notify = "telegram";
  const { jobId } = await deps.enqueue(input.userId, "PDF_GENERATION", payload, { chordSheetId: sheet.id });
  return { status: "pending", jobId, alreadyRunning: false };
}

export function pdfFileName(title: string): string {
  const safe = title.replace(/[^\p{L}\p{N} _.-]+/gu, "").trim().slice(0, 80) || "chord-sheet";
  return `${safe} - chords.pdf`;
}

/** Send a stored PDF to a chat as a document (bytes read from private storage, never a public URL). */
export async function sendPdfDocument(
  api: Api,
  storage: Pick<ObjectStorage, "getBuffer">,
  chatId: number | string,
  file: ExportFile,
): Promise<void> {
  const data = await storage.getBuffer(file.storageKey);
  await api.sendDocument(chatId, new InputFile(data, pdfFileName(file.sheetTitle)), {
    caption: `Chord sheet: ${file.sheetTitle}`.slice(0, 1024),
  });
}
