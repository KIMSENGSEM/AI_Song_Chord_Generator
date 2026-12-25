/**
 * AnalysisResult (time-based) → SheetDocument (bar/beat-based). Pure, no I/O.
 *
 * Bar grid, in order of preference:
 *   1. engine downbeats (bar length for extrapolation = median downbeat spacing)
 *   2. one downbeat + beat spacing × beats per bar
 *   3. bpm + time signature, anchored on the first beat (or 0)
 *   4. no timing at all → one bar per chord
 * The grid is extended backwards/forwards so every chord falls in a bar.
 *
 * Placement: each chord goes to the bar containing its start, at the beat position rounded to the
 * nearest half beat (a chord a hair before a bar line lands on beat 1 of the next bar). A chord that
 * keeps sounding over following bar lines is repeated on beat 1 of those bars, as in a chord chart.
 * When two chords land on the same slot the longer one wins. Leading/trailing bars without chords are
 * trimmed; empty bars in between (no-chord regions) are kept so the form stays intact.
 *
 * Melody (optional): engine melody events are quantized onto the same bar grid in readable mode
 * (8th-note grid, octave errors folded, unreliable bars left out — see ./melody-quantize.ts) and
 * stored per bar; bars before the first note carry no melody. If the melody fails the quality gate
 * the sheet has none (chords only) and `opts.onMelody` receives the reason. Bars that have melody
 * notes but no chords (an intro lead line) are kept rather than trimmed.
 *
 * Sections: bars are assigned to the analysis section containing the bar's start (± a quarter beat);
 * repeated kinds are numbered ("Verse 1", "Verse 2").
 */
import type { AnalysisResult, DetectedChordResult, MelodyEventResult, SongSection } from "./engine";
import { MAX_MELODY_UNITS_PER_BAR, transcribeMelody, type MelodyQuality } from "./melody-quantize";
import { sheetDocumentSchema, type Bar, type ChordPlacement, type MelodyNote, type Section, type SheetDocument } from "@/lib/sheet/model";

export interface SheetMeta {
  title: string;
  artist?: string;
}

export interface SheetOptions {
  /** Called with the melody quality verdict whenever the analysis carried melody events. */
  onMelody?: (quality: MelodyQuality) => void;
}

const SECTION_TITLES: Record<SongSection, string> = {
  INTRO: "Intro",
  VERSE: "Verse",
  PRE_CHORUS: "Pre-Chorus",
  CHORUS: "Chorus",
  BRIDGE: "Bridge",
  SOLO: "Solo",
  OUTRO: "Outro",
  OTHER: "Section",
};

const MAX_CHORDS_PER_BAR = 16;
const MAX_BARS_PER_SECTION = 512;
const MAX_SECTIONS = 64;

export function parseTimeSignature(ts: string | undefined): { beats: number; beatUnit: 2 | 4 | 8 } {
  const m = /^(\d{1,2})\/(2|4|8)$/.exec(ts ?? "");
  if (!m) return { beats: 4, beatUnit: 4 };
  const beats = Number(m[1]);
  if (beats < 1 || beats > 16) return { beats: 4, beatUnit: 4 };
  return { beats, beatUnit: Number(m[2]) as 2 | 4 | 8 };
}

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

function diffs(xs: number[]): number[] {
  const out: number[] = [];
  for (let i = 1; i < xs.length; i++) if (xs[i] > xs[i - 1]) out.push(xs[i] - xs[i - 1]);
  return out;
}

/** Bar start times (ms, ascending) plus the nominal bar length, or null when there is no timing info. */
function buildBarGrid(
  result: AnalysisResult,
  beatsPerBar: number,
  firstMs: number,
  endMs: number,
): { starts: number[]; barLen: number } | null {
  const downbeats = [...(result.downbeatsMs ?? [])].sort((a, b) => a - b);
  const beats = [...(result.beatsMs ?? [])].sort((a, b) => a - b);
  const beatGaps = diffs(beats);
  const beatLen = beatGaps.length ? median(beatGaps) : result.bpm ? 60000 / result.bpm : undefined;

  let starts: number[];
  let barLen: number;
  const dbGaps = diffs(downbeats);
  if (dbGaps.length) {
    starts = downbeats;
    barLen = median(dbGaps);
  } else if (downbeats.length === 1 && beatLen) {
    starts = [downbeats[0]];
    barLen = beatLen * beatsPerBar;
  } else if (beatLen) {
    starts = [beats[0] ?? 0];
    barLen = beatLen * beatsPerBar;
  } else {
    return null;
  }
  if (!(barLen > 0)) return null;
  starts = [...starts];
  const tol = barLen / beatsPerBar / 4; // a quarter beat
  while (starts[0] > firstMs + tol) starts.unshift(starts[0] - barLen);
  while (starts[starts.length - 1] + barLen < endMs - tol) starts.push(starts[starts.length - 1] + barLen);
  return { starts, barLen };
}

interface Slot extends ChordPlacement {
  durationMs: number;
}

function placement(c: DetectedChordResult, beat: number, durationMs: number): Slot {
  const slot: Slot = { symbol: c.symbol.slice(0, 16), beat, durationMs, sourceMs: Math.max(0, Math.round(c.startMs)) };
  if (c.confidence !== undefined) slot.confidence = Math.min(1, Math.max(0, c.confidence));
  return slot;
}

export function analysisToSheet(result: AnalysisResult, meta: SheetMeta, opts: SheetOptions = {}): SheetDocument {
  const timeSignature = parseTimeSignature(result.timeSignature);
  const beatsPerBar = timeSignature.beats;
  const doc: SheetDocument = {
    schemaVersion: 1,
    title: meta.title.trim().slice(0, 200) || "Untitled",
    artist: meta.artist?.trim().slice(0, 200) || undefined,
    key: result.key && /^[A-G](#|b)?$/.test(result.key.tonic) ? { tonic: result.key.tonic, mode: result.key.mode } : undefined,
    transpose: 0,
    bpm: result.bpm && result.bpm > 0 && result.bpm <= 400 ? Math.round(result.bpm * 10) / 10 : undefined,
    timeSignature,
    layout: { orientation: "PORTRAIT", barsPerSystem: 4, accidentals: "auto", fontScale: 1, style: "leadsheet", paper: "white", header: "centered", emptyBars: "auto", tempoMark: false, showMelody: true },
    sections: [],
  };

  const chords = result.chords.filter((c) => c.endMs > c.startMs).sort((a, b) => a.startMs - b.startMs);
  if (chords.length === 0) return sheetDocumentSchema.parse(doc);

  const melody = validMelody(result.melody);
  const firstMs = Math.min(chords[0].startMs, melody[0]?.startMs ?? Infinity);
  const endMs = Math.max(result.durationMs ?? 0, chords[chords.length - 1].endMs, melody[melody.length - 1]?.endMs ?? 0);
  const grid = buildBarGrid(result, beatsPerBar, firstMs, endMs);

  // barSlots[i] = chords in bar i keyed by beat; barStart[i] = bar start (ms) for section assignment.
  let barSlots: Map<number, Slot>[];
  let barStart: number[];
  let barMelody = new Map<number, MelodyNote[]>();

  if (!grid) {
    barSlots = chords.map((c) => new Map([[1, placement(c, 1, c.endMs - c.startMs)]]));
    barStart = chords.map((c) => c.startMs);
  } else {
    const { starts, barLen } = grid;
    const beatLen = barLen / beatsPerBar;
    barSlots = starts.map(() => new Map());
    barStart = starts;
    const barEnd = (i: number) => (i + 1 < starts.length ? starts[i + 1] : starts[i] + barLen);
    const put = (bar: number, slot: Slot) => {
      if (bar < 0 || bar >= barSlots.length) return;
      const existing = barSlots[bar].get(slot.beat);
      if (!existing || slot.durationMs > existing.durationMs) barSlots[bar].set(slot.beat, slot);
    };

    const unitsPerBar = (beatsPerBar * 16) / timeSignature.beatUnit;
    if (melody.length && Number.isInteger(unitsPerBar) && unitsPerBar <= MAX_MELODY_UNITS_PER_BAR) {
      const compound = timeSignature.beatUnit === 8 && beatsPerBar % 3 === 0; // 6/8, 9/8, 12/8: dotted-quarter beats
      const beatUnits = compound ? 6 : 16 / timeSignature.beatUnit;
      const t = transcribeMelody(melody, { barStarts: starts, barLen, unitsPerBar, beatUnits }, doc.key);
      barMelody = t.bars;
      opts.onMelody?.(t.quality);
    }

    for (const c of chords) {
      // Bar containing the start (binary search would be overkill for a few hundred bars).
      let bar = 0;
      for (let i = 0; i < starts.length; i++) if (starts[i] <= c.startMs) bar = i;
      const len = barEnd(bar) - starts[bar];
      const pos = ((c.startMs - starts[bar]) / len) * beatsPerBar; // 0-based beats, may be < 0 before bar 0
      let beat = Math.round(Math.max(0, pos) * 2) / 2 + 1;
      if (beat >= beatsPerBar + 1) {
        bar += 1;
        beat = 1;
      }
      if (bar >= starts.length) continue;
      const duration = c.endMs - c.startMs;
      put(bar, placement(c, Math.min(beat, 16), duration));
      // Repeat on beat 1 of every later bar the chord still sounds over (by at least half a beat).
      for (let b = bar + 1; b < starts.length && starts[b] <= c.endMs - beatLen / 2; b++) {
        put(b, placement(c, 1, c.endMs - starts[b]));
      }
    }
  }

  const bars: { bar: Bar; startMs: number }[] = barSlots.map((slots, i) => {
    const ordered = [...slots.values()].sort((a, b) => a.beat - b.beat);
    const chordsInBar: ChordPlacement[] = [];
    for (const slot of ordered) {
      const p: ChordPlacement = { symbol: slot.symbol, beat: slot.beat, sourceMs: slot.sourceMs };
      if (slot.confidence !== undefined) p.confidence = slot.confidence;
      if (chordsInBar.length && chordsInBar[chordsInBar.length - 1].symbol === p.symbol) continue;
      if (chordsInBar.length < MAX_CHORDS_PER_BAR) chordsInBar.push(p);
    }
    const bar: Bar = { id: `bar-${i + 1}`, chords: chordsInBar };
    const notes = barMelody.get(i);
    if (notes) bar.melody = notes;
    return { bar, startMs: barStart[i] };
  });

  // Trim leading/trailing bars with neither chords nor melody notes.
  const isEmpty = (b: Bar) => b.chords.length === 0 && !(b.melody ?? []).some((n) => n.pitch !== null);
  let lo = 0;
  let hi = bars.length - 1;
  while (lo <= hi && isEmpty(bars[lo].bar)) lo++;
  while (hi >= lo && isEmpty(bars[hi].bar)) hi--;
  const kept = bars.slice(lo, hi + 1);

  doc.sections = groupIntoSections(kept, result, grid ? grid.barLen / beatsPerBar / 4 : 0);
  return sheetDocumentSchema.parse(doc);
}

/** Melody events usable for the sheet (old analyses have none; DB JSON is not trusted blindly). */
function validMelody(events: MelodyEventResult[] | undefined): MelodyEventResult[] {
  if (!Array.isArray(events)) return [];
  return events
    .filter(
      (e) =>
        e && Number.isFinite(e.startMs) && Number.isFinite(e.endMs) && Number.isFinite(e.midi) && e.endMs > e.startMs && e.startMs >= 0,
    )
    .sort((a, b) => a.startMs - b.startMs);
}

function groupIntoSections(bars: { bar: Bar; startMs: number }[], result: AnalysisResult, tol: number): Section[] {
  const ranges = [...result.sections].filter((s) => s.endMs > s.startMs).sort((a, b) => a.startMs - b.startMs);
  const groups: { kind: SongSection; bars: Bar[] }[] = [];
  let current: { kind: SongSection; bars: Bar[]; rangeIdx: number } | null = null;

  for (const { bar, startMs } of bars) {
    let idx = ranges.findIndex((r) => startMs + tol >= r.startMs && startMs + tol < r.endMs);
    if (idx === -1) idx = ranges.length ? (startMs < ranges[0].startMs ? 0 : current?.rangeIdx ?? ranges.length - 1) : -1;
    if (!current || current.rangeIdx !== idx || current.bars.length >= MAX_BARS_PER_SECTION) {
      current = { kind: idx >= 0 ? ranges[idx].section : "OTHER", bars: [], rangeIdx: idx };
      groups.push(current);
    }
    current.bars.push(bar);
  }

  const capped = groups.slice(0, MAX_SECTIONS);
  if (groups.length > MAX_SECTIONS) capped[MAX_SECTIONS - 1].bars.push(...groups.slice(MAX_SECTIONS).flatMap((g) => g.bars).slice(0, MAX_BARS_PER_SECTION - capped[MAX_SECTIONS - 1].bars.length));

  const totals = new Map<SongSection, number>();
  for (const g of capped) totals.set(g.kind, (totals.get(g.kind) ?? 0) + 1);
  const seen = new Map<SongSection, number>();
  return capped.map((g, i) => {
    const n = (seen.get(g.kind) ?? 0) + 1;
    seen.set(g.kind, n);
    const base = ranges.length ? SECTION_TITLES[g.kind] : "Song";
    return {
      id: `sec-${i + 1}`,
      kind: g.kind,
      label: (totals.get(g.kind)! > 1 ? `${base} ${n}` : base).slice(0, 60),
      repeat: 1,
      bars: g.bars,
    };
  });
}
