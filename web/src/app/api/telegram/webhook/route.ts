import { after, NextResponse } from "next/server";
import type { Update } from "grammy/types";
import { logger } from "@/lib/logger";
import { telegramConfig } from "@/lib/telegram/config";
import { isValidWebhookSecret, WEBHOOK_SECRET_HEADER } from "@/lib/telegram/webhook-auth";

/**
 * Telegram webhook. Register with `npm run bot:set-webhook`.
 *
 * 1. Rejects (401) any request whose X-Telegram-Bot-Api-Secret-Token doesn't match TELEGRAM_WEBHOOK_SECRET
 *    (constant-time). With no secret configured the endpoint is disabled (503): never run unauthenticated.
 * 2. Answers 200 immediately and processes the update in `after()`, so Telegram never times out and
 *    re-delivers. Long work (analysis, PDF rendering) runs in the job queue; `after` only covers the
 *    bot's own replies and the audio download (≤ 20 MB). `after` is best-effort: an update lost to a
 *    crash mid-processing is not retried by Telegram (the user can resend).
 */
const MAX_BODY_BYTES = 1024 * 1024;

function error(status: number, code: string, message: string) {
  return NextResponse.json({ error: { code, message } }, { status });
}

export async function POST(request: Request) {
  const cfg = telegramConfig();
  if (!cfg) return error(404, "not_configured", "Telegram bot is not configured");
  if (!cfg.webhookSecret) return error(503, "webhook_disabled", "TELEGRAM_WEBHOOK_SECRET is not set");

  if (!isValidWebhookSecret(request.headers.get(WEBHOOK_SECRET_HEADER), cfg.webhookSecret)) {
    logger.warn("telegram.webhook.bad_secret");
    return error(401, "unauthorized", "Invalid secret token");
  }

  const length = Number(request.headers.get("content-length"));
  if (Number.isFinite(length) && length > MAX_BODY_BYTES) return error(413, "too_large", "Update too large");

  let update: Update;
  try {
    const body: unknown = await request.json();
    if (typeof body !== "object" || body === null || typeof (body as { update_id?: unknown }).update_id !== "number") {
      return error(400, "bad_request", "Not a Telegram update");
    }
    update = body as Update;
  } catch {
    return error(400, "bad_request", "Invalid JSON");
  }

  after(async () => {
    try {
      const { handleTelegramUpdate } = await import("@/lib/telegram/server");
      await handleTelegramUpdate(update);
    } catch (err) {
      logger.error("telegram.webhook.update_failed", {
        updateId: update.update_id,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  });

  return NextResponse.json({ ok: true });
}
