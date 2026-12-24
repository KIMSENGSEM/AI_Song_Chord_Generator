import "server-only";
import { db } from "@/lib/db";

/** Telegram connection status for /settings. */
export async function getTelegramConnection(userId: string) {
  const user = await db().user.findUnique({
    where: { id: userId },
    select: {
      accounts: { select: { provider: true } },
      telegramUser: { select: { username: true, firstName: true, chatId: true, createdAt: true } },
    },
  });
  const tg = user?.telegramUser ?? null;
  return {
    connected: Boolean(tg),
    username: tg?.username ?? null,
    firstName: tg?.firstName ?? null,
    /** The user has pressed Start in the bot, so it can send them messages. */
    botStarted: tg?.chatId != null,
    connectedAt: tg?.createdAt ?? null,
    /** Another sign-in method exists, so removing Telegram can't lock the user out. */
    canDisconnect: Boolean(tg) && (user?.accounts.length ?? 0) > 0,
  };
}

export type DisconnectResult = { ok: true } | { ok: false; reason: "not_connected" | "only_sign_in_method" };

/** Remove the Telegram link, unless Telegram is the user's only way to sign in. */
export async function disconnectTelegram(userId: string): Promise<DisconnectResult> {
  return db().$transaction(async (tx) => {
    const tg = await tx.telegramUser.findUnique({ where: { userId }, select: { id: true } });
    if (!tg) return { ok: false, reason: "not_connected" } as const;
    const otherMethods = await tx.account.count({ where: { userId } });
    if (otherMethods === 0) return { ok: false, reason: "only_sign_in_method" } as const;
    await tx.telegramUser.delete({ where: { id: tg.id } });
    return { ok: true } as const;
  });
}
