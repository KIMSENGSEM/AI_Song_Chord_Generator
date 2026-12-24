import "server-only";
import { z } from "zod";

/**
 * Server environment, validated once on first use.
 * Optional groups (Google, Telegram, Redis, storage, engine) let the app boot with
 * partial configuration; features check `isConfigured` helpers and fail loudly when used unconfigured.
 */
const schema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  DATABASE_URL: z.string().url(),
  AUTH_SECRET: z.string().min(32, "AUTH_SECRET must be at least 32 characters (run: npx auth secret)"),
  APP_URL: z.string().url().default("http://localhost:3000"),

  AUTH_GOOGLE_ID: z.string().optional(),
  AUTH_GOOGLE_SECRET: z.string().optional(),

  TELEGRAM_BOT_TOKEN: z.string().optional(),
  NEXT_PUBLIC_TELEGRAM_BOT_USERNAME: z.string().optional(),
  // Channels team: bot webhook secret (Telegram allows 1-256 chars of A-Z a-z 0-9 _ -) and optional API root
  // (a local Bot API server, or a fake server in tests). Default root: https://api.telegram.org
  // Empty strings (as copied from .env.example) count as unset.
  TELEGRAM_WEBHOOK_SECRET: z.preprocess(
    (v) => (v === "" ? undefined : v),
    z.string().regex(/^[A-Za-z0-9_-]{16,256}$/, "16-256 chars of A-Z a-z 0-9 _ -").optional(),
  ),
  TELEGRAM_API_ROOT: z.preprocess((v) => (v === "" ? undefined : v), z.string().url().optional()),

  REDIS_URL: z.string().url().optional(),

  STORAGE_ENDPOINT: z.string().url().optional(),
  STORAGE_REGION: z.string().default("auto"),
  STORAGE_BUCKET: z.string().optional(),
  STORAGE_ACCESS_KEY_ID: z.string().optional(),
  STORAGE_SECRET_ACCESS_KEY: z.string().optional(),
  /** "true" for MinIO and other path-style endpoints. R2 and AWS work with the default (false). */
  STORAGE_FORCE_PATH_STYLE: z.enum(["true", "false"]).default("false"),
  /** Local driver only (used when STORAGE_BUCKET is unset): directory for stored files. Default: <cwd>/.storage */
  STORAGE_LOCAL_DIR: z.string().optional(),
  /** Vercel Blob (private store). Used when S3 is not configured. */
  BLOB_READ_WRITE_TOKEN: z.preprocess((v) => (v === "" ? undefined : v), z.string().optional()),

  ANALYSIS_ENGINE_URL: z.string().url().optional(),
  ANALYSIS_ENGINE_TOKEN: z.string().optional(),

  MAX_AUDIO_UPLOAD_MB: z.coerce.number().int().positive().default(50),

  /** Worker: jobs run in parallel per worker process. */
  WORKER_CONCURRENCY: z.coerce.number().int().min(1).max(32).default(2),
  /** Worker: a job is aborted (and retried) after this many seconds. */
  JOB_TIMEOUT_SEC: z.coerce.number().int().min(5).default(900), // > ANALYSIS_ENGINE_TIMEOUT_MS (600 s)
});

export type Env = z.infer<typeof schema>;

let cached: Env | undefined;

export function env(): Env {
  if (cached) return cached;
  // Treat empty values (KEY="" as in .env.example) as unset so optional URL fields validate.
  const raw = Object.fromEntries(Object.entries(process.env).filter(([, v]) => v !== undefined && v !== ""));
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `  - ${i.path.join(".")}: ${i.message}`).join("\n");
    throw new Error(`Invalid server environment:\n${issues}\nSee .env.example.`);
  }
  cached = parsed.data;
  return cached;
}

export const isGoogleConfigured = () => Boolean(process.env.AUTH_GOOGLE_ID && process.env.AUTH_GOOGLE_SECRET);
/** S3-compatible storage is used when bucket and credentials are set; otherwise the local driver. */
export const isBlobConfigured = () => Boolean(process.env.BLOB_READ_WRITE_TOKEN);

export const isS3Configured = () =>
  Boolean(process.env.STORAGE_BUCKET && process.env.STORAGE_ACCESS_KEY_ID && process.env.STORAGE_SECRET_ACCESS_KEY);
export const isTelegramConfigured = () =>
  Boolean(process.env.TELEGRAM_BOT_TOKEN && process.env.NEXT_PUBLIC_TELEGRAM_BOT_USERNAME);
