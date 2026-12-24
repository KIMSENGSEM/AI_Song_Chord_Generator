import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * Short-lived, HMAC-signed account-link token for the bot deep link
 * `https://t.me/<bot>?start=link_<token>`.
 *
 * Telegram limits the start parameter to 64 chars of [A-Za-z0-9_-], so the token is compact:
 *   <userId>_<expiry, base36 unix seconds>_<base64url(HMAC-SHA256)[0..22]>   (~55 chars for a cuid)
 * The HMAC key is derived from AUTH_SECRET with a purpose label, so a link token can never be
 * confused with any other signed value in the app.
 *
 * The token is bearer: whoever opens the link within its lifetime links *their* Telegram account.
 * Mitigations: 10-minute lifetime, shown only to the signed-in user, and linking refuses when the
 * user already has a Telegram account connected (so a token cannot be "re-used" to swap accounts).
 */
export const LINK_TOKEN_TTL_SECONDS = 10 * 60;
export const START_PARAM_PREFIX = "link_";
const SIG_CHARS = 22; // 132 bits of the HMAC
const MAX_START_PARAM = 64;

function key(secret: string): Buffer {
  return createHmac("sha256", secret).update("telegram-account-link-v1").digest();
}

function sign(secret: string, body: string): string {
  return createHmac("sha256", key(secret)).update(body).digest("base64url").slice(0, SIG_CHARS);
}

export function signLinkToken(userId: string, secret: string, now = new Date(), ttlSeconds = LINK_TOKEN_TTL_SECONDS): string {
  if (!/^[A-Za-z0-9]+$/.test(userId)) throw new Error("userId must be alphanumeric");
  if (!secret) throw new Error("secret is required");
  const exp = Math.floor(now.getTime() / 1000) + ttlSeconds;
  const body = `${userId}_${exp.toString(36)}`;
  const token = `${body}_${sign(secret, body)}`;
  if (START_PARAM_PREFIX.length + token.length > MAX_START_PARAM) throw new Error("link token too long for a Telegram start parameter");
  return token;
}

export type LinkTokenResult = { ok: true; userId: string; expiresAt: Date } | { ok: false; reason: "malformed" | "bad_signature" | "expired" };

export function verifyLinkToken(token: string, secret: string, now = new Date()): LinkTokenResult {
  const m = /^([A-Za-z0-9]+)_([0-9a-z]{1,10})_([A-Za-z0-9_-]+)$/.exec(token);
  if (!m || !secret) return { ok: false, reason: "malformed" };
  const [, userId, expRaw, sig] = m;
  if (sig.length !== SIG_CHARS) return { ok: false, reason: "malformed" };
  const expected = Buffer.from(sign(secret, `${userId}_${expRaw}`));
  const received = Buffer.from(sig);
  if (expected.length !== received.length || !timingSafeEqual(expected, received)) return { ok: false, reason: "bad_signature" };
  const exp = parseInt(expRaw, 36);
  if (!Number.isFinite(exp) || exp * 1000 <= now.getTime()) return { ok: false, reason: "expired" };
  return { ok: true, userId, expiresAt: new Date(exp * 1000) };
}

/** Deep link that opens the bot and sends `/start link_<token>`. */
export function linkDeepLink(botUsername: string, token: string): string {
  return `https://t.me/${encodeURIComponent(botUsername.replace(/^@/, ""))}?start=${START_PARAM_PREFIX}${token}`;
}
