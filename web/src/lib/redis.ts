/** Shared ioredis connection (only when REDIS_URL is set). Used by BullMQ and the rate limiter. */
import { Redis } from "ioredis";

const g = globalThis as unknown as { platformRedis?: Redis };

export function getRedis(): Redis | null {
  const url = process.env.REDIS_URL;
  if (!url) return null;
  // maxRetriesPerRequest: null is required by BullMQ workers (blocking commands).
  g.platformRedis ??= new Redis(url, { maxRetriesPerRequest: null, enableReadyCheck: true, lazyConnect: false });
  return g.platformRedis;
}
