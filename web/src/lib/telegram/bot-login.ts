import { createHash, randomBytes } from "node:crypto";

/**
 * Website sign-in confirmed through the bot ("Log in with Telegram" without the Login Widget,
 * so it works without BotFather /setdomain).
 *
 *   1. Browser → POST /api/auth/telegram-bot/start: creates a request, sets the poll secret as an
 *      HttpOnly cookie, returns the deep link https://t.me/<bot>?start=login_<startToken>.
 *   2. User opens the bot → `/start login_<startToken>` → bot binds the request to that Telegram
 *      user and asks for an explicit Confirm tap (callback "tgl:ok:<id>").
 *   3. Browser polls GET /api/auth/telegram-bot/status (cookie) until confirmed, then calls
 *      signIn("telegram-bot"); the provider consumes the request once, by the cookie.
 *
 * Only SHA-256 hashes of the start token and poll secret are stored. Requests live 5 minutes and
 * are single-use. Only the Telegram user who opened the link can confirm it.
 */
export const BOT_LOGIN_PROVIDER_ID = "telegram-bot";
export const BOT_LOGIN_START_PREFIX = "login_";
export const BOT_LOGIN_COOKIE = "tg_bot_login";
export const BOT_LOGIN_TTL_SECONDS = 5 * 60;
export const BOT_LOGIN_CALLBACK_RE = /^tgl:(ok|no):([a-z0-9]{20,40})$/;

export interface BotLoginProfile {
  id: number;
  first_name: string;
  last_name?: string;
  username?: string;
}

export type BotLoginStatus = "pending" | "confirmed" | "expired" | "unknown";

/** Data access used by the bot (injected; production impl in ./bot-login-repo.ts). */
export interface BotLoginRepo {
  /** Bind an open, unexpired request to this Telegram user. Returns the request id, or null. */
  claim(startToken: string, telegramId: bigint, now?: Date): Promise<{ id: string } | null>;
  /** Confirm (or cancel) a claimed request. Only the claiming Telegram user may do this. */
  confirm(id: string, from: BotLoginProfile, now?: Date): Promise<boolean>;
  cancel(id: string, telegramId: bigint): Promise<void>;
}

/** 32 random bytes, base64url (43 chars): fits Telegram's 64-char start parameter with the prefix. */
export function newSecret(): string {
  return randomBytes(32).toString("base64url");
}

export function hashSecret(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

export function isWellFormedSecret(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9_-]{43}$/.test(value);
}

export function botLoginDeepLink(botUsername: string, startToken: string): string {
  return `https://t.me/${encodeURIComponent(botUsername.replace(/^@/, ""))}?start=${BOT_LOGIN_START_PREFIX}${startToken}`;
}

/** Read one cookie from a Cookie header. */
export function readCookie(header: string | null | undefined, name: string): string | undefined {
  if (!header) return undefined;
  for (const part of header.split(";")) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim());
  }
  return undefined;
}

export function statusOf(
  row: { confirmedAt: Date | null; consumedAt: Date | null; expiresAt: Date } | null,
  now = new Date(),
): BotLoginStatus {
  if (!row || row.consumedAt) return "unknown";
  if (row.expiresAt.getTime() <= now.getTime()) return "expired";
  return row.confirmedAt ? "confirmed" : "pending";
}
