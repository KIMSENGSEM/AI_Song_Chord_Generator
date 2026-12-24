/**
 * Sliding-window rate limiter (Platform team).
 *
 *   const { ok, retryAfterSec } = await rateLimit(`upload:${userId}`, 10, 3600);
 *
 * Uses Redis (sorted-set sliding log, atomic Lua) when REDIS_URL is set so limits hold across
 * instances; otherwise an in-memory sliding log per server process (fine for one instance / dev).
 */
import { randomBytes } from "node:crypto";
import { getRedis } from "@/lib/redis";
import { logger } from "@/lib/logger";

export interface RateLimitResult {
  ok: boolean;
  /** Seconds until the next request would be allowed (0 when ok). */
  retryAfterSec: number;
}

/** In-memory sliding log. Exported for tests; `now` is injectable. */
export function createMemoryLimiter(opts: { maxKeys?: number; now?: () => number } = {}) {
  const hits = new Map<string, number[]>();
  const maxKeys = opts.maxKeys ?? 10_000;
  const now = opts.now ?? Date.now;

  return function check(key: string, limit: number, windowSec: number): RateLimitResult {
    const t = now();
    const windowMs = windowSec * 1000;
    const log = (hits.get(key) ?? []).filter((ts) => ts > t - windowMs);
    if (log.length >= limit) {
      hits.set(key, log);
      const retryMs = log[0] + windowMs - t;
      return { ok: false, retryAfterSec: Math.max(1, Math.ceil(retryMs / 1000)) };
    }
    log.push(t);
    hits.delete(key); // re-insert to keep Map order ≈ least recently used first
    hits.set(key, log);
    if (hits.size > maxKeys) {
      const oldest = hits.keys().next().value;
      if (oldest !== undefined) hits.delete(oldest);
    }
    return { ok: true, retryAfterSec: 0 };
  };
}

const memory = createMemoryLimiter();

// KEYS[1]=zset  ARGV: now(ms), window(ms), limit, member
const SLIDING_LOG = `
local key = KEYS[1]
local now = tonumber(ARGV[1])
local window = tonumber(ARGV[2])
local limit = tonumber(ARGV[3])
redis.call('ZREMRANGEBYSCORE', key, '-inf', now - window)
local count = redis.call('ZCARD', key)
if count >= limit then
  local oldest = redis.call('ZRANGE', key, 0, 0, 'WITHSCORES')
  local retry = window
  if oldest[2] then retry = tonumber(oldest[2]) + window - now end
  return {0, retry}
end
redis.call('ZADD', key, now, ARGV[4])
redis.call('PEXPIRE', key, window)
return {1, 0}
`;

export async function rateLimit(key: string, limit: number, windowSec: number): Promise<RateLimitResult> {
  if (limit <= 0) return { ok: false, retryAfterSec: windowSec };
  const redis = getRedis();
  if (redis) {
    try {
      const [ok, retryMs] = (await redis.eval(
        SLIDING_LOG,
        1,
        `ratelimit:${key}`,
        Date.now(),
        windowSec * 1000,
        limit,
        `${Date.now()}-${randomBytes(4).toString("hex")}`,
      )) as [number, number];
      return ok === 1 ? { ok: true, retryAfterSec: 0 } : { ok: false, retryAfterSec: Math.max(1, Math.ceil(retryMs / 1000)) };
    } catch (err) {
      logger.warn("ratelimit.redis_failed", { error: err instanceof Error ? err.message : String(err) });
      // fall through to the per-process limiter rather than disabling limits
    }
  }
  return memory(key, limit, windowSec);
}
