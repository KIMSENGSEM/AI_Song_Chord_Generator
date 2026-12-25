/** Pure formatting helpers for analysis results (shared by the summary component and tests). */
import type { SongSection } from "@/lib/analysis/engine";

/** 83500 → "1:23"; 3723000 → "1:02:03". Negative/invalid → "0:00". */
export function formatMs(ms: number): string {
  const total = Number.isFinite(ms) && ms > 0 ? Math.floor(ms / 1000) : 0;
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const ss = String(s).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
}

const SECTION_NAMES: Record<SongSection, string> = {
  INTRO: "Intro",
  VERSE: "Verse",
  PRE_CHORUS: "Pre-Chorus",
  CHORUS: "Chorus",
  BRIDGE: "Bridge",
  SOLO: "Solo",
  OUTRO: "Outro",
  OTHER: "Section",
};

/** "Verse 2" when the kind occurs more than once, else "Verse". */
export function sectionLabel(section: SongSection, ordinal: number, occurrences: number): string {
  const name = SECTION_NAMES[section] ?? "Section";
  return occurrences > 1 ? `${name} ${ordinal}` : name;
}

/** Confidence bucket used for subtle styling; null when unknown. */
export function confidenceLevel(c: number | null | undefined): "high" | "medium" | "low" | null {
  if (c === null || c === undefined || !Number.isFinite(c)) return null;
  if (c >= 0.6) return "high";
  if (c >= 0.35) return "medium";
  return "low";
}

export function formatPercent(c: number | null | undefined): string | null {
  return c === null || c === undefined || !Number.isFinite(c) ? null : `${Math.round(Math.min(1, Math.max(0, c)) * 100)}%`;
}

/** "D Minor" → "D minor" (stored text with a lower-case mode). */
export function formatKey(keySignature: string | null | undefined): string | null {
  if (!keySignature) return null;
  const [tonic, mode] = keySignature.split(" ");
  return mode ? `${tonic} ${mode.toLowerCase()}` : tonic;
}

export function formatBpm(bpm: number | null | undefined): string | null {
  return bpm && Number.isFinite(bpm) && bpm > 0 ? `${Math.round(bpm)}` : null;
}

/** Number of melody notes stored in an analysis' raw engine result; null when the engine sent none (older analyses). */
export function melodyNoteCount(rawResult: unknown): number | null {
  const melody = (rawResult as { melody?: unknown } | null | undefined)?.melody;
  return Array.isArray(melody) ? melody.length : null;
}
