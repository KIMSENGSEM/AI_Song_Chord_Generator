/**
 * Job-finished notifications to Telegram.
 *
 * ── Integration (worker runtime, Platform/lead) ─────────────────────────────────────────────
 * Call `notifyJobFinished(jobId)` from the worker right after a job row is set to COMPLETED, or to
 * FAILED for the last time (no more retries). It never throws: failures are logged and returned.
 *
 *     import { notifyJobFinished } from "@/lib/telegram/notify";
 *     await markCompleted(job); void notifyJobFinished(job.id);
 *
 * What gets sent (only when the user's Telegram is connected and has started the bot, i.e. chat_id set):
 *   - AUDIO_ANALYSIS COMPLETED → key / BPM / progression summary + buttons "Get chord PDF", "Open in app"
 *   - AUDIO_ANALYSIS FAILED    → short failure message
 *   - PDF_GENERATION with payload.notify === "telegram" (requested from the bot or Mini App)
 *       COMPLETED → the PDF itself (sendDocument, bytes from storage); FAILED → failure message
 *   - anything else → nothing
 * If Telegram answers 403 (user blocked the bot) the stored chat_id is cleared.
 */
import { Api, GrammyError, InlineKeyboard } from "grammy";
import type { ObjectStorage } from "@/lib/storage/types";
import { escapeHtml, formatAnalysisSummary } from "./format";
import { sendPdfDocument } from "./pdf";
import type { TelegramRepo } from "./types";

export type NotifyResult = { sent: true; kind: "analysis" | "analysis_failed" | "pdf" | "pdf_failed" } | { sent: false; reason: string };

export interface NotifierDeps {
  api: Api;
  repo: TelegramRepo;
  storage: Pick<ObjectStorage, "getBuffer">;
  appUrl: string;
  log?: (level: "info" | "warn" | "error", event: string, meta?: Record<string, unknown>) => void;
}

function asRecord(v: unknown): Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

function shortError(msg: string | null): string {
  if (!msg) return "";
  const firstLine = msg.split("\n")[0].slice(0, 200);
  return `\nReason: ${escapeHtml(firstLine)}`;
}

export function createNotifier(deps: NotifierDeps) {
  const log = deps.log ?? (() => undefined);
  const https = deps.appUrl.startsWith("https://");

  return async function notify(jobId: string): Promise<NotifyResult> {
    try {
      const job = await deps.repo.getJobForNotify(jobId);
      if (!job) return { sent: false, reason: "job_not_found" };
      if (job.status !== "COMPLETED" && job.status !== "FAILED") return { sent: false, reason: "not_finished" };
      if (job.chatId == null) return { sent: false, reason: "no_chat" };
      const chatId = job.chatId.toString();

      if (job.type === "AUDIO_ANALYSIS") {
        const title = job.songTitle ?? "Your song";
        if (job.status === "FAILED") {
          await deps.api.sendMessage(chatId, `❌ Sorry, I couldn't analyze <b>${escapeHtml(title)}</b>.${shortError(job.errorMessage)}`, {
            parse_mode: "HTML",
          });
          return { sent: true, kind: "analysis_failed" };
        }
        const result = asRecord(job.result);
        const analysisId = typeof result.analysisId === "string" ? result.analysisId : null;
        const sheetId = typeof result.chordSheetId === "string" ? result.chordSheetId : null;
        const summary = analysisId ? await deps.repo.getAnalysisSummary(job.userId, analysisId) : null;
        const text = summary
          ? formatAnalysisSummary(title, summary)
          : `🎵 <b>${escapeHtml(title)}</b> is ready.`;
        const kb = new InlineKeyboard();
        if (sheetId) kb.text("📄 Get chord PDF", `pdf:${sheetId}`);
        if (https) kb.row().webApp("Open in app", `${deps.appUrl}/tg/${sheetId ? `sheets/${sheetId}` : `songs/${job.songId}`}`);
        const link = https ? "" : `\n\n${escapeHtml(`${deps.appUrl}/${sheetId ? `sheets/${sheetId}` : `songs/${job.songId}`}`)}`;
        await deps.api.sendMessage(chatId, text + link, {
          parse_mode: "HTML",
          reply_markup: kb.inline_keyboard.flat().length ? kb : undefined,
          link_preview_options: { is_disabled: true },
        });
        return { sent: true, kind: "analysis" };
      }

      if (job.type === "PDF_GENERATION" && asRecord(job.payload).notify === "telegram") {
        if (job.status === "FAILED") {
          await deps.api.sendMessage(chatId, `❌ Sorry, the PDF could not be made.${shortError(job.errorMessage)}`, { parse_mode: "HTML" });
          return { sent: true, kind: "pdf_failed" };
        }
        const exportId = asRecord(job.result).exportId;
        const file = typeof exportId === "string" ? await deps.repo.getExport(job.userId, exportId) : null;
        if (!file) return { sent: false, reason: "export_not_found" };
        await sendPdfDocument(deps.api, deps.storage, chatId, file);
        return { sent: true, kind: "pdf" };
      }

      return { sent: false, reason: "not_applicable" };
    } catch (err) {
      if (err instanceof GrammyError && err.error_code === 403) {
        // Blocked by the user or chat gone: stop trying to message it.
        const job = await deps.repo.getJobForNotify(jobId).catch(() => null);
        if (job) await deps.repo.clearChatId(job.userId).catch(() => undefined);
        log("warn", "telegram.notify.blocked", { jobId });
        return { sent: false, reason: "blocked" };
      }
      log("error", "telegram.notify.failed", { jobId, error: err instanceof Error ? err.message : String(err) });
      return { sent: false, reason: "error" };
    }
  };
}

/** Production notifier (lazy-loaded wiring so importing this module stays cheap). */
export async function notifyJobFinished(jobId: string): Promise<NotifyResult> {
  const { getNotifier } = await import("./server");
  const notifier = getNotifier();
  if (!notifier) return { sent: false, reason: "bot_not_configured" };
  return notifier(jobId);
}
