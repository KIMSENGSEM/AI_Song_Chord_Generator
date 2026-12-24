"use server";

import { refresh } from "next/cache";
import { currentUserId } from "@/auth";
import { env } from "@/lib/env";
import { logger } from "@/lib/logger";
import { rateLimit } from "@/lib/rate-limit";
import { disconnectTelegram } from "@/lib/telegram/account";
import { telegramConfig } from "@/lib/telegram/config";
import { LINK_TOKEN_TTL_SECONDS, linkDeepLink, signLinkToken } from "@/lib/telegram/link-token";

export type CreateLinkResult = { ok: true; url: string; expiresAt: string } | { ok: false; error: string };

/** Issue a 10-minute deep link that connects the signed-in user's account to the Telegram account that opens it. */
export async function createTelegramLink(): Promise<CreateLinkResult> {
  const userId = await currentUserId();
  if (!userId) return { ok: false, error: "Sign in first." };
  const cfg = telegramConfig();
  if (!cfg) return { ok: false, error: "The Telegram bot is not configured on this server." };
  const rl = await rateLimit(`tg:link:${userId}`, 10, 10 * 60);
  if (!rl.ok) return { ok: false, error: `Too many links requested. Try again in ${Math.ceil(rl.retryAfterSec / 60)} min.` };

  const now = new Date();
  const token = signLinkToken(userId, env().AUTH_SECRET, now);
  logger.info("telegram.link.issued");
  return {
    ok: true,
    url: linkDeepLink(cfg.botUsername, token),
    expiresAt: new Date(now.getTime() + LINK_TOKEN_TTL_SECONDS * 1000).toISOString(),
  };
}

export type DisconnectActionResult = { ok: true } | { ok: false; error: string };

export async function disconnectTelegramAction(): Promise<DisconnectActionResult> {
  const userId = await currentUserId();
  if (!userId) return { ok: false, error: "Sign in first." };
  const result = await disconnectTelegram(userId);
  if (!result.ok) {
    return {
      ok: false,
      error:
        result.reason === "only_sign_in_method"
          ? "Telegram is your only way to sign in. Connect Google first, then you can disconnect Telegram."
          : "Telegram is not connected.",
    };
  }
  logger.info("telegram.unlinked");
  refresh();
  return { ok: true };
}
