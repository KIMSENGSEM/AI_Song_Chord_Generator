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

/**
 * One melody event. `pitch` is scientific pitch with an optional accidental ("D5", "Bb4", "F#5");
 * null is a rest. Durations follow note values: "1" whole … "16" sixteenth, plus dots.
 * Accidentals are absolute (the renderer decides what to print against the key signature).
 */
export const MELODY_DURATIONS = ["1", "2", "4", "8", "16"] as const;
export const melodyNoteSchema = z.object({
  pitch: z
    .string()
    .regex(/^[A-G](#|b)?[2-6]$/)
    .nullable(),
  duration: z.enum(MELODY_DURATIONS),
  dots: z.number().int().min(0).max(2).default(0),
  /** Tie this note to the next one (same pitch). */
  tie: z.boolean().optional(),
  /** Syllable or word printed under this note. */
  lyric: z.string().max(40).optional(),
  /** Accent / fermata style articulations. */
  articulation: z.enum(["accent", "fermata", "staccato", "tenuto"]).optional(),
});

/** Road-map / navigation marks printed on a bar, as on a lead sheet. */
export const BAR_MARKS = ["segno", "coda", "toCoda", "ds", "dc", "dsAlCoda", "dcAlCoda", "dcAlFine", "dsAlFine", "fine", "fermata"] as const;

export const barSchema = z.object({
  id: z.string().min(1),
  chords: z.array(chordPlacementSchema).max(16),
  /** Optional lyric line under this bar (only when the user has rights to the lyrics). */
  lyrics: z.string().max(500).optional(),
  /**
   * Melody for this bar. Absent = no melody known (renderer draws slashes or a rest).
   * From audio it is an automatic transcription and may be wrong; the editor can fix it.
   */
  melody: z.array(melodyNoteSchema).max(64).optional(),
  /** Navigation marks on this bar (segno, coda, "To Coda", D.S. al Coda, Fine …). */
  marks: z.array(z.enum(BAR_MARKS)).max(4).optional(),
  /** Volta (ending) bracket starting at this bar, e.g. [1] or [1, 2] for "1.–2."; continues while the next bar repeats it. */
  volta: z.array(z.number().int().min(1).max(8)).max(4).optional(),
  /** Rehearsal mark in a box/circle above the bar, e.g. "A", "B", "R", "3". */
  rehearsal: z.string().max(4).optional(),
  /** Start a repeat here independently of sections (sections still render their own repeats). */
  repeatStart: z.boolean().optional(),
  /** End a repeat here (with optional play count). */
  repeatEnd: z.number().int().min(2).max(8).optional(),
  /** Short text above the staff at this bar ("Ch", "Solo", "rit."). */
  text: z.string().max(40).optional(),
  /** Instrument / cue text below the staff at this bar ("OR+VIO", "BASS"). */
  cue: z.string().max(40).optional(),
  /** Repeat-the-previous-bar sign (%) instead of notes; chords may still be printed above. */
  simile: z.boolean().optional(),
  /** Two-bar repeat sign (𝄎 over the barline): this bar and the next repeat the previous two bars. */
  simile2: z.boolean().optional(),
  /** Force a double barline at the end of this bar (section change without a new section). */
  doubleBarEnd: z.boolean().optional(),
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
  /** Composer / songwriter, printed under the title on the right. Falls back to `artist`. */
  composer: z.string().max(200).optional(),
  /** Arranger, printed with the label `arrangerLabel` (default "Arr.") in the one-line header. */
  arranger: z.string().max(200).optional(),
  arrangerLabel: z.string().max(40).optional(),
  /** Singer, printed with `singerLabel` (default "Singer"), e.g. Khmer "ច្រៀង". */
  singer: z.string().max(200).optional(),
  singerLabel: z.string().max(40).optional(),
  /** Label before the title in the one-line header, e.g. Khmer "បទ". */
  titleLabel: z.string().max(40).optional(),
  /** Free contact/info text in the header (e.g. phone) — only what the user typed. */
  headerNote: z.string().max(120).optional(),
  /** Credit line printed at the bottom of the last page, e.g. "Sok Vannak .10.10.2025". */
  credit: z.string().max(200).optional(),
  /** Tempo/style text above the first system, e.g. "Slow", "Moderato", "Bolero". */
  tempoText: z.string().max(60).optional(),
  /** Key as written in the sheet (already reflecting any transposition). */
  key: z.object({ tonic: z.string().regex(/^[A-G](#|b)?$/), mode: z.enum(["major", "minor"]) }).optional(),
  /** Semitones applied relative to the originally detected/imported key (for display and "reset"). */
  transpose: z.number().int().min(-11).max(11).default(0),
  bpm: z.number().positive().max(400).optional(),
  timeSignature: z.object({ beats: z.number().int().min(1).max(16), beatUnit: z.union([z.literal(2), z.literal(4), z.literal(8)]) }),
  layout: z.object({
    orientation: z.enum(["PORTRAIT", "LANDSCAPE"]).default("PORTRAIT"),
    barsPerSystem: z.number().int().min(1).max(12).default(4),
    /** Prefer flats or sharps when transposing/rendering. */
    accidentals: z.enum(["auto", "sharps", "flats"]).default("auto"),
    fontScale: z.number().min(0.6).max(2).default(1),
    /** "leadsheet" = classic printed lead-sheet look (serif title/chords, cream paper option). */
    style: z.enum(["modern", "leadsheet"]).default("leadsheet"),
    /** Paper colour for previews/PNG/PDF. */
    paper: z.enum(["white", "cream"]).default("white"),
    /** "centered" = big centred title (first sample); "line" = one-line header: arranger · ♩=bpm · title · singer. */
    header: z.enum(["centered", "line"]).default("centered"),
    /** Bars without melody: "rest" = whole rest; "blank" = empty staff (handwritten band-sheet look). Default follows the header style. */
    emptyBars: z.enum(["auto", "rest", "blank"]).default("auto"),
    /** Print the tempo as a metronome mark "♩ = 103" (uses bpm). */
    tempoMark: z.boolean().default(false),
    /** Show melody when bars have it; otherwise rhythm slashes. */
    showMelody: z.boolean().default(true),
  }),
  sections: z.array(sectionSchema).max(64),
});

export type ChordPlacement = z.infer<typeof chordPlacementSchema>;
export type MelodyNote = z.infer<typeof melodyNoteSchema>;
export type BarMark = (typeof BAR_MARKS)[number];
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
    layout: { orientation: "PORTRAIT", barsPerSystem: 4, accidentals: "auto", fontScale: 1, style: "leadsheet", paper: "white", header: "centered", emptyBars: "auto", tempoMark: false, showMelody: true },
    sections: [],
  };
}
