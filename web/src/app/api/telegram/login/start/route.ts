import { NextResponse } from "next/server";
import { rateLimit } from "@/lib/rate-limit";
import { BOT_LOGIN_COOKIE, BOT_LOGIN_TTL_SECONDS, botLoginDeepLink } from "@/lib/telegram/bot-login";
import { createBotLoginRequest } from "@/lib/telegram/bot-login-repo";
import { telegramConfig } from "@/lib/telegram/config";

/**
 * POST /api/telegram/login/start
 * Starts a bot-confirmed website sign-in. Sets the poll secret as an HttpOnly cookie and returns the
 * t.me deep link the user opens to confirm in the bot. See src/lib/telegram/bot-login.ts.
 */
export async function POST(request: Request) {
  const cfg = telegramConfig();
  if (!cfg) return NextResponse.json({ error: { code: "not_configured", message: "Telegram is not configured" } }, { status: 404 });

  const ip = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || request.headers.get("x-real-ip") || "unknown";
  const rl = await rateLimit(`tg:login-start:${ip}`, 10, 60);
  if (!rl.ok) {
    return NextResponse.json(
      { error: { code: "rate_limited", message: `Too many attempts. Try again in ${rl.retryAfterSec}s.` } },
      { status: 429 },
    );
  }

  const { startToken, pollSecret, expiresAt } = await createBotLoginRequest();
  const res = NextResponse.json(
    { deepLink: botLoginDeepLink(cfg.botUsername, startToken), expiresAt: expiresAt.toISOString() },
    { headers: { "Cache-Control": "no-store" } },
  );
  res.cookies.set(BOT_LOGIN_COOKIE, pollSecret, {
    httpOnly: true,
    secure: new URL(request.url).protocol === "https:" || request.headers.get("x-forwarded-proto") === "https",
    sameSite: "lax",
    path: "/",
    maxAge: BOT_LOGIN_TTL_SECONDS,
  });
  return res;
}
