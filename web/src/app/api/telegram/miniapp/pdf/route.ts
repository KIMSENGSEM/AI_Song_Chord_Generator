import { NextResponse } from "next/server";
import { auth } from "@/auth";
import { db } from "@/lib/db";
import { logger } from "@/lib/logger";
import { enqueueJob } from "@/lib/queue";
import { rateLimit } from "@/lib/rate-limit";
import { getStorage } from "@/lib/storage";
import { pdfFileName, requestSheetPdf, sendPdfDocument } from "@/lib/telegram/pdf";
import { prismaTelegramRepo } from "@/lib/telegram/repo";
import { getBotApi } from "@/lib/telegram/server";

/**
 * POST /api/telegram/miniapp/pdf  { sheetId, action: "download" | "send" }
 *  - download: { status: "ready", url } (short-lived signed URL) or { status: "pending", jobId }
 *  - send:     the bot sends the PDF to the user's Telegram chat now ({ status: "sent" }), or queues it
 *              and the worker's notifyJobFinished sends it when done ({ status: "pending", jobId }).
 */
function error(status: number, code: string, message: string) {
  return NextResponse.json({ error: { code, message } }, { status });
}

export async function POST(request: Request) {
  const session = await auth();
  const userId = session?.user?.id;
  if (!userId) return error(401, "unauthorized", "Sign in first");

  let body: { sheetId?: unknown; action?: unknown };
  try {
    body = await request.json();
  } catch {
    return error(400, "bad_request", "Expected JSON");
  }
  const sheetId = typeof body.sheetId === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(body.sheetId) ? body.sheetId : null;
  const action = body.action === "send" ? "send" : body.action === "download" ? "download" : null;
  if (!sheetId || !action) return error(400, "bad_request", "sheetId and action are required");

  const rl = await rateLimit(`tg:pdf:${userId}`, 30, 60);
  if (!rl.ok) return error(429, "rate_limited", `Too many requests. Try again in ${rl.retryAfterSec}s.`);

  let chatId: bigint | null = null;
  if (action === "send") {
    const row = await db().telegramUser.findUnique({ where: { userId }, select: { chatId: true } });
    chatId = row?.chatId ?? null;
    if (chatId == null) return error(409, "no_chat", "Open the bot and press Start first, so it can message you");
  }

  const result = await requestSheetPdf(
    { repo: prismaTelegramRepo, enqueue: enqueueJob },
    { userId, sheetId, deliverToTelegram: action === "send" },
  );
  if (result.status === "not_found") return error(404, "not_found", "Chord sheet not found");
  if (result.status === "pending") return NextResponse.json({ status: "pending", jobId: result.jobId, alreadyRunning: result.alreadyRunning });

  const storage = getStorage();
  if (action === "download") {
    const url = await storage.signedGetUrl(result.file.storageKey, { expiresIn: 300, downloadName: pdfFileName(result.file.sheetTitle) });
    return NextResponse.json({ status: "ready", url, fileName: pdfFileName(result.file.sheetTitle) });
  }

  const api = getBotApi();
  if (!api) return error(404, "not_configured", "Telegram bot is not configured");
  try {
    await sendPdfDocument(api, storage, chatId!.toString(), result.file);
  } catch (err) {
    logger.error("telegram.miniapp.pdf_send_failed", { error: err instanceof Error ? err.message : String(err) });
    return error(502, "send_failed", "Could not send the PDF to Telegram");
  }
  return NextResponse.json({ status: "sent" });
}
