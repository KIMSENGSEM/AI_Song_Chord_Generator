import NextAuth, { type NextAuthConfig, type Session } from "next-auth";
import { io } from "next/cache";
import Credentials from "next-auth/providers/credentials";
import Google from "next-auth/providers/google";
import { PrismaAdapter } from "@auth/prisma-adapter";
import { db } from "@/lib/db";
import { isGoogleConfigured, isTelegramConfigured } from "@/lib/env";
import { verifyTelegramInitData, verifyTelegramLogin } from "@/lib/auth/telegram";
import { MINIAPP_INIT_DATA_MAX_AGE_SECONDS, MINIAPP_PROVIDER_ID } from "@/lib/telegram/miniapp";
import { BOT_LOGIN_COOKIE, BOT_LOGIN_PROVIDER_ID, readCookie } from "@/lib/telegram/bot-login";
import { consumeBotLogin } from "@/lib/telegram/bot-login-repo";
import { logger } from "@/lib/logger";

const TELEGRAM_FIELDS = ["id", "first_name", "last_name", "username", "photo_url", "auth_date", "hash"] as const;

/** Find or create the app user behind a verified Telegram identity. */
async function upsertTelegramUser(user: {
  id: number;
  first_name: string;
  last_name?: string;
  username?: string;
  photo_url?: string;
}) {
  const telegramId = BigInt(user.id);
  const displayName = [user.first_name, user.last_name].filter(Boolean).join(" ");
  const profile = {
    username: user.username ?? null,
    firstName: user.first_name,
    lastName: user.last_name ?? null,
    photoUrl: user.photo_url ?? null,
    lastAuthAt: new Date(),
  };

  return db().$transaction(async (tx) => {
    const existing = await tx.telegramUser.findUnique({ where: { telegramId }, include: { user: true } });
    if (existing) {
      await tx.telegramUser.update({ where: { id: existing.id }, data: profile });
      return existing.user;
    }
    return tx.user.create({
      data: {
        name: displayName,
        image: user.photo_url ?? null,
        telegramUser: { create: { telegramId, ...profile } },
        subscription: { create: {} },
      },
    });
  });
}

function buildProviders(): NextAuthConfig["providers"] {
  const providers: NextAuthConfig["providers"] = [];
  if (isGoogleConfigured()) providers.push(Google);
  if (isTelegramConfigured()) {
    providers.push(
      Credentials({
        id: "telegram",
        name: "Telegram",
        credentials: Object.fromEntries(TELEGRAM_FIELDS.map((f) => [f, {}])),
        async authorize(credentials) {
          const payload = Object.fromEntries(
            TELEGRAM_FIELDS.map((f) => [f, typeof credentials?.[f] === "string" ? (credentials[f] as string) : undefined]),
          );
          const result = verifyTelegramLogin(payload, { botToken: process.env.TELEGRAM_BOT_TOKEN! });
          if (!result.ok) {
            logger.warn("auth.telegram.rejected", { reason: result.reason });
            return null;
          }
          const user = await upsertTelegramUser(result.user);
          return { id: user.id, name: user.name, email: user.email, image: user.image };
        },
      }),
      // Website sign-in confirmed in the bot (works without BotFather /setdomain). The browser's
      // HttpOnly poll-secret cookie identifies the confirmed, single-use request.
      Credentials({
        id: BOT_LOGIN_PROVIDER_ID,
        name: "Telegram (bot)",
        credentials: {},
        async authorize(_credentials, request) {
          const profile = await consumeBotLogin(readCookie(request.headers.get("cookie"), BOT_LOGIN_COOKIE));
          if (!profile) {
            logger.warn("auth.telegram_bot.rejected", {});
            return null;
          }
          const user = await upsertTelegramUser(profile);
          return { id: user.id, name: user.name, email: user.email, image: user.image };
        },
      }),
      // Channels team: Telegram Mini App sign-in. Same identity as the Login Widget (telegram_id), but the
      // payload is the Mini App `initData` string (different HMAC key) with a 1-hour freshness window.
      // Used by POST /api/telegram/miniapp/session, which also fixes the cookie for Telegram's webview.
      Credentials({
        id: MINIAPP_PROVIDER_ID,
        name: "Telegram Mini App",
        credentials: { initData: {} },
        async authorize(credentials) {
          const initData = typeof credentials?.initData === "string" ? credentials.initData : "";
          const result = verifyTelegramInitData(initData, {
            botToken: process.env.TELEGRAM_BOT_TOKEN!,
            maxAgeSeconds: MINIAPP_INIT_DATA_MAX_AGE_SECONDS,
          });
          if (!result.ok) {
            logger.warn("auth.telegram_miniapp.rejected", { reason: result.reason });
            return null;
          }
          const user = await upsertTelegramUser(result.user);
          return { id: user.id, name: user.name, email: user.email, image: user.image };
        },
      }),
    );
  }
  return providers;
}

// Lazy init: config (and the DB client) is built on first request, not at import/build time.
export const { handlers, auth, signIn, signOut } = NextAuth(() => ({
  adapter: PrismaAdapter(db()),
  // Credentials providers require JWT sessions; we use JWT for every provider for consistency.
  session: { strategy: "jwt", maxAge: 30 * 24 * 60 * 60 },
  pages: { signIn: "/login" },
  providers: buildProviders(),
  callbacks: {
    jwt({ token, user }) {
      if (user?.id) token.uid = user.id;
      return token;
    },
    session({ session, token }) {
      if (token.uid && session.user) session.user.id = token.uid as string;
      return session;
    },
  },
  events: {
    async createUser({ user }) {
      // Google sign-ups go through the adapter; give them a FREE plan row.
      if (user.id) await db().subscription.upsert({ where: { userId: user.id }, create: { userId: user.id }, update: {} });
    },
  },
}));

/**
 * Read the session from a Server Component. `io()` marks the read as request-time so
 * Cache Components never tries to prerender it (Auth.js uses crypto randomness internally).
 */
export async function getSession(): Promise<Session | null> {
  await io();
  return auth();
}

/** Returns the signed-in user's id, or null. Use in every server-side data access. */
export async function currentUserId(): Promise<string | null> {
  const session = await getSession();
  return session?.user?.id ?? null;
}
