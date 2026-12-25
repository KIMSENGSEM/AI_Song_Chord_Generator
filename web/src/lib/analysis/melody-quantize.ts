/**
 * Melody events (time-based, from the engine) → per-bar note values for the sheet. Pure, no I/O.
 *
 * Readable by default — a band lead sheet, not a piano-roll: sparse, simple rhythms, notes on the
 * staff, and no melody where the transcription is unreliable.
 *   1. Clean: drop weak notes (confidence < 0.3) and blips shorter than half a grid step.
 *   2. Register: shift the whole melody by octaves so its median sits on the treble staff (a male
 *      voice is written an octave up), then `placeOctaves` folds octave errors of the tracker and
 *      instrumental lines an octave away (dynamic programme over per-note octave offsets).
 *   3. Merge same-pitch fragments of one held note.
 *   4. Grid: time → position in 16th units, linear inside each bar (bars come from the analysis
 *      downbeats, so the grid follows tempo drift). Readable mode quantizes to 8ths; a short gap
 *      (≤ an 8th) before the next note is absorbed into the previous note, and a note ending on an
 *      off-beat before a rest is held to the beat. Detailed mode (`resolution: 16`) uses 16ths,
 *      preferring 8ths when ambiguous, and absorbs only one-16th gaps. Overlaps are trimmed
 *      (monophonic); when two notes land on one slot the stronger (duration × confidence) wins.
 *   5. Bars: every bar from the first to the last note gets a melody; gaps become rests; notes
 *      crossing a barline are split and tied. Values are standard (whole … 16th, single dots), chosen
 *      greedily with alignment rules, so durations always add up exactly to the bar length.
 *   6. Gates: bars that are too dense with low confidence, very low confidence, wildly leaping, or a
 *      lone short note get no melody (the renderer shows a bar rest). The whole melody is dropped
 *      (with a reason in `MelodyQuality`) when its confidence is low, the pitch track jumps octaves
 *      constantly, or most bars were gated — a clean chord sheet beats a wrong-looking melody.
 *   7. Spelling: sharps or flats from the key (Bb, not A#, in F major / D minor), with the leading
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
  /** Beat length in 16th notes (quarter → 4, compound 6/8 → 6). Default 4. */
  beatUnits?: number;
}

export interface KeyLike {
  tonic: string;
  mode: "major" | "minor";
}

/** A melody whose median lies in D4–F5 needs no global octave shift; otherwise it is moved toward B4. */
const CENTRE_LO = 62;
const CENTRE_HI = 77;
const STAFF_CENTRE = 71;
/** Written range without a register penalty in `placeOctaves` (C4–A5: at most one ledger line). */
const WRITE_LO = 60;
const WRITE_HI = 81;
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

/**
 * Whole-melody octave shift (semitones, multiple of 12) that centres the melody on the treble staff:
 * 0 when the median is already within D4–F5, otherwise the smallest shift that brings it there.
 * A male voice (sounding around G3–A4) is thereby written an octave up, as on printed lead sheets.
 */
export function chooseOctaveShift(midis: number[]): number {
  if (!midis.length) return 0;
  const med = median(midis);
  if (med >= CENTRE_LO && med <= CENTRE_HI) return 0;
  let best = 0;
  for (const shift of [12, -12, 24, -24, 36, -36, 48, -48]) {
    if (med + shift >= CENTRE_LO && med + shift <= CENTRE_HI) return shift;
    if (Math.abs(med + shift - STAFF_CENTRE) < Math.abs(med + best - STAFF_CENTRE)) best = shift;
  }
  return best;
}

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

/**
 * Per-note octave placement (after the global shift): automatic pitch tracking makes octave errors
 * (it jumps to a harmonic or to a bass line an octave away), and an instrumental riff may sit an
 * octave below the vocal. A small dynamic programme picks, for every note, an octave offset in
 * −2…+2 minimising: leaps wider than a major 6th (octave errors), notes outside C4–A5 (ledger
 * lines), and moving a note away from its measured octave at all. Leaps across long silences
 * count less. Returns the new MIDI numbers.
 */
export function placeOctaves(notes: { startMs: number; endMs: number; midi: number }[]): number[] {
  const n = notes.length;
  if (!n) return [];
  const K = [-24, -12, 0, 12, 24];
  const reg = (m: number) => (m < WRITE_LO ? WRITE_LO - m : m > WRITE_HI ? m - WRITE_HI : 0) * 1.2;
  const own = (k: number) => (Math.abs(k) / 12) * 0.8;
  const leap = (a: number, b: number, gapMs: number) => {
    const d = Math.abs(a - b);
    return d <= 9 ? 0 : (d - 9) * 1.5 * (gapMs > 1500 ? 0.25 : 1);
  };
  const cost: number[][] = [];
  const back: number[][] = [];
  cost.push(K.map((k) => reg(notes[0].midi + k) + own(k)));
  back.push(K.map(() => 0));
  for (let i = 1; i < n; i++) {
    const gap = notes[i].startMs - notes[i - 1].endMs;
    const row: number[] = [];
    const brow: number[] = [];
    for (let j = 0; j < K.length; j++) {
      const m = notes[i].midi + K[j];
      let best = Infinity;
      let arg = 0;
      for (let p = 0; p < K.length; p++) {
        const c = cost[i - 1][p] + leap(notes[i - 1].midi + K[p], m, gap);
        if (c < best) {
          best = c;
          arg = p;
        }
      }
      row.push(best + reg(m) + own(K[j]));
      brow.push(arg);
    }
    cost.push(row);
    back.push(brow);
  }
  let j = cost[n - 1].indexOf(Math.min(...cost[n - 1]));
  const out = new Array<number>(n);
  for (let i = n - 1; i >= 0; i--) {
    out[i] = notes[i].midi + K[j];
    j = back[i][j];
  }
  return out;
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
 * undotted values only (as engraved), quarter rests only on a beat, half rests only on beat 1 or 3,
 * and a whole-bar rest in 3/4 is a dotted half.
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
        u <= left &&
        p % align === 0 &&
        (!rest || fullBar34 || (dots === 0 && (u !== 8 || p % 8 === 0) && (u !== 4 || p % 4 === 0))),
    )!;
    out.push({ duration: v[1], dots: v[2], units: v[0] });
    p += v[0];
    left -= v[0];
  }
  return out;
}

export interface QuantizeOptions {
  /**
   * Smallest note value of the grid. 8 (default) = readable lead sheet: onsets on 8th notes, rests
   * of at least a quarter inside phrases, no 16ths. 16 = detailed transcription.
   */
  resolution?: 8 | 16;
  /**
   * Quality gates (default true): leave out bars that look unreliable (too dense, low confidence,
   * wild leaps) and return no bars at all when the whole melody fails. With false the verdict is
   * still computed but every bar is returned.
   */
  gate?: boolean;
}

/** How trustworthy an automatic melody looks; `ok: false` means "leave it off the sheet". */
export interface MelodyQuality {
  ok: boolean;
  /** Why the melody was omitted (when `ok` is false). */
  reason?: string;
  /** 0…1, higher is better (for logs / comparisons; the decision uses the rules in `assess`). */
  score: number;
  events: number;
  /** Events left after dropping blips and weak notes. */
  kept: number;
  medianConfidence: number | null;
  /** Share of consecutive raw notes (< 1 s apart) that leap ≥ 10 semitones — octave errors. */
  octaveJumpShare: number;
  /** Share of raw notes shorter than half an 8th note. */
  shortShare: number;
  /** Raw notes per beat over the melody's time span. */
  notesPerBeat: number;
  /** Whole-melody octave shift applied (semitones). */
  octaveShift: number;
  /** Notes moved by octave placement (octave errors folded back). */
  refolded: number;
  barsWithMelody: number;
  /** Bars whose melody was left out as unreliable. */
  gatedBars: number;
}

export interface MelodyTranscription {
  /** Notes per bar index of `grid.barStarts` (sparse). */
  bars: Map<number, MelodyNote[]>;
  quality: MelodyQuality;
}

interface Seg {
  s: number;
  e: number;
  midi: number;
  conf: number;
  weight: number;
}

/** Confidence assumed for events without one (older engines). */
const DEFAULT_CONF = 0.7;
/** Events below this confidence are dropped. */
const MIN_CONF = 0.3;
/** A short event (a blip) survives only at this confidence or above. */
const BLIP_KEEP_CONF = 0.85;
/** Readable mode: rests inside a phrase shorter than this many 16ths are absorbed into the previous note. */
const ABSORB_UNITS_8 = 2;
/** Whole-melody gate. */
const MIN_MEDIAN_CONF = 0.4;
const MAX_OCTAVE_JUMP_SHARE = 0.35;
const MAX_GATED_SHARE = 0.5;

const empty = (events: number, reason: string): MelodyTranscription => ({
  bars: new Map(),
  quality: {
    ok: false, reason, score: 0, events, kept: 0, medianConfidence: null, octaveJumpShare: 0, shortShare: 0, notesPerBeat: 0,
    octaveShift: 0, refolded: 0, barsWithMelody: 0, gatedBars: 0,
  },
});

/**
 * Engine melody events → notes per bar, plus a quality verdict. Readable by default (see the module
 * comment); pass `{ resolution: 16 }` for a detailed 16th-note transcription.
 */
export function transcribeMelody(
  events: MelodyEventResult[],
  grid: MelodyGrid,
  key?: KeyLike,
  opts: QuantizeOptions = {},
): MelodyTranscription {
  const U = grid.unitsPerBar;
  const valid = events
    .filter((e) => Number.isFinite(e.startMs) && Number.isFinite(e.endMs) && Number.isFinite(e.midi) && e.endMs > e.startMs)
    .sort((a, b) => a.startMs - b.startMs);
  if (!grid.barStarts.length || !(grid.barLen > 0) || !Number.isInteger(U) || U < 1 || U > MAX_MELODY_UNITS_PER_BAR) {
    return empty(valid.length, "no usable bar grid");
  }
  if (!valid.length) return empty(0, "no notes");

  const detailed = opts.resolution === 16;
  const gate = opts.gate ?? true;
  const r = detailed ? 1 : 2; // grid step in 16ths
  const unitMs = grid.barLen / U;
  const conf = (e: MelodyEventResult) => (e.confidence === undefined ? DEFAULT_CONF : e.confidence);

  // Raw statistics (before any cleaning) for the quality verdict.
  const confs = valid.filter((e) => e.confidence !== undefined).map((e) => e.confidence!);
  const medianConfidence = confs.length ? median(confs) : null;
  let pairs = 0;
  let jumps = 0;
  for (let i = 1; i < valid.length; i++) {
    if (valid[i].startMs - valid[i - 1].endMs > 1000) continue;
    pairs++;
    if (Math.abs(valid[i].midi - valid[i - 1].midi) >= 10) jumps++;
  }
  const octaveJumpShare = pairs ? jumps / pairs : 0;
  const shortShare = valid.filter((e) => e.endMs - e.startMs < unitMs).length / valid.length;
  const spanBeats = (valid[valid.length - 1].endMs - valid[0].startMs) / (unitMs * 4);
  const notesPerBeat = spanBeats > 0 ? valid.length / spanBeats : 0;

  // 1. Drop weak notes and blips (shorter than half a grid step).
  const blipMs = r * unitMs * 0.5;
  const kept = valid.filter((e) => conf(e) >= MIN_CONF && (e.endMs - e.startMs >= blipMs || conf(e) >= BLIP_KEEP_CONF));
  if (!kept.length) return empty(valid.length, "only weak or very short notes");

  // 2. Register: centre on the staff, then fold octave errors.
  const octaveShift = chooseOctaveShift(kept.map((e) => Math.round(e.midi)));
  const shifted = kept.map((e) => ({ startMs: e.startMs, endMs: e.endMs, midi: Math.round(e.midi) + octaveShift }));
  const placed = placeOctaves(shifted);
  const refolded = placed.filter((m, i) => m !== shifted[i].midi).length;

  // 3. Merge same-pitch fragments separated by less than a grid step (a held note the tracker split).
  const merged: { startMs: number; endMs: number; midi: number; conf: number }[] = [];
  kept.forEach((e, i) => {
    const midi = foldIntoSchema(placed[i]);
    const prev = merged[merged.length - 1];
    if (prev && prev.midi === midi && e.startMs - prev.endMs < r * unitMs) {
      const a = prev.endMs - prev.startMs;
      const b = e.endMs - e.startMs;
      prev.conf = (prev.conf * a + conf(e) * b) / Math.max(1, a + b);
      prev.endMs = Math.max(prev.endMs, e.endMs);
      return;
    }
    merged.push({ startMs: e.startMs, endMs: e.endMs, midi, conf: conf(e) });
  });

  // 4. Onto the grid.
  const pos = makePosition(grid);
  const q = (p: number) => (detailed ? quantizePosition(p) : Math.round(p / 2) * 2);
  const segs: Seg[] = [];
  for (const ev of merged) {
    const s = Math.max(0, q(pos(ev.startMs)));
    let e = q(pos(ev.endMs));
    if (e < s + r) e = s + r;
    const seg: Seg = { s, e, midi: ev.midi, conf: ev.conf, weight: (ev.endMs - ev.startMs) * ev.conf };
    const prev = segs[segs.length - 1];
    if (prev && s <= prev.s) {
      // Same slot: the stronger note wins.
      if (seg.weight > prev.weight) segs[segs.length - 1] = { ...seg, s: prev.s };
      continue;
    }
    if (prev && s < prev.e) prev.e = s; // overlap: monophonic, the new note wins
    segs.push(seg);
  }
  // Legato: a short gap before the next note is absorbed into the previous note (transcriptions end
  // notes early; band sheets do not write 8th rests between sung notes).
  const absorb = detailed ? 1 : ABSORB_UNITS_8;
  const beatUnits = grid.beatUnits && grid.beatUnits > 0 ? grid.beatUnits : 4;
  for (let i = 0; i < segs.length; i++) {
    const next = segs[i + 1]?.s ?? Infinity;
    const gap = next - segs[i].e;
    if (gap > 0 && gap <= absorb) segs[i].e = next;
    // Readable: a note ending on an off-beat 8th before a rest is held to the beat (no 8th rest).
    else if (!detailed && gap >= 2 && (segs[i].e + 2) % beatUnits === 0) segs[i].e += 2;
  }

  // 5. Bars.
  const bars = new Map<number, MelodyNote[]>();
  const onsets = new Map<number, Seg[]>();
  for (const seg of segs) {
    const b = Math.floor(seg.s / U);
    if (!onsets.has(b)) onsets.set(b, []);
    onsets.get(b)!.push(seg);
  }
  const firstBar = Math.floor(segs[0].s / U);
  const lastBar = Math.min(Math.floor((segs[segs.length - 1].e - 1) / U), grid.barStarts.length - 1);
  let k = 0;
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
    bars.set(bar, notes);
  }

  // 6. Per-bar gate: a bar that is a mess reads worse than a bar rest.
  let gatedBars = 0;
  if (gate) {
    const maxOnsets = Math.max(2, Math.floor((U / 2) * 0.75)); // 4/4 → 6 onsets
    const gated = new Set<number>();
    for (const [bar, list] of onsets) {
      if (!bars.has(bar)) continue;
      const meanConf = list.reduce((a, x) => a + x.conf, 0) / list.length;
      let leaps = 0;
      for (let i = 1; i < list.length; i++) if (Math.abs(list[i].midi - list[i - 1].midi) >= 10) leaps++;
      const isolated =
        list.length === 1 && list[0].e - list[0].s <= 2 && list[0].conf < BLIP_KEEP_CONF && !onsets.has(bar - 1) && !onsets.has(bar + 1);
      if ((list.length > maxOnsets && meanConf < 0.8) || meanConf < 0.45 || leaps >= 2 || isolated) gated.add(bar);
    }
    for (const bar of gated) {
      bars.delete(bar);
      const prev = bars.get(bar - 1);
      const last = prev?.[prev.length - 1];
      if (last?.tie) delete last.tie;
    }
    gatedBars = gated.size;
    // Bars before the first / after the last remaining note carry no melody.
    const hasNote = (b: number) => (bars.get(b) ?? []).some((n) => n.pitch !== null);
    const keys = [...bars.keys()].sort((a, b) => a - b);
    for (const b of keys) {
      if (hasNote(b)) break;
      bars.delete(b);
    }
    for (const b of keys.reverse()) {
      if (hasNote(b)) break;
      bars.delete(b);
    }
  }

  const barsWithMelody = [...bars.values()].filter((ns) => ns.some((n) => n.pitch !== null)).length;
  const quality: MelodyQuality = {
    ok: true, score: 0, events: valid.length, kept: kept.length, medianConfidence, octaveJumpShare, shortShare, notesPerBeat,
    octaveShift, refolded, barsWithMelody, gatedBars,
  };
  const gatedShare = gatedBars / Math.max(1, gatedBars + barsWithMelody);
  quality.score = Math.max(0, Math.min(1, (medianConfidence ?? DEFAULT_CONF) * (1 - octaveJumpShare) * (1 - gatedShare)));
  const fail = (reason: string): MelodyTranscription => ({ bars: gate ? new Map() : bars, quality: { ...quality, ok: false, reason } });
  if (medianConfidence !== null && medianConfidence < MIN_MEDIAN_CONF) return fail("low pitch confidence");
  if (!barsWithMelody) return fail("no reliable bars");
  if (pairs >= 8 && octaveJumpShare > MAX_OCTAVE_JUMP_SHARE) return fail("unstable pitch track (many octave jumps)");
  if (gatedBars >= 4 && gatedShare > MAX_GATED_SHARE) return fail("most bars unreliable");
  return { bars, quality };
}

/**
 * Quantized melody per bar index of `grid.barStarts` (sparse: bars before the first note and after
 * the last note's bar have no entry). Empty when the melody fails the quality gate.
 */
export function quantizeMelody(
  events: MelodyEventResult[],
  grid: MelodyGrid,
  key?: KeyLike,
  opts?: QuantizeOptions,
): Map<number, MelodyNote[]> {
  return transcribeMelody(events, grid, key, opts).bars;
}

/** Sum of a bar's note values in 16ths (for tests and sanity checks). */
export function melodyUnits(notes: MelodyNote[]): number {
  const base: Record<MelodyNote["duration"], number> = { "1": 16, "2": 8, "4": 4, "8": 2, "16": 1 };
  return notes.reduce((sum, n) => {
    const b = base[n.duration];
    return sum + (n.dots === 2 ? b * 1.75 : n.dots === 1 ? b * 1.5 : b);
  }, 0);
}
