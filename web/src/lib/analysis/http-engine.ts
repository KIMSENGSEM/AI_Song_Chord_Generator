/**
 * ChordAnalysisEngine over HTTP — the Node side of docs/contracts/engine-api.md.
 *
 * Configuration (server env):
 *   ANALYSIS_ENGINE_URL    base URL of the engine, e.g. http://localhost:8001  (unset → no engine)
 *   ANALYSIS_ENGINE_TOKEN  bearer token; must equal the engine's ENGINE_TOKEN
 *   ANALYSIS_ENGINE_TIMEOUT_MS  per-request timeout for /v1/analyze (default 600000 = 10 min)
 *
 * Registration: importing this module registers the engine factory with `registerEngine` (once).
 * Code that calls `getEngine()` must make sure this module was loaded — call
 * `ensureEnginesRegistered()` (idempotent) before `getEngine()`.
 *
 * Melody: optional and approximate, so it is sanitised rather than validated strictly — invalid
 * events are dropped (a bad melody never fails the job), the rest are sorted, made monophonic and
 * capped at MAX_MELODY_EVENTS. A non-array `melody` is ignored.
 *
 * Errors: 400/401/413/422 → PermanentJobError (retrying cannot help); 5xx, network errors and
 * timeouts → plain Error (the job runtime retries those).
 */
import { z } from "zod";
import { PermanentJobError } from "@/lib/queue/types";
import {
  registerEngine,
  type AnalysisInput,
  type AnalysisResult,
  type ChordAnalysisEngine,
  type MelodyEventResult,
} from "./engine";

const QUALITIES = [
  "MAJOR", "MINOR", "DOMINANT_7", "MAJOR_7", "MINOR_7", "DIMINISHED", "AUGMENTED", "SUS2", "SUS4", "OTHER",
] as const;
const SECTIONS = ["INTRO", "VERSE", "PRE_CHORUS", "CHORUS", "BRIDGE", "SOLO", "OUTRO", "OTHER"] as const;

const ms = z.number().finite().nonnegative();
/** null from the engine (Python None) means "unknown" → undefined in AnalysisResult. */
const opt = <T extends z.ZodType>(s: T) => s.nullish().transform((v) => v ?? undefined);

/** Upper bound on melody events kept from one analysis (~10 notes/s for 16 minutes). */
export const MAX_MELODY_EVENTS = 10000;

const melodyEventSchema = z.object({
  startMs: ms,
  endMs: ms,
  midi: z.number().finite().min(0).max(127),
  confidence: opt(z.number().finite()),
});

/** Keep valid melody events, in time order, without overlaps, at most MAX_MELODY_EVENTS. */
export function sanitizeMelody(value: unknown): MelodyEventResult[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const events: MelodyEventResult[] = [];
  for (const item of value.slice(0, MAX_MELODY_EVENTS * 2)) {
    const r = melodyEventSchema.safeParse(item);
    if (!r.success || r.data.endMs <= r.data.startMs) continue;
    const ev: MelodyEventResult = { startMs: r.data.startMs, endMs: r.data.endMs, midi: Math.round(r.data.midi) };
    if (r.data.confidence !== undefined) ev.confidence = Math.min(1, Math.max(0, r.data.confidence));
    events.push(ev);
  }
  events.sort((a, b) => a.startMs - b.startMs);
  const out: MelodyEventResult[] = [];
  for (const ev of events) {
    const prev = out[out.length - 1];
    if (prev && ev.startMs < prev.endMs) {
      if (ev.startMs <= prev.startMs) continue; // same onset: keep the first
      prev.endMs = ev.startMs; // overlap: trim the earlier note (monophonic)
    }
    out.push(ev);
    if (out.length >= MAX_MELODY_EVENTS) break;
  }
  return out;
}

export const analysisResultSchema = z
  .object({
    engine: z.string().min(1).max(100),
    engineVersion: z.string().min(1).max(50),
    durationMs: opt(ms),
    key: opt(
      z.object({
        tonic: z.string().regex(/^[A-G](#|b)?$/),
        mode: z.enum(["major", "minor"]),
        confidence: opt(z.number().min(0).max(1)),
      }),
    ),
    bpm: opt(z.number().positive().max(400)),
    timeSignature: opt(z.string().regex(/^\d{1,2}\/(2|4|8)$/)),
    beatsMs: opt(z.array(ms).max(20000)),
    downbeatsMs: opt(z.array(ms).max(10000)),
    chords: z
      .array(
        z.object({
          symbol: z.string().min(1).max(16),
          root: z.string().regex(/^[A-G](#|b)?$/),
          quality: z.enum(QUALITIES),
          bass: opt(z.string().regex(/^[A-G](#|b)?$/)),
          startMs: ms,
          endMs: ms,
          confidence: opt(z.number().min(0).max(1)),
        }),
      )
      .max(20000),
    sections: z.array(z.object({ section: z.enum(SECTIONS), startMs: ms, endMs: ms })).max(500),
    melody: z.unknown().optional().transform(sanitizeMelody),
    raw: z.unknown().optional(),
  })
  .refine((r) => r.chords.every((c) => c.endMs > c.startMs), "chord endMs must be after startMs");

const healthSchema = z.object({ ok: z.boolean(), engine: z.string().optional(), version: z.string().optional() });

export interface HttpEngineOptions {
  baseUrl: string;
  token?: string;
  /** Timeout for /v1/analyze in ms (default 10 min). Health checks use 5 s. */
  timeoutMs?: number;
  /** Injected for tests. */
  fetch?: typeof fetch;
}

const PERMANENT_STATUSES = new Set([400, 401, 403, 404, 413, 415, 422]);

export class HttpChordAnalysisEngine implements ChordAnalysisEngine {
  readonly id = "http";
  private readonly baseUrl: string;
  private readonly token: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;

  constructor(opts: HttpEngineOptions) {
    this.baseUrl = opts.baseUrl.replace(/\/+$/, "");
    this.token = opts.token ?? "";
    this.timeoutMs = opts.timeoutMs ?? 600_000;
    this.fetchImpl = opts.fetch ?? fetch;
  }

  private headers(): Record<string, string> {
    return { authorization: `Bearer ${this.token}`, accept: "application/json" };
  }

  async analyze(
    input: AnalysisInput,
    opts: { signal?: AbortSignal; onProgress?: (pct: number) => void } = {},
  ): Promise<AnalysisResult> {
    const timeout = AbortSignal.timeout(this.timeoutMs);
    const signal = opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout;
    opts.onProgress?.(5);
    let res: Response;
    try {
      res = await this.fetchImpl(`${this.baseUrl}/v1/analyze`, {
        method: "POST",
        headers: { ...this.headers(), "content-type": "application/json" },
        body: JSON.stringify({ audio_url: input.audioUrl, mime_type: input.mimeType, duration_ms: input.durationMs }),
        signal,
      });
    } catch (err) {
      if (opts.signal?.aborted) throw err; // shutdown/job timeout: let the runtime decide
      if (timeout.aborted) throw new Error(`Analysis engine timed out after ${this.timeoutMs} ms`);
      throw new Error(`Analysis engine unreachable: ${err instanceof Error ? err.message : String(err)}`);
    }

    if (!res.ok) {
      const code = await errorCode(res);
      const message = `Analysis engine rejected the request: HTTP ${res.status}${code ? ` (${code})` : ""}`;
      if (PERMANENT_STATUSES.has(res.status)) throw new PermanentJobError(describe(res.status, code, message));
      throw new Error(message);
    }

    let json: unknown;
    try {
      json = await res.json();
    } catch {
      throw new Error("Analysis engine returned invalid JSON");
    }
    const parsed = analysisResultSchema.safeParse(json);
    if (!parsed.success) {
      // A contract violation will not fix itself on retry.
      throw new PermanentJobError(`Analysis engine response does not match the contract: ${parsed.error.issues[0]?.message ?? "invalid"}`);
    }
    opts.onProgress?.(95);
    return parsed.data as AnalysisResult;
  }

  async healthCheck(): Promise<{ ok: boolean; version?: string; detail?: string }> {
    try {
      const res = await this.fetchImpl(`${this.baseUrl}/v1/health`, {
        headers: this.headers(),
        signal: AbortSignal.timeout(5000),
      });
      if (!res.ok) return { ok: false, detail: `HTTP ${res.status}` };
      const body = healthSchema.safeParse(await res.json());
      if (!body.success) return { ok: false, detail: "invalid health response" };
      return { ok: body.data.ok, version: body.data.version, detail: body.data.engine };
    } catch (err) {
      return { ok: false, detail: err instanceof Error ? err.message : String(err) };
    }
  }
}

async function errorCode(res: Response): Promise<string | undefined> {
  try {
    const body = (await res.json()) as { error?: unknown };
    return typeof body?.error === "string" ? body.error.slice(0, 64) : undefined;
  } catch {
    return undefined;
  }
}

/** User-facing messages for permanent failures (shown as the job's error message). */
function describe(status: number, code: string | undefined, fallback: string): string {
  if (code === "unsupported_audio") return "The audio file could not be decoded. Supported formats: MP3, WAV, M4A, FLAC, AAC.";
  if (code === "too_large" || status === 413) return "The audio file is too large or too long for analysis.";
  if (code === "no_musical_content" || status === 422) return "No musical content was detected in this recording.";
  if (status === 401 || status === 403) return "The analysis engine rejected our credentials (check ANALYSIS_ENGINE_TOKEN).";
  return fallback;
}

/** Engine from env, or null when ANALYSIS_ENGINE_URL is not set. */
export function createHttpEngineFromEnv(vars: Record<string, string | undefined> = process.env): HttpChordAnalysisEngine | null {
  const baseUrl = vars.ANALYSIS_ENGINE_URL?.trim();
  if (!baseUrl) return null;
  const timeout = Number(vars.ANALYSIS_ENGINE_TIMEOUT_MS);
  return new HttpChordAnalysisEngine({
    baseUrl,
    token: vars.ANALYSIS_ENGINE_TOKEN,
    timeoutMs: Number.isFinite(timeout) && timeout > 0 ? timeout : undefined,
  });
}

// Module-scoped (not global) on purpose: the registry in ./engine is module state too, so when both
// are re-evaluated (dev hot reload) the factory is registered again into the fresh registry.
let registered = false;

/** Register the HTTP engine factory once (idempotent). The factory reads env on every getEngine(). */
export function ensureEnginesRegistered(): void {
  if (registered) return;
  registered = true;
  registerEngine(() => createHttpEngineFromEnv());
}

ensureEnginesRegistered();
