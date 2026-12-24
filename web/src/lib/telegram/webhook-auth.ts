import { createHash, timingSafeEqual } from "node:crypto";

export const WEBHOOK_SECRET_HEADER = "x-telegram-bot-api-secret-token";

/**
 * Constant-time check of the X-Telegram-Bot-Api-Secret-Token header.
 * Both sides are hashed first so the comparison never leaks the secret's length.
 * An unset/empty expected secret always fails: the webhook must never run unauthenticated.
 */
export function isValidWebhookSecret(received: string | null | undefined, expected: string | null | undefined): boolean {
  if (!expected || !received) return false;
  const a = createHash("sha256").update(received).digest();
  const b = createHash("sha256").update(expected).digest();
  return timingSafeEqual(a, b);
}
