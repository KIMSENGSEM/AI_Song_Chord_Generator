/**
 * Melody helpers shared by layout, renderer and editor: note lengths, bar-fill validation, staff positions
 * and the compact text syntax the bar editor uses ("D5/8 F5/8 A5/4. r/2").
 * Pure and isomorphic (no DOM, no fonts).
 */
import { MELODY_DURATIONS, melodyNoteSchema, type Bar, type MelodyNote, type SheetDocument } from "./model";

type Duration = (typeof MELODY_DURATIONS)[number];
type Articulation = NonNullable<MelodyNote["articulation"]>;

/** Length of a note in quarter notes (dots included). */
export function noteQuarters(note: Pick<MelodyNote, "duration" | "dots">): number {
  const base = 4 / Number(note.duration);
  const dots = note.dots ?? 0;
  return base * (2 - 1 / 2 ** dots);
}

/** Total length of a melody in quarter notes. */
export function melodyQuarters(melody: readonly Pick<MelodyNote, "duration" | "dots">[]): number {
  return melody.reduce((sum, n) => sum + noteQuarters(n), 0);
}

/** Capacity of one bar in quarter notes, e.g. 4/4 → 4, 6/8 → 3. */
export function barQuarters(ts: SheetDocument["timeSignature"]): number {
  return (ts.beats * 4) / ts.beatUnit;
}

export interface MelodyFit {
  /** Exactly fills the bar. */
  ok: boolean;
  /** Quarter notes written / expected. */
  actual: number;
  expected: number;
  status: "empty" | "full" | "short" | "long";
}

/** Does a bar's melody fill the bar exactly? The renderer still draws short/long bars (VexFlow soft mode). */
export function melodyFit(melody: readonly Pick<MelodyNote, "duration" | "dots">[] | undefined, ts: SheetDocument["timeSignature"]): MelodyFit {
  const expected = barQuarters(ts);
  if (!melody || melody.length === 0) return { ok: false, actual: 0, expected, status: "empty" };
  const actual = melodyQuarters(melody);
  const eps = 1e-6;
  const status = Math.abs(actual - expected) < eps ? "full" : actual < expected ? "short" : "long";
  return { ok: status === "full", actual, expected, status };
}

/** True when the sheet should draw melody notes (any bar has a melody and the layout shows it). */
export function docHasMelody(doc: SheetDocument): boolean {
  if (doc.layout.showMelody === false) return false;
  return doc.sections.some((s) => s.bars.some((b) => (b.melody?.length ?? 0) > 0));
}

export function barHasMelody(bar: Bar, showMelody: boolean): boolean {
  return showMelody && (bar.melody?.length ?? 0) > 0;
}

// ───────────────────────── Staff positions ─────────────────────────

const LETTERS = "CDEFGAB";
/** Diatonic step index of the treble staff's top line (F5) and bottom line (E4). */
const TOP_LINE = 5 * 7 + 3;
const BOTTOM_LINE = 4 * 7 + 2;
const MIDDLE_LINE = 4 * 7 + 6;
/** VexFlow units: half a staff space and the default stem length. */
const HALF_SPACE = 5;
const STEM = 35;

/** Diatonic step index (C0 = 0) of a pitch like "Bb4". */
export function diatonicIndex(pitch: string): number {
  const letter = LETTERS.indexOf(pitch[0].toUpperCase());
  const octave = Number(pitch[pitch.length - 1]);
  return octave * 7 + letter;
}

/** VexFlow key string for a pitch: "F#5" → "f#/5". */
export function vexKey(pitch: string): string {
  const octave = pitch[pitch.length - 1];
  return `${pitch.slice(0, -1).toLowerCase()}/${octave}`;
}

/**
 * How far (VexFlow units) a bar's notes reach above the top staff line and below the bottom line,
 * including stems (up-stems below the middle line, down-stems from it). Used to keep chord symbols and
 * lyrics clear of the notes. Approximate: beams can lengthen stems slightly; callers add a margin.
 */
export function melodyExtent(melody: readonly MelodyNote[] | undefined): { above: number; below: number } {
  let above = 0;
  let below = 0;
  for (const n of melody ?? []) {
    if (!n.pitch) continue;
    const idx = diatonicIndex(n.pitch);
    const stemUp = idx < MIDDLE_LINE;
    const stem = n.duration === "1" ? 0 : STEM;
    // Note centre relative to the top / bottom line; the head adds half a space, the stem a full stem length.
    const centerAbove = (idx - TOP_LINE) * HALF_SPACE;
    const centerBelow = (BOTTOM_LINE - idx) * HALF_SPACE;
    const top = Math.max(centerAbove + HALF_SPACE, stemUp ? centerAbove + stem : -Infinity);
    // Articulations sit on the notehead side (fermata always above): leave room for them.
    const art = n.articulation ? (n.articulation === "fermata" ? 22 : 18) : 0;
    const artAbove = n.articulation === "fermata" || !stemUp;
    above = Math.max(above, top, artAbove ? Math.max(top, 0) + art : -Infinity);
    below = Math.max(below, artAbove ? centerBelow + HALF_SPACE : Math.max(centerBelow + HALF_SPACE, 0) + art, stemUp ? -Infinity : centerBelow + stem);
  }
  return { above: Math.max(0, above), below: Math.max(0, below) };
}

// ───────────────────────── Text syntax ─────────────────────────

const ART_CODES: Record<string, Articulation> = { acc: "accent", stacc: "staccato", ten: "tenuto", ferm: "fermata" };
const ART_NAMES: Record<Articulation, string> = { accent: "acc", staccato: "stacc", tenuto: "ten", fermata: "ferm" };

const TOKEN = /^(r|[A-Ga-g](?:#|b)?[2-6])\/(16|8|4|2|1)(\.{0,2})(~?)(?:!(acc|stacc|ten|ferm))?(?::(.+))?$/;

export interface MelodyParseIssue {
  /** 0-based token index. */
  index: number;
  token: string;
  message: string;
}

export type MelodyParseResult = { ok: true; melody: MelodyNote[] } | { ok: false; issues: MelodyParseIssue[] };

/**
 * Parse the bar editor's melody syntax. Tokens are separated by spaces:
 *   pitch/length[dots][~][!articulation][:lyric]
 * pitch = C4…B6 with optional # or b (e.g. Bb4, F#5) or r for a rest; length = 1 2 4 8 16;
 * "." dotted, ".." double-dotted; "~" ties to the next note; !acc !stacc !ten !ferm;
 * ":word" prints a lyric syllable under the note (use _ for a space).
 */
export function parseMelodyText(text: string): MelodyParseResult {
  const tokens = text.trim().split(/\s+/).filter(Boolean);
  const melody: MelodyNote[] = [];
  const issues: MelodyParseIssue[] = [];
  tokens.forEach((token, index) => {
    const m = TOKEN.exec(token);
    if (!m) {
      issues.push({ index, token, message: `"${token}" is not a note. Write pitch/length, e.g. D5/8, Bb4/4., r/2.` });
      return;
    }
    const [, rawPitch, duration, dots, tie, art, lyric] = m;
    const pitch = rawPitch === "r" ? null : rawPitch[0].toUpperCase() + rawPitch.slice(1);
    const note: MelodyNote = { pitch, duration: duration as Duration, dots: dots.length };
    if (tie) {
      if (!pitch) {
        issues.push({ index, token, message: `A rest cannot be tied ("${token}").` });
        return;
      }
      note.tie = true;
    }
    if (art) note.articulation = ART_CODES[art];
    if (lyric) note.lyric = lyric.replace(/_/g, " ").slice(0, 40);
    const parsed = melodyNoteSchema.safeParse(note);
    if (!parsed.success) {
      issues.push({ index, token, message: `"${token}" is out of range (pitches C2–B6).` });
      return;
    }
    melody.push(parsed.data);
  });
  if (melody.length > 64) issues.push({ index: 64, token: tokens[64], message: "A bar can hold at most 64 notes." });
  return issues.length ? { ok: false, issues } : { ok: true, melody };
}

/** Inverse of parseMelodyText. */
export function formatMelodyText(melody: readonly MelodyNote[] | undefined): string {
  return (melody ?? [])
    .map((n) => {
      let s = `${n.pitch ?? "r"}/${n.duration}${".".repeat(n.dots ?? 0)}`;
      if (n.tie) s += "~";
      if (n.articulation) s += `!${ART_NAMES[n.articulation]}`;
      if (n.lyric) s += `:${n.lyric.replace(/\s/g, "_")}`;
      return s;
    })
    .join(" ");
}

// ───────────────────────── Beaming ─────────────────────────

const EPS = 1e-6;

/**
 * Which notes of a bar share a beam, as arrays of note indexes. Lead-sheet convention: in 4/4 eighths and
 * sixteenths are beamed by half bar when the whole half bar is beamable notes, otherwise by beat; other
 * simple meters beam by beat, compound meters (6/8, 9/8, 12/8) by dotted quarter. Rests break beams.
 */
export function beamIndexGroups(melody: readonly Pick<MelodyNote, "pitch" | "duration" | "dots">[], ts: SheetDocument["timeSignature"]): number[][] {
  const compound = ts.beatUnit === 8 && ts.beats % 3 === 0 && ts.beats > 3;
  const beat = compound ? 1.5 : 4 / ts.beatUnit;
  const primary = ts.beats === 4 && ts.beatUnit === 4 ? 2 : beat;
  const notes: { i: number; start: number; end: number; beamable: boolean }[] = [];
  let t = 0;
  melody.forEach((n, i) => {
    const len = noteQuarters(n);
    notes.push({ i, start: t, end: t + len, beamable: n.pitch !== null && (n.duration === "8" || n.duration === "16") });
    t += len;
  });
  const groups: number[][] = [];
  const inside = (n: { start: number; end: number }, a: number, b: number) => n.start >= a - EPS && n.end <= b + EPS;
  const runsIn = (a: number, b: number) => {
    let run: number[] = [];
    const flush = () => {
      if (run.length >= 2) groups.push(run);
      run = [];
    };
    for (const n of notes) {
      if (n.end <= a + EPS || n.start >= b - EPS) continue;
      if (n.beamable && inside(n, a, b)) run.push(n.i);
      else flush();
    }
    flush();
  };
  for (let w = 0; w < t - EPS; w += primary) {
    const touching = notes.filter((n) => n.end > w + EPS && n.start < w + primary - EPS);
    const whole = touching.length >= 2 && touching.every((n) => n.beamable && inside(n, w, w + primary));
    if (whole) groups.push(touching.map((n) => n.i));
    else for (let b = w; b < Math.min(t, w + primary) - EPS; b += beat) runsIn(b, b + beat);
  }
  return groups;
}
