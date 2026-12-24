/** Retry policy shared by the queue drivers. Pure (no I/O) so it can be unit-tested. */
export const DEFAULT_MAX_ATTEMPTS = 3;
export const BACKOFF_BASE_MS = 5_000;
export const BACKOFF_MAX_MS = 10 * 60_000;

/**
 * Exponential backoff after a failed attempt: base · 2^(attempt−1), capped, with ±20 % jitter.
 * `attempt` is the attempt that just failed (1-based).
 */
export function backoffMs(attempt: number, random: () => number = Math.random): number {
  const exp = BACKOFF_BASE_MS * 2 ** Math.max(0, attempt - 1);
  const capped = Math.min(BACKOFF_MAX_MS, exp);
  const jitter = 1 + (random() * 0.4 - 0.2);
  return Math.round(Math.min(BACKOFF_MAX_MS, capped * jitter));
}

/** Clamp a progress value to an integer 0–100. */
export function clampProgress(pct: number): number {
  if (!Number.isFinite(pct)) return 0;
  return Math.max(0, Math.min(100, Math.round(pct)));
}

/** Error text stored on the job row and shown to the user: one line, bounded, no stack. */
export function jobErrorMessage(err: unknown): string {
  const msg = err instanceof Error ? err.message : typeof err === "string" ? err : "Unknown error";
  return (msg.split("\n")[0] || "Unknown error").slice(0, 500);
}

/** Reserved payload key carrying the per-job attempt limit (no max_attempts column yet). */
export const MAX_ATTEMPTS_KEY = "__maxAttempts";

export function readMaxAttempts(payload: unknown): number {
  const v = payload && typeof payload === "object" ? (payload as Record<string, unknown>)[MAX_ATTEMPTS_KEY] : undefined;
  return typeof v === "number" && Number.isInteger(v) && v >= 1 ? v : DEFAULT_MAX_ATTEMPTS;
}

/** The payload handed to handlers, without reserved keys. */
export function handlerPayload<T>(payload: unknown): T {
  if (!payload || typeof payload !== "object") return payload as T;
  const rest = { ...(payload as Record<string, unknown>) };
  delete rest[MAX_ATTEMPTS_KEY];
  return rest as T;
}
