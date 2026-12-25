/**
 * Pure page layout: SheetDocument → pages → systems → bars, in PDF points (1/72 in).
 * Both renderers (notation and chord chart) draw from this, so preview, PDF and PNG paginate identically.
 * Deterministic: same input → same output; no DOM, no fonts.
 *
 * Notation has two looks (doc.layout.style):
 *  - "modern": every section starts a new system with its label, equal-width bars (unless melody needs room);
 *  - "leadsheet": bars flow continuously like a printed lead sheet; bars with more notes get more width,
 *    systems break earlier when the notes would not fit; measure numbers start every system but the first.
 * Vertical positions inside each notation system (volta row, marks row, chord baseline, staff, lyrics) are
 * computed here from the melody's reach above/below the staff, so chords and lyrics never collide with notes.
 */
import { keyFifths } from "./chords";
import { barHasMelody, docHasMelody, melodyExtent } from "./melody";
import type { Bar, SheetDocument } from "./model";

export type RenderKind = "CHORD_ONLY" | "NOTATION";
export type Orientation = "PORTRAIT" | "LANDSCAPE";
export type SheetStyle = "modern" | "leadsheet";
export type Paper = "white" | "cream";
export type HeaderStyle = "centered" | "line";
export type EmptyBarStyle = "rest" | "blank";

/** A4 in points. */
export const A4 = { width: 595.28, height: 841.89 } as const;

export function pageSize(orientation: Orientation) {
  return orientation === "LANDSCAPE" ? { width: A4.height, height: A4.width } : { width: A4.width, height: A4.height };
}

export type BarlineKind = "single" | "double" | "end" | "repeat-end";

/** Part of a volta (1st/2nd ending) bracket that lies over one bar. */
export interface LayoutVolta {
  /** Printed number, e.g. "1." or "1.2.". */
  label: string;
  /** The bracket starts at this bar (left hook + label). */
  start: boolean;
  /** The bracket ends at this bar. */
  end: boolean;
  /** Draw the closing hook (endings that end with a repeat are closed, the last ending stays open). */
  closed: boolean;
}

export interface LayoutBar {
  /** 1-based measure number across the whole sheet. */
  measure: number;
  sectionIndex: number;
  barIndex: number;
  bar: Bar;
  x: number;
  width: number;
  isFirstInSystem: boolean;
  /** Section label to print at this bar (first bar of a section). */
  sectionLabel?: string;
  repeatBegin: boolean;
  /** Barline at the end of this bar. */
  endBarline: BarlineKind;
  /** Total plays for a repeat that ends at this bar (printed as "×N" when N > 2). */
  repeatTimes?: number;
  volta?: LayoutVolta;
  /** Draw melody notes for this bar (else slashes / a whole rest / an empty bar). */
  showMelody: boolean;
  /** Two-bar repeat (𝄎): "first" = the bar carrying `simile2`, "second" = the bar after it (both draw no notes). */
  simile2?: "first" | "second";
}

export interface LayoutSystem {
  index: number;
  /** Top of the system box (includes room for chord symbols and the section label). */
  y: number;
  height: number;
  x: number;
  width: number;
  /** Width reserved at the start of the first bar for clef / key / time signature (notation only). */
  prefixWidth: number;
  showClef: boolean;
  showKey: boolean;
  showTime: boolean;
  hasLyrics: boolean;
  /** True when the system begins a section (gets a section header in chord charts). */
  startsSection: boolean;
  /** Print the first bar's measure number at the start of the system. */
  showMeasureNumber: boolean;
  /** Notation only, absolute points: top staff line, chord baseline, marks baseline, volta line, lyric baseline. */
  staffY: number;
  chordY: number;
  markY?: number;
  voltaY?: number;
  lyricY: number;
  /** Chord charts: a row above the chords for voltas and road-map marks. */
  hasMarkRow?: boolean;
  /** Baseline of instrument cue texts below the staff (notation) or below the chord row (charts); set when a bar has a cue. */
  cueY?: number;
  hasCues: boolean;
  bars: LayoutBar[];
}

export interface LayoutPage {
  number: number;
  hasHeader: boolean;
  systems: LayoutSystem[];
}

export interface SheetLayout {
  kind: RenderKind;
  orientation: Orientation;
  style: SheetStyle;
  paper: Paper;
  page: { width: number; height: number; margin: number };
  /** Scale from VexFlow units to points (notation); 1 for charts. */
  scale: number;
  fontScale: number;
  beatsPerBar: number;
  headerHeight: number;
  footerHeight: number;
  totalBars: number;
  /** Any bar draws melody notes (bars without melody then show a whole rest instead of slashes). */
  hasMelody: boolean;
  /** First-page header: "centered" (big title) or "line" (one line: arranger · tempo · title · singer). */
  header: HeaderStyle;
  /** Lines the one-line header needs (1, or 2 when it is too long for one line); 0 for the centred header. */
  headerLines: number;
  /** How a bar without melody is drawn when other bars have melody: a whole rest, or an empty bar (handwritten look). */
  emptyBars: EmptyBarStyle;
  pages: LayoutPage[];
}

export interface LayoutOptions {
  kind: RenderKind;
  orientation?: Orientation;
  barsPerSystem?: number;
  fontScale?: number;
}

const MARGIN = 40;
const FOOTER = 26;
const SYSTEM_GAP = 6;
/** Base staff scale: VexFlow draws 10 units between staff lines; 0.62 gives a ~6.2 pt staff space at 100%. */
const NOTATION_SCALE = 0.62;
/** Lead sheets use a slightly larger staff, as printed lead sheets do. */
const LEADSHEET_SCALE = 0.68;

/** VexFlow units for the rows above/below a notation staff. */
export const NOTATION_ROWS = {
  volta: 20,
  marks: 24,
  /** Chord symbol cap height above its baseline. */
  chordAscent: 17,
  /** Minimum gap between the chord baseline and the top staff line. */
  chordGap: 12,
  staff: 40,
  belowMin: 16,
  lyric: 18,
  /** Instrument cue row below the staff ("OR+VIO", "BASS"). */
  cue: 16,
  top: 4,
} as const;

/** Chord symbol size (VexFlow units) per style. */
export const CHORD_UNITS: Record<SheetStyle, number> = { modern: 19, leadsheet: 22 };

/** Width (VexFlow units) taken by clef + key + (time) at the start of a system. */
export function notationPrefixUnits(doc: SheetDocument, showTime: boolean): number {
  const accidentals = doc.key ? Math.min(7, Math.abs(keyFifths(doc.key))) : 0;
  return 42 + accidentals * 10 + (showTime ? 30 : 0);
}

export function sheetStyle(doc: SheetDocument): SheetStyle {
  return doc.layout.style ?? "leadsheet";
}

/** Tempo/style text shown above the first system in lead-sheet style (the header falls back to a ♩ = bpm mark). */
export function tempoMark(doc: SheetDocument): string | undefined {
  return doc.tempoText?.trim() || undefined;
}

/** Metronome mark "♩ = 103" when `layout.tempoMark` is on and the sheet has a tempo. */
export function metronomeMark(doc: SheetDocument): { bpm: number; text: string } | undefined {
  if (!doc.layout.tempoMark || !doc.bpm) return undefined;
  const bpm = Math.round(doc.bpm);
  return { bpm, text: `\u2669 = ${bpm}` };
}

export function headerStyle(doc: SheetDocument): HeaderStyle {
  return doc.layout.header === "line" ? "line" : "centered";
}

/**
 * Empty-bar look. The one-line (handwritten) header goes with the handwritten look, where bars without
 * melody are left empty instead of carrying a whole rest. (The model has no separate switch yet.)
 */
export function emptyBarStyle(doc: SheetDocument): EmptyBarStyle {
  const set = doc.layout.emptyBars;
  if (set === "rest" || set === "blank") return set;
  return headerStyle(doc) === "line" ? "blank" : "rest";
}

/** "Label: value" — a label typed with its own trailing colon is not doubled; an empty label gives just the value. */
export function labelled(label: string | undefined, value: string): string {
  const l = cleanLabel(label);
  return l ? `${l}: ${value}` : value;
}

export const HEADER_DEFAULT_LABELS = { arranger: "Arr.", singer: "Singer" } as const;

/** One item of the one-line header: optional label (small) and value. */
export interface HeaderItem {
  label?: string;
  value: string;
}

/** Contents of the one-line header, left to right. Items whose value is missing are left out (labels too). */
export interface LineHeader {
  /** Arranger, contact note — left. */
  left: HeaderItem[];
  /** Tempo: style text and/or the metronome mark in parentheses. */
  tempo?: { text?: string; bpm?: number };
  /** Title on a dotted leader. */
  title: HeaderItem;
  /** Singer — right aligned. */
  right?: HeaderItem;
}

function cleanLabel(label: string | undefined, fallback?: string): string | undefined {
  const raw = label === undefined ? fallback : label;
  const l = (raw ?? "").trim().replace(/[:\uFF1A]\s*$/, "").trim();
  return l || undefined;
}

export function lineHeader(doc: SheetDocument): LineHeader {
  const left: HeaderItem[] = [];
  const arranger = doc.arranger?.trim();
  if (arranger) left.push({ label: cleanLabel(doc.arrangerLabel, HEADER_DEFAULT_LABELS.arranger), value: arranger });
  const note = doc.headerNote?.trim();
  if (note) left.push({ value: note });
  const text = doc.tempoText?.trim() || undefined;
  const mm = metronomeMark(doc);
  const tempo = text || mm ? { text, bpm: mm?.bpm } : undefined;
  const singer = (doc.singer || doc.artist)?.trim();
  return {
    left,
    tempo,
    title: { label: cleanLabel(doc.titleLabel), value: doc.title.trim() },
    right: singer ? { label: cleanLabel(doc.singerLabel, HEADER_DEFAULT_LABELS.singer), value: singer } : undefined,
  };
}

/** Plain-text rendering of the one-line header (charts' accessibility text, tests). */
export function lineHeaderText(h: LineHeader): string {
  const parts = h.left.map((i) => (i.label ? labelled(i.label, i.value) : i.value));
  if (h.tempo) {
    const t = [h.tempo.text, h.tempo.bpm ? `(\u2669 = ${h.tempo.bpm})` : undefined].filter(Boolean).join(" ");
    parts.push(t);
  }
  parts.push(h.title.label ? labelled(h.title.label, h.title.value) : h.title.value);
  if (h.right) parts.push(h.right.label ? labelled(h.right.label, h.right.value) : h.right.value);
  return parts.join("  ");
}

/** Font sizes (points, before fontScale) of the one-line header. */
export const LINE_HEADER_SIZES = { label: 9.5, value: 11.5, title: 13, gap: 12, leaderMin: 40 } as const;

/**
 * Rough width estimate (points) used only to decide whether the one-line header needs a second line
 * (layout has no fonts). The renderer measures for real and shrinks text to fit within the chosen lines.
 */
export function estimateTextWidth(text: string, size: number): number {
  let w = 0;
  for (const ch of text) {
    const cp = ch.codePointAt(0) ?? 0;
    // Khmer combining signs/subscripts take no width of their own; base letters are wide.
    if (cp >= 0x17b4 && cp <= 0x17d3) w += 0.05;
    else if (cp >= 0x1780 && cp <= 0x17ff) w += 0.62;
    else if (ch === " ") w += 0.25;
    else if (/[A-Z0-9]/.test(ch)) w += 0.62;
    else w += 0.48;
  }
  return w * size;
}

function itemWidth(i: HeaderItem, fs: number, valueSize: number): number {
  const S = LINE_HEADER_SIZES;
  return (i.label ? estimateTextWidth(`${i.label}: `, S.label * fs) : 0) + estimateTextWidth(i.value, valueSize * fs);
}

/** Estimated natural width of the one-line header's parts (points). */
export function lineHeaderWidths(h: LineHeader, fs: number) {
  const S = LINE_HEADER_SIZES;
  const left = h.left.reduce((w, i) => w + itemWidth(i, fs, S.value) + S.gap * fs, 0);
  const tempo = h.tempo ? estimateTextWidth([h.tempo.text, h.tempo.bpm ? `( = ${h.tempo.bpm})` : ""].join(" "), S.value * fs) + 14 * fs + S.gap * fs : 0;
  const title = itemWidth(h.title, fs, S.title) + S.leaderMin * fs;
  const right = h.right ? itemWidth(h.right, fs, S.value) + S.gap * fs : 0;
  return { left, tempo, title, right, total: left + tempo + title + right };
}

/** 1 when the header fits one line (shrinking down to 80% if needed), else 2 (title on its own line). */
export function lineHeaderLines(doc: SheetDocument, fontScale: number, contentWidth: number): number {
  return lineHeaderWidths(lineHeader(doc), fontScale).total * 0.8 <= contentWidth ? 1 : 2;
}

function headerHeight(doc: SheetDocument, fontScale: number, style: SheetStyle, lines: number) {
  if (lines > 0) return Math.round((lines === 1 ? 26 : 46) * fontScale);
  if (style === "leadsheet") {
    const composer = doc.composer || doc.artist;
    return Math.round((34 + (composer ? 16 : 0) + (tempoMark(doc) || doc.bpm ? 18 : 0) + 4) * fontScale);
  }
  return Math.round((doc.artist || doc.composer ? 82 : 66) * fontScale);
}

/** Natural (unstretched) width of a bar in VexFlow units: room for its notes and chord names. */
export function barNaturalUnits(bar: Bar, showMelody: boolean): number {
  const chordUnits = bar.chords.reduce((w, c) => w + c.symbol.length * 11 + 14, 0) + 16;
  if (!showMelody || !bar.melody?.length || bar.simile) return Math.max(80, chordUnits);
  const NOTE: Record<string, number> = { "1": 30, "2": 26, "4": 23, "8": 19, "16": 15 };
  let notes = 24;
  for (const n of bar.melody) {
    notes += NOTE[n.duration] + (n.dots ? 6 : 0) + (n.pitch && n.pitch.length > 2 ? 9 : 0);
    if (n.lyric) notes += Math.max(0, n.lyric.length * 4 - 12);
  }
  return Math.max(80, notes, chordUnits);
}

interface FlatBar {
  bar: Bar;
  sectionIndex: number;
  barIndex: number;
  sectionLabel?: string;
  repeatBegin: boolean;
  endBarline: BarlineKind;
  repeatTimes?: number;
  sectionStart: boolean;
  natural: number;
  showMelody: boolean;
}

function voltaLabel(bar: Bar): string | undefined {
  return bar.volta?.length ? bar.volta.map((n) => `${n}.`).join("") : undefined;
}

/** Flatten sections into bars with barlines, repeats and labels resolved. */
function flattenBars(doc: SheetDocument, style: SheetStyle, showMelody: boolean): FlatBar[] {
  const sections = doc.sections.filter((s) => s.bars.length > 0);
  const labelSections = style === "modern" || sections.length > 1;
  const out: FlatBar[] = [];
  sections.forEach((section, sectionIdx) => {
    const sectionIndex = doc.sections.indexOf(section);
    const repeating = section.repeat > 1;
    const isLastSection = sectionIdx === sections.length - 1;
    section.bars.forEach((bar, barIndex) => {
      const isSectionStart = barIndex === 0;
      const isSectionEnd = barIndex === section.bars.length - 1;
      let endBarline: BarlineKind = "single";
      let repeatTimes: number | undefined;
      if (isSectionEnd && repeating) {
        endBarline = "repeat-end";
        repeatTimes = section.repeat;
      } else if (bar.repeatEnd) {
        endBarline = "repeat-end";
        repeatTimes = bar.repeatEnd;
      } else if (isSectionEnd && isLastSection) endBarline = "end";
      else if (isSectionEnd || bar.doubleBarEnd) endBarline = "double";
      const melody = barHasMelody(bar, showMelody);
      out.push({
        bar,
        sectionIndex,
        barIndex,
        sectionLabel: isSectionStart && labelSections ? section.label : undefined,
        repeatBegin: (isSectionStart && repeating) || Boolean(bar.repeatStart),
        endBarline,
        repeatTimes,
        sectionStart: isSectionStart,
        natural: barNaturalUnits(bar, melody),
        showMelody: melody,
      });
    });
  });
  // A rehearsal mark or segno starts a new passage: a plain barline before it becomes a double barline.
  // The handwritten look (one-line header) also double-bars before a coda, as the reference does.
  const codaPassage = headerStyle(doc) === "line";
  for (let i = 1; i < out.length; i++) {
    const b = out[i].bar;
    const passage = b.rehearsal || b.marks?.includes("segno") || (codaPassage && b.marks?.includes("coda"));
    if (passage && out[i - 1].endBarline === "single" && !out[i].repeatBegin) out[i - 1].endBarline = "double";
  }
  return out;
}

/** Volta parts per flat bar: consecutive bars with the same ending numbers form one bracket. */
export function computeVoltas(bars: readonly Pick<FlatBar, "bar" | "endBarline">[]): (LayoutVolta | undefined)[] {
  return bars.map((fb, i) => {
    const label = voltaLabel(fb.bar);
    if (!label) return undefined;
    const prev = i > 0 ? voltaLabel(bars[i - 1].bar) : undefined;
    const next = i < bars.length - 1 ? voltaLabel(bars[i + 1].bar) : undefined;
    const end = next !== label;
    return { label, start: prev !== label, end, closed: end && fb.endBarline === "repeat-end" };
  });
}

interface SystemMetrics {
  height: number;
  staff: number;
  chord: number;
  mark?: number;
  volta?: number;
  lyric: number;
  cue?: number;
}

/** Vertical rows of a notation system in VexFlow units, relative to the system top. */
export function notationSystemMetrics(
  bars: readonly { bar: Bar; showMelody: boolean; sectionLabel?: string; volta?: LayoutVolta }[],
  opts: { hasLyrics: boolean; hasCues?: boolean },
): SystemMetrics {
  const R = NOTATION_ROWS;
  let above = 0;
  let below = 0;
  for (const b of bars) {
    if (!b.showMelody) continue;
    const e = melodyExtent(b.bar.melody);
    above = Math.max(above, e.above);
    below = Math.max(below, e.below);
  }
  const hasVolta = bars.some((b) => b.volta);
  const hasMarks = bars.some((b) => b.sectionLabel || b.bar.rehearsal || b.bar.text || (b.bar.marks?.length ?? 0) > 0);
  let y = R.top;
  let volta: number | undefined;
  let mark: number | undefined;
  if (hasVolta) {
    volta = y + 4;
    y += R.volta;
  }
  if (hasMarks) {
    mark = y + R.marks - 6;
    y += R.marks;
  }
  const chord = y + R.chordAscent;
  const staff = chord + Math.max(R.chordGap, above + 6);
  const staffBottom = staff + R.staff;
  // Cues sit just below the notes; lyrics (if any) go below the cues.
  const cue = opts.hasCues ? staffBottom + Math.max(R.cue, below + 12) : undefined;
  const lyricTop = cue !== undefined ? cue + 4 : staffBottom;
  const lyric = lyricTop + Math.max(R.lyric, cue !== undefined ? R.lyric - 4 : below + 14);
  const height = opts.hasLyrics ? lyric + 6 : cue !== undefined ? cue + 6 : staffBottom + Math.max(R.belowMin, below + 6);
  return { height, staff, chord, mark, volta, lyric, cue };
}

/** Chord charts: height (before fontScale) of the row for voltas and marks above the chords. */
export const CHART_MARK_ROW = 18;

function chartMarkRow(bars: readonly LayoutBar[]): boolean {
  return bars.some((b) => b.volta || b.bar.rehearsal || b.bar.text || (b.bar.marks?.length ?? 0) > 0);
}

/** Absolute rows of a chord-chart system: volta line, marks baseline, cue baseline. */
function chartRows(sys: { startsSection: boolean; hasMarkRow?: boolean; hasCues: boolean }, y: number, fs: number) {
  const top = y + (sys.startsSection ? 26 : 0) * fs;
  const marks = sys.hasMarkRow ? CHART_MARK_ROW : 0;
  return {
    ...(sys.hasMarkRow ? { voltaY: round(top + 2 * fs), markY: round(top + 14 * fs) } : {}),
    ...(sys.hasCues ? { cueY: round(top + (marks + 40 + 7) * fs) } : {}),
  };
}

/** Which bars belong to a two-bar repeat: the bar with `simile2` and the bar after it. */
export function simile2Roles(bars: readonly Bar[]): ("first" | "second" | undefined)[] {
  const out: ("first" | "second" | undefined)[] = bars.map(() => undefined);
  for (let i = 0; i < bars.length; i++) {
    if (!bars[i].simile2 || out[i]) continue;
    out[i] = "first";
    if (i + 1 < bars.length) out[i + 1] = "second";
  }
  return out;
}

/** Distribute `available` points over bars in proportion to their natural widths (equal when all equal). */
function distribute(naturals: number[], available: number): number[] {
  const total = naturals.reduce((a, b) => a + b, 0);
  return naturals.map((n) => (available * n) / total);
}

export function layoutSheet(doc: SheetDocument, opts: LayoutOptions): SheetLayout {
  const kind = opts.kind;
  const style = sheetStyle(doc);
  const paper: Paper = doc.layout.paper ?? "white";
  const orientation = opts.orientation ?? doc.layout.orientation;
  const fontScale = clamp(opts.fontScale ?? doc.layout.fontScale, 0.6, 2);
  const barsPerSystem = clamp(Math.round(opts.barsPerSystem ?? doc.layout.barsPerSystem), 1, 12);
  const { width, height } = pageSize(orientation);
  const scale = kind === "NOTATION" ? (style === "leadsheet" ? LEADSHEET_SCALE : NOTATION_SCALE) * fontScale : 1;
  const contentWidth = width - MARGIN * 2;
  const header = headerStyle(doc);
  const headerLines = header === "line" ? lineHeaderLines(doc, fontScale, contentWidth) : 0;
  const hdr = headerHeight(doc, fontScale, style, headerLines);
  const hasMelody = kind === "NOTATION" && docHasMelody(doc);
  const showMelody = hasMelody;

  const flat = flattenBars(doc, style, showMelody);
  const voltas = computeVoltas(flat);
  const simile2 = simile2Roles(flat.map((f) => f.bar));
  const totalBars = flat.length;
  const continuous = kind === "NOTATION" && style === "leadsheet";

  // 1) Break into systems: per section (modern, charts) or continuously (lead sheet).
  const groups: number[][] = [];
  if (continuous) {
    let i = 0;
    while (i < flat.length) {
      const isFirstSystem = groups.length === 0;
      const prefix = notationPrefixUnits(doc, isFirstSystem) * scale;
      const group: number[] = [];
      let used = prefix;
      while (i < flat.length && group.length < barsPerSystem) {
        const w = flat[i].natural * scale;
        if (group.length > 0 && used + w > contentWidth) break;
        group.push(i++);
        used += w;
      }
      // Never split a two-bar repeat across systems: move its first bar to the next system.
      if (group.length > 1 && simile2[group[group.length - 1]] === "first" && i < flat.length) {
        group.pop();
        i--;
      }
      groups.push(group);
    }
  } else {
    let i = 0;
    while (i < flat.length) {
      const group: number[] = [];
      do group.push(i++);
      while (i < flat.length && !flat[i].sectionStart && group.length < barsPerSystem);
      if (group.length > 1 && simile2[group[group.length - 1]] === "first" && i < flat.length && !flat[i].sectionStart) {
        group.pop();
        i--;
      }
      groups.push(group);
    }
  }

  type Pending = Omit<LayoutSystem, "y" | "index" | "staffY" | "chordY" | "markY" | "voltaY" | "lyricY" | "cueY"> & { metrics?: SystemMetrics };
  const pending: Pending[] = [];
  let measure = 1;
  groups.forEach((group, gi) => {
    const isFirstSystem = gi === 0;
    const showTime = kind === "NOTATION" && isFirstSystem;
    const prefixWidth = kind === "NOTATION" ? notationPrefixUnits(doc, showTime) * scale : 0;
    // Continuous systems are stretched to the full width, except a short last system (kept near natural width).
    const slots = continuous ? group.length : barsPerSystem;
    const naturals = group.map((i) => (hasMelody ? flat[i].natural : 1));
    const lastShort = continuous && gi === groups.length - 1 && gi > 0 && group.length < barsPerSystem / 2;
    let widths: number[];
    if (lastShort) {
      const avg = (contentWidth - prefixWidth) / barsPerSystem;
      widths = group.map((i) => Math.max(avg, flat[i].natural * scale));
    } else if (continuous || hasMelody) widths = distribute(naturals, ((contentWidth - prefixWidth) * group.length) / Math.max(slots, group.length));
    else widths = group.map(() => (contentWidth - prefixWidth) / barsPerSystem);
    let x = MARGIN;
    const bars: LayoutBar[] = group.map((fi, k) => {
      const fb = flat[fi];
      const isFirstInSystem = k === 0;
      const w = widths[k] + (isFirstInSystem ? prefixWidth : 0);
      const lb: LayoutBar = {
        measure: measure++,
        sectionIndex: fb.sectionIndex,
        barIndex: fb.barIndex,
        bar: fb.bar,
        x: round(x),
        width: round(w),
        isFirstInSystem,
        sectionLabel: fb.sectionLabel,
        repeatBegin: fb.repeatBegin,
        endBarline: fb.endBarline,
        repeatTimes: fb.repeatTimes,
        showMelody: fb.showMelody,
      };
      if (voltas[fi]) lb.volta = voltas[fi];
      if (simile2[fi]) lb.simile2 = simile2[fi];
      x += w;
      return lb;
    });
    const hasLyrics = bars.some((b) => Boolean(b.bar.lyrics?.trim()) || (b.showMelody && (b.bar.melody ?? []).some((n) => n.lyric?.trim())));
    const hasCues = bars.some((b) => Boolean(b.bar.cue?.trim()));
    const startsSection = flat[group[0]].sectionStart;
    let sysHeight: number;
    let metrics: SystemMetrics | undefined;
    if (kind === "NOTATION") {
      metrics = notationSystemMetrics(bars, { hasLyrics, hasCues });
      sysHeight = metrics.height * scale;
    } else {
      sysHeight = (startsSection ? 26 : 0) * fontScale + (chartMarkRow(bars) ? CHART_MARK_ROW : 0) * fontScale + 40 * fontScale + (hasCues ? 13 * fontScale : 0) + (hasLyrics ? 16 * fontScale : 0);
    }
    pending.push({
      height: round(sysHeight),
      x: MARGIN,
      width: round(contentWidth),
      prefixWidth: round(prefixWidth),
      showClef: kind === "NOTATION",
      showKey: kind === "NOTATION",
      showTime,
      hasLyrics,
      hasCues,
      ...(kind === "CHORD_ONLY" && chartMarkRow(bars) ? { hasMarkRow: true } : {}),
      startsSection,
      showMeasureNumber: kind === "NOTATION" && (style === "modern" || !isFirstSystem),
      bars,
      metrics,
    });
  });

  // 2) Fill pages top to bottom; never split a system.
  const pages: LayoutPage[] = [];
  const bottom = height - MARGIN - FOOTER;
  let page: LayoutPage = { number: 1, hasHeader: true, systems: [] };
  let y = MARGIN + hdr;
  pending.forEach(({ metrics, ...sys }, index) => {
    if (page.systems.length > 0 && y + sys.height > bottom) {
      pages.push(page);
      page = { number: pages.length + 1, hasHeader: false, systems: [] };
      y = MARGIN;
    }
    const at = (units: number | undefined) => (units === undefined ? undefined : round(y + units * scale));
    page.systems.push({
      ...sys,
      index,
      y: round(y),
      staffY: at(metrics?.staff) ?? round(y),
      chordY: at(metrics?.chord) ?? round(y),
      markY: at(metrics?.mark),
      voltaY: at(metrics?.volta),
      lyricY: at(metrics?.lyric) ?? round(y),
      ...(kind === "NOTATION"
        ? { cueY: at(metrics?.cue) }
        : chartRows(sys, y, fontScale)),
    });
    y += sys.height + SYSTEM_GAP * fontScale;
  });
  pages.push(page);

  return {
    kind,
    orientation,
    style,
    paper,
    page: { width, height, margin: MARGIN },
    scale,
    fontScale,
    beatsPerBar: doc.timeSignature.beats,
    headerHeight: hdr,
    footerHeight: FOOTER,
    totalBars,
    hasMelody,
    header,
    headerLines,
    emptyBars: emptyBarStyle(doc),
    pages,
  };
}

/** x position (points) of a beat inside a bar, leaving `pad` on both sides. Beats are 1-based and may be fractional. */
export function beatX(bar: Pick<LayoutBar, "x" | "width">, beat: number, beatsPerBar: number, pad = 6, prefix = 0): number {
  const inner = bar.width - prefix - pad * 2;
  const frac = clamp((beat - 1) / Math.max(1, beatsPerBar), 0, 1);
  return bar.x + prefix + pad + inner * frac;
}

function clamp(n: number, lo: number, hi: number) {
  return Math.min(hi, Math.max(lo, n));
}

function round(n: number) {
  return Math.round(n * 100) / 100;
}
