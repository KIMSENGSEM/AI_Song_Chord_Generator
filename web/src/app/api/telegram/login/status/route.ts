import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { BOT_LOGIN_COOKIE } from "@/lib/telegram/bot-login";
import { botLoginStatus } from "@/lib/telegram/bot-login-repo";

/** GET /api/telegram/login/status → { status: "pending" | "confirmed" | "expired" | "unknown" } */
export async function GET() {
  const secret = (await cookies()).get(BOT_LOGIN_COOKIE)?.value;
  const status = await botLoginStatus(secret);
  return NextResponse.json({ status }, { headers: { "Cache-Control": "no-store" } });
}
