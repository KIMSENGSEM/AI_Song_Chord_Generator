/**
 * Melody events (time-based, from the engine) → per-bar note values for the sheet. Pure, no I/O.
 *
 * Steps:
 *   1. Octave: if most notes fall outside the readable treble range D4–G5, the whole melody is moved
 *      by whole octaves (the shift that puts the most notes in range); single notes still outside
 *      the schema's C2–B6 are folded in by octaves.
 *   2. Time → grid: a time maps to a position in 16th-note units, linearly inside each bar (bars come
 *      from the analysis downbeats, so the grid follows tempo drift bar by bar).
 *   3. Quantize onsets and ends to 16ths, preferring 8ths when the position is ambiguous (an
 *      off-8th 16th is used only when the time is clearly there). Overlaps are trimmed (monophonic),
 *      a note that quantizes to nothing gets one 16th, and a one-16th gap between notes is absorbed
 *      into the previous note (transcriptions usually end notes a little early).
 *   4. Bars: every bar from the first to the last bar with a note gets a melody; gaps become rests;
 *      notes crossing a barline are split and tied. Each bar is written as standard note values
 *      (whole … 16th, single dots) chosen greedily with simple alignment rules, so durations always
 *      add up exactly to the bar length.
 *   5. Spelling: sharps or flats from the key (Bb, not A#, in F major / D minor), with the leading
 *      tone of a minor key spelled sharp (C# in D minor).
 */
import type { MelodyEventResult } from "./engine";
import type { MelodyNote } from "@/lib/sheet/model";

export interface MelodyGrid {
  /** Bar start times (ms, ascending). */
  barStarts: number[];
  /** Nominal bar length (ms), used after the last bar start. */
  barLen: number;
  /** Bar length in 16th notes (4/4 → 16, 3/4 → 12, 6/8 → 12). */
  unitsPerBar: number;
}

export interface KeyLike {
  tonic: string;
  mode: "major" | "minor";
}

const READABLE_LO = 62; // D4
const READABLE_HI = 79; // G5
const SCHEMA_LO = 36; // C2
const SCHEMA_HI = 95; // B6
export const MAX_MELODY_UNITS_PER_BAR = 64;

const SHARP_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
const FLAT_NAMES = ["C", "Db", "D", "Eb", "E", "F", "Gb", "G", "Ab", "A", "Bb", "B"];
/** Neutral keys (C major / A minor): the usual spelling of each black key. */
const NEUTRAL_NAMES = ["C", "C#", "D", "Eb", "E", "F", "F#", "G", "G#", "A", "Bb", "B"];
const PC: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };

export function tonicPc(tonic: string): number | null {
  const m = /^([A-G])(#|b)?$/.exec(tonic);
  if (!m) return null;
  return (PC[m[1]] + (m[2] === "#" ? 1 : m[2] === "b" ? -1 : 0) + 12) % 12;
}

/** "flats" | "sharps" | "neutral" for a key, following its key signature. */
export function keyAccidentals(key: KeyLike | undefined): "flats" | "sharps" | "neutral" {
  if (!key) return "neutral";
  const pc = tonicPc(key.tonic);
  if (pc === null) return "neutral";
  if (key.tonic.endsWith("b")) return "flats";
  if (key.tonic.endsWith("#")) return "sharps";
  // Natural tonics: position on the circle of fifths of the relative major.
  const majorPc = key.mode === "major" ? pc : (pc + 3) % 12;
  if (majorPc === 0) return "neutral"; // C major / A minor
  if (majorPc === 5) return "flats"; // F major / D minor
  // G, D, A, E, B majors (and their relative minors) are sharp keys; Bb… majors have flat tonics,
  // except their relative minors with natural tonics (G, C, F minor) → flats.
  return [7, 2, 9, 4, 11, 6, 1].includes(majorPc) ? "sharps" : "flats";
}

/** MIDI → "Bb4" / "F#5" / "C4", spelled for the key. */
export function spellMidi(midi: number, key?: KeyLike): string {
  const m = Math.round(midi);
  const pc = ((m % 12) + 12) % 12;
  const octave = Math.floor(m / 12) - 1;
  const acc = keyAccidentals(key);
  let name = (acc === "flats" ? FLAT_NAMES : acc === "sharps" ? SHARP_NAMES : NEUTRAL_NAMES)[pc];
  // Leading tone of a minor key is raised: spell it as a sharp (C# in D minor, F# in G minor).
  const t = key ? tonicPc(key.tonic) : null;
  if (key?.mode === "minor" && t !== null && pc === (t + 11) % 12 && name.length === 2) name = SHARP_NAMES[pc];
  return `${name}${octave}`;
}

/** Octave shift (in semitones, multiple of 12) that brings most notes into D4–G5; 0 when already mostly there. */
export function chooseOctaveShift(midis: number[]): number {
  if (!midis.length) return 0;
  const inRange = (shift: number) => midis.filter((m) => m + shift >= READABLE_LO && m + shift <= READABLE_HI).length;
  const current = inRange(0);
  if (current * 2 >= midis.length) return 0;
  let best = 0;
  let bestCount = current;
  for (const shift of [12, -12, 24, -24, 36, -36]) {
    const c = inRange(shift);
    if (c > bestCount) {
      best = shift;
      bestCount = c;
    }
  }
  return best;
}

function foldIntoSchema(m: number): number {
  let x = Math.round(m);
  while (x < SCHEMA_LO) x += 12;
  while (x > SCHEMA_HI) x -= 12;
  return x;
}

/** Time (ms) → position in 16th units from the first bar start, linear within each bar. */
function makePosition(grid: MelodyGrid): (t: number) => number {
  const { barStarts, barLen, unitsPerBar } = grid;
  return (t: number) => {
    let lo = 0;
    let hi = barStarts.length - 1;
    if (t < barStarts[0]) return ((t - barStarts[0]) / barLen) * unitsPerBar;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (barStarts[mid] <= t) lo = mid;
      else hi = mid - 1;
    }
    const len = lo + 1 < barStarts.length ? barStarts[lo + 1] - barStarts[lo] : barLen;
    return lo * unitsPerBar + ((t - barStarts[lo]) / (len > 0 ? len : barLen)) * unitsPerBar;
  };
}

/** Nearest 16th, but the nearest 8th unless the position is clearly on an off-8th 16th. */
export function quantizePosition(p: number): number {
  const n16 = Math.round(p);
  const n8 = Math.round(p / 2) * 2;
  return Math.abs(p - n8) <= Math.abs(p - n16) + 0.25 ? n8 : n16;
}

/** [units, duration, dots, required alignment of the start within the bar]. */
const VALUES: [number, MelodyNote["duration"], number, number][] = [
  [16, "1", 0, 16],
  [12, "2", 1, 4],
  [8, "2", 0, 4],
  [6, "4", 1, 2],
  [4, "4", 0, 2],
  [3, "8", 1, 1],
  [2, "8", 0, 1],
  [1, "16", 0, 1],
];

/**
 * Split `len` 16ths starting at bar position `pos` into note values (greedy, aligned). Rests use
 * undotted values only (as engraved), half rests only on beat 1 or 3, and a whole-bar rest in 3/4
 * is a dotted half.
 */
export function splitIntoValues(
  pos: number,
  len: number,
  rest = false,
  barUnits = 16,
): { duration: MelodyNote["duration"]; dots: number; units: number }[] {
  const out: { duration: MelodyNote["duration"]; dots: number; units: number }[] = [];
  let p = pos;
  let left = len;
  while (left > 0) {
    const fullBar34 = rest && p === 0 && left === 12 && barUnits === 12;
    const v = VALUES.find(
      ([u, , dots, align]) =>
        u <= left && p % align === 0 && (!rest || fullBar34 || (dots === 0 && (u !== 8 || p % 8 === 0))),
    )!;
    out.push({ duration: v[1], dots: v[2], units: v[0] });
    p += v[0];
    left -= v[0];
  }
  return out;
}

interface Seg {
  s: number;
  e: number;
  midi: number;
}

/**
 * Quantized melody per bar index of `grid.barStarts` (sparse: bars before the first note and after
 * the last note's bar have no entry).
 */
export function quantizeMelody(events: MelodyEventResult[], grid: MelodyGrid, key?: KeyLike): Map<number, MelodyNote[]> {
  const out = new Map<number, MelodyNote[]>();
  const U = grid.unitsPerBar;
  if (!grid.barStarts.length || !(grid.barLen > 0) || !Number.isInteger(U) || U < 1 || U > MAX_MELODY_UNITS_PER_BAR) return out;

  const valid = events
    .filter((e) => Number.isFinite(e.startMs) && Number.isFinite(e.endMs) && Number.isFinite(e.midi) && e.endMs > e.startMs)
    .sort((a, b) => a.startMs - b.startMs);
  if (!valid.length) return out;

  const shift = chooseOctaveShift(valid.map((e) => Math.round(e.midi)));
  const pos = makePosition(grid);
  const segs: Seg[] = [];
  for (const ev of valid) {
    const s = Math.max(0, quantizePosition(pos(ev.startMs)));
    let e = quantizePosition(pos(ev.endMs));
    if (e <= s) e = s + 1;
    const midi = foldIntoSchema(ev.midi + shift);
    const prev = segs[segs.length - 1];
    if (prev) {
      if (s <= prev.s) continue; // same slot as the previous note: keep the earlier one
      if (s < prev.e) prev.e = s; // overlap: monophonic, the new note wins
      else if (s - prev.e === 1) prev.e = s; // one-16th gap → legato
    }
    segs.push({ s, e, midi });
  }
  if (!segs.length) return out;

  const firstBar = Math.floor(segs[0].s / U);
  const lastBar = Math.min(Math.floor((segs[segs.length - 1].e - 1) / U), grid.barStarts.length - 1);
  let k = 0; // first segment that may overlap the current bar
  for (let bar = firstBar; bar <= lastBar; bar++) {
    const b0 = bar * U;
    const b1 = b0 + U;
    const notes: MelodyNote[] = [];
    const rest = (from: number, to: number) => {
      for (const v of splitIntoValues(from - b0, to - from, true, U)) notes.push({ pitch: null, duration: v.duration, dots: v.dots });
    };
    let cursor = b0;
    while (k < segs.length && segs[k].e <= b0) k++;
    for (let i = k; i < segs.length && segs[i].s < b1; i++) {
      const seg = segs[i];
      const from = Math.max(seg.s, b0);
      const to = Math.min(seg.e, b1);
      if (to <= from) continue;
      if (from > cursor) rest(cursor, from);
      const pieces = splitIntoValues(from - b0, to - from);
      const pitch = spellMidi(seg.midi, key);
      pieces.forEach((v, j) => {
        const note: MelodyNote = { pitch, duration: v.duration, dots: v.dots };
        if (j < pieces.length - 1 || (seg.e > b1 && bar < lastBar)) note.tie = true;
        notes.push(note);
      });
      cursor = to;
    }
    if (cursor < b1) rest(cursor, b1);
    out.set(bar, notes);
  }
  return out;
}

/** Sum of a bar's note values in 16ths (for tests and sanity checks). */
export function melodyUnits(notes: MelodyNote[]): number {
  const base: Record<MelodyNote["duration"], number> = { "1": 16, "2": 8, "4": 4, "8": 2, "16": 1 };
  return notes.reduce((sum, n) => {
    const b = base[n.duration];
    return sum + (n.dots === 2 ? b * 1.75 : n.dots === 1 ? b * 1.5 : b);
  }, 0);
}
