import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";

/**
 * Server-side verification of Telegram authentication payloads.
 *
 * - Login Widget:  https://core.telegram.org/widgets/login#checking-authorization
 *   secret = SHA256(botToken)
 * - Mini App initData: https://core.telegram.org/bots/webapps#validating-data-received-via-the-mini-app
 *   secret = HMAC_SHA256(key="WebAppData", msg=botToken)
 *
 * In both cases: hash = hex(HMAC_SHA256(key=secret, msg=dataCheckString)) where
 * dataCheckString is every received field except `hash`, as `key=value`, sorted by key, joined by "\n".
 */

export const DEFAULT_MAX_AGE_SECONDS = 24 * 60 * 60;

export const telegramUserSchema = z.object({
  id: z.coerce.number().int().positive(),
  first_name: z.string().min(1).max(256),
  last_name: z.string().max(256).optional(),
  username: z.string().max(64).optional(),
  photo_url: z.string().url().optional(),
});
export type TelegramUser = z.infer<typeof telegramUserSchema>;

export type TelegramVerifyResult =
  | { ok: true; user: TelegramUser; authDate: Date }
  | { ok: false; reason: "missing_hash" | "bad_hash" | "expired" | "future_date" | "invalid_payload" };

type VerifyOptions = { botToken: string; maxAgeSeconds?: number; now?: Date };

function buildDataCheckString(fields: Record<string, string>): string {
  return Object.keys(fields)
    .filter((k) => k !== "hash")
    .sort()
    .map((k) => `${k}=${fields[k]}`)
    .join("\n");
}

function safeHexEqual(expectedHex: string, receivedHex: string): boolean {
  if (!/^[0-9a-f]{64}$/i.test(receivedHex)) return false;
  const a = Buffer.from(expectedHex, "hex");
  const b = Buffer.from(receivedHex.toLowerCase(), "hex");
  return a.length === b.length && timingSafeEqual(a, b);
}

function checkFreshness(
  authDateRaw: string | undefined,
  maxAgeSeconds: number,
  now: Date,
): { ok: true; authDate: Date } | { ok: false; reason: "expired" | "future_date" | "invalid_payload" } {
  const seconds = Number(authDateRaw);
  if (!authDateRaw || !Number.isInteger(seconds) || seconds <= 0) return { ok: false, reason: "invalid_payload" };
  const ageSeconds = now.getTime() / 1000 - seconds;
  if (ageSeconds < -60) return { ok: false, reason: "future_date" }; // allow 60s clock skew
  if (ageSeconds > maxAgeSeconds) return { ok: false, reason: "expired" };
  return { ok: true, authDate: new Date(seconds * 1000) };
}

/** Verify the payload produced by the Telegram Login Widget (all values as strings). */
export function verifyTelegramLogin(
  payload: Record<string, string | undefined>,
  { botToken, maxAgeSeconds = DEFAULT_MAX_AGE_SECONDS, now = new Date() }: VerifyOptions,
): TelegramVerifyResult {
  const fields = Object.fromEntries(
    Object.entries(payload).filter((e): e is [string, string] => typeof e[1] === "string" && e[1] !== ""),
  );
  const hash = fields.hash;
  if (!hash) return { ok: false, reason: "missing_hash" };

  const secret = createHash("sha256").update(botToken).digest();
  const expected = createHmac("sha256", secret).update(buildDataCheckString(fields)).digest("hex");
  if (!safeHexEqual(expected, hash)) return { ok: false, reason: "bad_hash" };

  const fresh = checkFreshness(fields.auth_date, maxAgeSeconds, now);
  if (!fresh.ok) return fresh;

  const parsed = telegramUserSchema.safeParse(fields);
  if (!parsed.success) return { ok: false, reason: "invalid_payload" };
  return { ok: true, user: parsed.data, authDate: fresh.authDate };
}

/** Verify a Telegram Mini App `initData` query string. */
export function verifyTelegramInitData(
  initData: string,
  { botToken, maxAgeSeconds = DEFAULT_MAX_AGE_SECONDS, now = new Date() }: VerifyOptions,
): TelegramVerifyResult {
  const params = new URLSearchParams(initData);
  const fields: Record<string, string> = {};
  for (const [k, v] of params) fields[k] = v;

  const hash = fields.hash;
  if (!hash) return { ok: false, reason: "missing_hash" };

  const secret = createHmac("sha256", "WebAppData").update(botToken).digest();
  const expected = createHmac("sha256", secret).update(buildDataCheckString(fields)).digest("hex");
  if (!safeHexEqual(expected, hash)) return { ok: false, reason: "bad_hash" };

  const fresh = checkFreshness(fields.auth_date, maxAgeSeconds, now);
  if (!fresh.ok) return fresh;

  let userJson: unknown;
  try {
    userJson = JSON.parse(fields.user ?? "");
  } catch {
    return { ok: false, reason: "invalid_payload" };
  }
  const parsed = telegramUserSchema.safeParse(userJson);
  if (!parsed.success) return { ok: false, reason: "invalid_payload" };
  return { ok: true, user: parsed.data, authDate: fresh.authDate };
}
