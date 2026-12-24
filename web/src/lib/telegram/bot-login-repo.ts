import "server-only";
import { db } from "@/lib/db";
import {
  BOT_LOGIN_TTL_SECONDS,
  hashSecret,
  isWellFormedSecret,
  newSecret,
  statusOf,
  type BotLoginProfile,
  type BotLoginRepo,
  type BotLoginStatus,
} from "./bot-login";

export async function createBotLoginRequest(now = new Date()): Promise<{ startToken: string; pollSecret: string; expiresAt: Date }> {
  const startToken = newSecret();
  const pollSecret = newSecret();
  const expiresAt = new Date(now.getTime() + BOT_LOGIN_TTL_SECONDS * 1000);
  // Opportunistic cleanup of old requests keeps the table tiny.
  await db().telegramLoginRequest.deleteMany({ where: { expiresAt: { lt: new Date(now.getTime() - 60 * 60 * 1000) } } });
  await db().telegramLoginRequest.create({
    data: { startTokenHash: hashSecret(startToken), pollSecretHash: hashSecret(pollSecret), expiresAt },
  });
  return { startToken, pollSecret, expiresAt };
}

export async function botLoginStatus(pollSecret: string | undefined, now = new Date()): Promise<BotLoginStatus> {
  if (!isWellFormedSecret(pollSecret)) return "unknown";
  const row = await db().telegramLoginRequest.findUnique({
    where: { pollSecretHash: hashSecret(pollSecret) },
    select: { confirmedAt: true, consumedAt: true, expiresAt: true },
  });
  return statusOf(row, now);
}

/** Single-use: marks the confirmed request consumed and returns its Telegram profile. */
export async function consumeBotLogin(pollSecret: string | undefined, now = new Date()): Promise<BotLoginProfile | null> {
  if (!isWellFormedSecret(pollSecret)) return null;
  const pollSecretHash = hashSecret(pollSecret);
  const { count } = await db().telegramLoginRequest.updateMany({
    where: { pollSecretHash, consumedAt: null, confirmedAt: { not: null }, expiresAt: { gt: now } },
    data: { consumedAt: now },
  });
  if (count !== 1) return null;
  const row = await db().telegramLoginRequest.findUnique({ where: { pollSecretHash }, select: { profile: true } });
  const p = row?.profile as Partial<BotLoginProfile> | null;
  if (!p || typeof p.id !== "number" || typeof p.first_name !== "string") return null;
  return { id: p.id, first_name: p.first_name, last_name: p.last_name, username: p.username };
}

export const prismaBotLoginRepo: BotLoginRepo = {
  async claim(startToken, telegramId, now = new Date()) {
    if (!isWellFormedSecret(startToken)) return null;
    const startTokenHash = hashSecret(startToken);
    // First Telegram user to open the link claims it; re-opening by the same user is fine.
    const { count } = await db().telegramLoginRequest.updateMany({
      where: {
        startTokenHash,
        consumedAt: null,
        confirmedAt: null,
        expiresAt: { gt: now },
        OR: [{ telegramId: null }, { telegramId }],
      },
      data: { telegramId },
    });
    if (count !== 1) return null;
    const row = await db().telegramLoginRequest.findUnique({ where: { startTokenHash }, select: { id: true } });
    return row;
  },
  async confirm(id, from, now = new Date()) {
    const profile: BotLoginProfile = { id: from.id, first_name: from.first_name, last_name: from.last_name, username: from.username };
    const { count } = await db().telegramLoginRequest.updateMany({
      where: { id, telegramId: BigInt(from.id), confirmedAt: null, consumedAt: null, expiresAt: { gt: now } },
      data: { confirmedAt: now, profile: { ...profile } },
    });
    return count === 1;
  },
  async cancel(id, telegramId) {
    await db().telegramLoginRequest.updateMany({
      where: { id, telegramId, consumedAt: null },
      data: { consumedAt: new Date() },
    });
  },
};
