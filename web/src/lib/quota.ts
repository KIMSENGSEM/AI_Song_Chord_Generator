import "server-only";
import { db } from "@/lib/db";
import { nextPeriodEnd } from "@/lib/quota-period";

/**
 * Monthly analysis quota (subscriptions.monthly_quota / used_this_period).
 *
 * - `used_this_period` is incremented by the AUDIO_ANALYSIS worker when an analysis is stored
 *   (once per job — the handler is idempotent).
 * - Enforcement happens before a new analysis is queued (web upload, presigned upload, Telegram bot,
 *   Mini App) and also counts analyses already queued or running, so a burst of uploads cannot
 *   overshoot the limit.
 * - Periods are calendar months (UTC). The first check after a period ends resets the counter.
 */

export class QuotaExceededError extends Error {
  constructor(readonly limit: number) {
    super(`You've used all ${limit} song analyses for this month. Your quota resets on the 1st.`);
    this.name = "QuotaExceededError";
  }
}

export { nextPeriodEnd };

export async function analysisQuota(userId: string, now = new Date()) {
  const prisma = db();
  // Ensure a row exists (users created before subscriptions existed get the FREE plan).
  await prisma.subscription.upsert({
    where: { userId },
    create: { userId, currentPeriodEnd: nextPeriodEnd(now) },
    update: {},
  });
  // Roll the period over atomically if it has ended (or was never set).
  await prisma.subscription.updateMany({
    where: { userId, OR: [{ currentPeriodEnd: null }, { currentPeriodEnd: { lte: now } }] },
    data: { usedThisPeriod: 0, currentPeriodEnd: nextPeriodEnd(now) },
  });
  const [sub, inFlight] = await Promise.all([
    prisma.subscription.findUniqueOrThrow({ where: { userId }, select: { monthlyQuota: true, usedThisPeriod: true } }),
    prisma.processingJob.count({
      where: { userId, type: "AUDIO_ANALYSIS", status: { in: ["UPLOADING", "PENDING", "PROCESSING"] } },
    }),
  ]);
  const remaining = Math.max(0, sub.monthlyQuota - sub.usedThisPeriod - inFlight);
  return { limit: sub.monthlyQuota, used: sub.usedThisPeriod, inFlight, remaining };
}

/** Throws QuotaExceededError when the user cannot start another analysis this period. */
export async function assertAnalysisQuota(userId: string): Promise<void> {
  const q = await analysisQuota(userId);
  if (q.remaining <= 0) throw new QuotaExceededError(q.limit);
}
