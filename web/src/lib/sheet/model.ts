/**
 * Chord sheet document — the single editable representation stored in chord_sheets.content.
 * Produced by: audio analysis (Analysis team), image OCR (Import team), the editor (Sheets team).
 * Consumed by: editor, notation renderer, PDF/PNG export, Telegram, Mini App.
 *
 * Chords are positioned by bar + beat (not by time) so the sheet stays musical after edits;
 * `sourceMs` keeps the original detection time when the chord came from audio.
 */
import { z } from "zod";

export const SECTION_KINDS = ["INTRO", "VERSE", "PRE_CHORUS", "CHORUS", "BRIDGE", "SOLO", "OUTRO", "OTHER"] as const;

export const chordPlacementSchema = z.object({
  /** Chord symbol as displayed, e.g. "Dm", "C7", "Gsus4", "F/A", "Bbmaj7". */
  symbol: z.string().min(1).max(16),
  /** 1-based beat within the bar; fractional allowed (2.5 = the "and" of beat 2). */
  beat: z.number().min(1).max(16),
  sourceMs: z.number().int().nonnegative().optional(),
  confidence: z.number().min(0).max(1).optional(),
});

export const barSchema = z.object({
  id: z.string().min(1),
  chords: z.array(chordPlacementSchema).max(16),
  /** Optional lyric line under this bar (only when the user has rights to the lyrics). */
  lyrics: z.string().max(500).optional(),
});

export const sectionSchema = z.object({
  id: z.string().min(1),
  kind: z.enum(SECTION_KINDS),
  /** Display label, e.g. "Verse 2". */
  label: z.string().min(1).max(60),
  /** Play this section N times (rendered with repeat signs when > 1). */
  repeat: z.number().int().min(1).max(8).default(1),
  bars: z.array(barSchema).max(512),
});

export const sheetDocumentSchema = z.object({
  schemaVersion: z.literal(1),
  title: z.string().min(1).max(200),
  artist: z.string().max(200).optional(),
  /** Key as written in the sheet (already reflecting any transposition). */
  key: z.object({ tonic: z.string().regex(/^[A-G](#|b)?$/), mode: z.enum(["major", "minor"]) }).optional(),
  /** Semitones applied relative to the originally detected/imported key (for display and "reset"). */
  transpose: z.number().int().min(-11).max(11).default(0),
  bpm: z.number().positive().max(400).optional(),
  timeSignature: z.object({ beats: z.number().int().min(1).max(16), beatUnit: z.union([z.literal(2), z.literal(4), z.literal(8)]) }),
  layout: z.object({
    orientation: z.enum(["PORTRAIT", "LANDSCAPE"]).default("PORTRAIT"),
    barsPerSystem: z.number().int().min(1).max(8).default(4),
    /** Prefer flats or sharps when transposing/rendering. */
    accidentals: z.enum(["auto", "sharps", "flats"]).default("auto"),
    fontScale: z.number().min(0.6).max(2).default(1),
  }),
  sections: z.array(sectionSchema).max(64),
});

export type ChordPlacement = z.infer<typeof chordPlacementSchema>;
export type Bar = z.infer<typeof barSchema>;
export type Section = z.infer<typeof sectionSchema>;
export type SheetDocument = z.infer<typeof sheetDocumentSchema>;

/** Parse untrusted JSON (API input, DB content) into a SheetDocument; throws ZodError on invalid input. */
export function parseSheetDocument(value: unknown): SheetDocument {
  return sheetDocumentSchema.parse(value);
}

export function emptySheet(title: string, artist?: string): SheetDocument {
  return {
    schemaVersion: 1,
    title,
    artist,
    transpose: 0,
    timeSignature: { beats: 4, beatUnit: 4 },
    layout: { orientation: "PORTRAIT", barsPerSystem: 4, accidentals: "auto", fontScale: 1 },
    sections: [],
  };
}
