/**
 * Minimal structured logger (JSON lines). Swap the sink for a real backend
 * (OpenTelemetry, Datadog, Vercel log drains) without touching call sites.
 * Never pass secrets, tokens or raw auth payloads in `meta`.
 */
type Level = "debug" | "info" | "warn" | "error";

function write(level: Level, event: string, meta?: Record<string, unknown>) {
  const line = JSON.stringify({ ts: new Date().toISOString(), level, event, ...meta });
  if (level === "error") console.error(line);
  else if (level === "warn") console.warn(line);
  else console.log(line);
}

export const logger = {
  debug: (event: string, meta?: Record<string, unknown>) => {
    if (process.env.NODE_ENV !== "production") write("debug", event, meta);
  },
  info: (event: string, meta?: Record<string, unknown>) => write("info", event, meta),
  warn: (event: string, meta?: Record<string, unknown>) => write("warn", event, meta),
  error: (event: string, meta?: Record<string, unknown>) => write("error", event, meta),
};
