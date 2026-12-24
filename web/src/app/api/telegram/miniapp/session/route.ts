import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { signIn } from "@/auth";
import { verifyTelegramInitData } from "@/lib/auth/telegram";
import { logger } from "@/lib/logger";
import { rateLimit } from "@/lib/rate-limit";
import { telegramConfig } from "@/lib/telegram/config";
import { MAX_INIT_DATA_LENGTH, MINIAPP_INIT_DATA_MAX_AGE_SECONDS, MINIAPP_PROVIDER_ID, isSessionCookieName } from "@/lib/telegram/miniapp";

/**
 * POST /api/telegram/miniapp/session  { initData: string }
 *
 * Exchanges the Mini App's signed initData for a normal Auth.js session (JWT cookie).
 * initData is verified here (HMAC with the bot token + 1 h freshness) to return a precise error, and
 * again inside the `telegram-miniapp` credentials provider that actually signs the user in.
 *
 * Cookies: in Telegram Web (web.telegram.org) the Mini App runs in a cross-site iframe, where the
 * default SameSite=Lax session cookie is never sent. On https we re-issue the session cookie with
 * `SameSite=None; Secure; Partitioned` (CHIPS), which works in that iframe and in the mobile/desktop
 * webviews. On plain http (local dev) browsers reject SameSite=None without Secure, so the cookie is
 * left as Lax — fine for opening /tg directly in a browser.
 */
function error(status: number, code: string, message: string) {
  return NextResponse.json({ error: { code, message } }, { status });
}

function isHttps(request: Request): boolean {
  const proto = request.headers.get("x-forwarded-proto")?.split(",")[0]?.trim();
  return proto ? proto === "https" : new URL(request.url).protocol === "https:";
}

export async function POST(request: Request) {
  const cfg = telegramConfig();
  if (!cfg) return error(404, "not_configured", "Telegram is not configured");

  const ip = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || request.headers.get("x-real-ip") || "unknown";
  const rl = await rateLimit(`tg:miniapp-session:${ip}`, 20, 60);
  if (!rl.ok) return error(429, "rate_limited", `Too many attempts. Try again in ${rl.retryAfterSec}s.`);

  let initData: unknown;
  try {
    initData = ((await request.json()) as { initData?: unknown })?.initData;
  } catch {
    return error(400, "bad_request", "Expected JSON body { initData }");
  }
  if (typeof initData !== "string" || !initData || initData.length > MAX_INIT_DATA_LENGTH) {
    return error(400, "bad_request", "initData is required");
  }

  const verified = verifyTelegramInitData(initData, { botToken: cfg.token, maxAgeSeconds: MINIAPP_INIT_DATA_MAX_AGE_SECONDS });
  if (!verified.ok) {
    logger.warn("telegram.miniapp.session.rejected", { reason: verified.reason });
    const message = verified.reason === "expired" ? "Mini App data expired. Close and reopen the app." : "Invalid Mini App data";
    return error(401, `init_data_${verified.reason}`, message);
  }

  try {
    await signIn(MINIAPP_PROVIDER_ID, { initData, redirect: false });
  } catch (err) {
    logger.warn("telegram.miniapp.session.signin_failed", { error: err instanceof Error ? err.name : "unknown" });
    return error(401, "signin_failed", "Could not sign in");
  }

  if (isHttps(request)) {
    const jar = await cookies();
    for (const c of jar.getAll()) {
      if (!isSessionCookieName(c.name)) continue;
      jar.set(c.name, c.value, {
        httpOnly: true,
        secure: true,
        sameSite: "none",
        partitioned: true,
        path: "/",
        maxAge: 30 * 24 * 60 * 60,
      });
    }
  }

  return NextResponse.json({ ok: true, user: { telegramId: verified.user.id, firstName: verified.user.first_name } });
}
