/**
 * Chord Recognition Engine contract.
 *
 * Node.js orchestrates uploads, jobs and results; the actual audio → chord
 * recognition is done by a pluggable engine (e.g. a Python service running
 * chroma/beat-tracking/chord-recognition models, or a hosted MIR API).
 *
 * There is deliberately NO built-in mock engine: if no engine is configured,
 * analysis jobs fail with `EngineNotConfiguredError` instead of producing fake results.
 */

export type ChordQuality =
  | "MAJOR" | "MINOR" | "DOMINANT_7" | "MAJOR_7" | "MINOR_7"
  | "DIMINISHED" | "AUGMENTED" | "SUS2" | "SUS4" | "OTHER";

export type SongSection = "INTRO" | "VERSE" | "PRE_CHORUS" | "CHORUS" | "BRIDGE" | "SOLO" | "OUTRO" | "OTHER";

export interface DetectedChordResult {
  symbol: string; // "Dm", "C7", "Gsus4", "F/A"
  root: string; // "D"
  quality: ChordQuality;
  bass?: string;
  startMs: number;
  endMs: number;
  confidence?: number; // 0–1
}

export interface SectionResult {
  section: SongSection;
  startMs: number;
  endMs: number;
}

export interface AnalysisResult {
  engine: string;
  engineVersion: string;
  key?: { tonic: string; mode: "major" | "minor"; confidence?: number };
  durationMs?: number;
  bpm?: number;
  timeSignature?: string; // "4/4"
  beatsMs?: number[];
  downbeatsMs?: number[];
  chords: DetectedChordResult[];
  sections: SectionResult[];
  /**
   * Automatic melody transcription (lead line), monophonic, in time order. Optional: older engines
   * and songs where no clear lead line was found return none. Approximate — the editor can fix it.
   */
  melody?: MelodyEventResult[];
  raw?: unknown;
}

export interface MelodyEventResult {
  startMs: number;
  endMs: number;
  /** MIDI note number (60 = C4). */
  midi: number;
  confidence?: number;
}

export interface AnalysisInput {
  /** Short-lived signed URL the engine can fetch the audio from. */
  audioUrl: string;
  mimeType: string;
  durationMs?: number;
}

export interface ChordAnalysisEngine {
  readonly id: string;
  analyze(input: AnalysisInput, opts: { signal?: AbortSignal; onProgress?: (pct: number) => void }): Promise<AnalysisResult>;
  healthCheck(): Promise<{ ok: boolean; version?: string; detail?: string }>;
}

export class EngineNotConfiguredError extends Error {
  constructor() {
    super("No chord analysis engine is configured. Set ANALYSIS_ENGINE_URL (see README › Analysis engine).");
    this.name = "EngineNotConfiguredError";
  }
}

type EngineFactory = () => ChordAnalysisEngine | null;
const factories: EngineFactory[] = [];

/** Engines register themselves here (see src/lib/analysis/http-engine.ts and docs/contracts/engine-api.md). First configured one wins. */
export function registerEngine(factory: EngineFactory) {
  factories.push(factory);
}

export function getEngine(): ChordAnalysisEngine {
  for (const f of factories) {
    const engine = f();
    if (engine) return engine;
  }
  throw new EngineNotConfiguredError();
}
