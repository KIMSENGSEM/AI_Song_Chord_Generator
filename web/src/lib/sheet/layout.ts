/**
 * Pure page layout: SheetDocument → pages → systems → bars, in PDF points (1/72 in).
 * Both renderers (notation and chord chart) draw from this, so preview, PDF and PNG paginate identically.
 * Deterministic: same input → same output; no DOM, no fonts.
 */
import { keyFifths } from "./chords";
import type { Bar, SheetDocument } from "./model";

export type RenderKind = "CHORD_ONLY" | "NOTATION";
export type Orientation = "PORTRAIT" | "LANDSCAPE";

/** A4 in points. */
export const A4 = { width: 595.28, height: 841.89 } as const;

export function pageSize(orientation: Orientation) {
  return orientation === "LANDSCAPE" ? { width: A4.height, height: A4.width } : { width: A4.width, height: A4.height };
}

export type BarlineKind = "single" | "double" | "end" | "repeat-end";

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
  page: { width: number; height: number; margin: number };
  /** Scale from VexFlow units to points (notation); 1 for charts. */
  scale: number;
  fontScale: number;
  beatsPerBar: number;
  headerHeight: number;
  footerHeight: number;
  totalBars: number;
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
/** Base staff scale: VexFlow draws 10 units between staff lines; 0.72 gives a ~7.2 pt staff space at 100%. */
const NOTATION_SCALE = 0.62;

/** Width (VexFlow units) taken by clef + key + (time) at the start of a system. */
export function notationPrefixUnits(doc: SheetDocument, showTime: boolean): number {
  const accidentals = doc.key ? Math.min(7, Math.abs(keyFifths(doc.key))) : 0;
  return 42 + accidentals * 10 + (showTime ? 30 : 0);
}

function headerHeight(doc: SheetDocument, fontScale: number) {
  return Math.round((doc.artist ? 82 : 66) * fontScale);
}

function systemHeight(kind: RenderKind, scale: number, fontScale: number, hasLyrics: boolean, startsSection: boolean) {
  if (kind === "NOTATION") {
    // Stave box: 30 units of chord/section room above the top line, 40 units of staff, 24 below.
    const staff = (startsSection ? 112 : 96) * scale;
    return staff + (hasLyrics ? 16 * fontScale : 0);
  }
  return (startsSection ? 26 : 0) * fontScale + 40 * fontScale + (hasLyrics ? 16 * fontScale : 0);
}

export function layoutSheet(doc: SheetDocument, opts: LayoutOptions): SheetLayout {
  const kind = opts.kind;
  const orientation = opts.orientation ?? doc.layout.orientation;
  const fontScale = clamp(opts.fontScale ?? doc.layout.fontScale, 0.6, 2);
  const barsPerSystem = clamp(Math.round(opts.barsPerSystem ?? doc.layout.barsPerSystem), 1, 8);
  const { width, height } = pageSize(orientation);
  const scale = kind === "NOTATION" ? NOTATION_SCALE * fontScale : 1;
  const contentWidth = width - MARGIN * 2;
  const hdr = headerHeight(doc, fontScale);

  // 1) Break into systems (each section starts a new system).
  type Pending = Omit<LayoutSystem, "y" | "index">;
  const pending: Pending[] = [];
  let measure = 1;
  const sections = doc.sections.filter((s) => s.bars.length > 0);
  const totalBars = sections.reduce((n, s) => n + s.bars.length, 0);
  sections.forEach((section, sectionIdx) => {
    const sectionIndex = doc.sections.indexOf(section);
    const repeating = section.repeat > 1;
    const isLastSection = sectionIdx === sections.length - 1;
    for (let start = 0; start < section.bars.length; start += barsPerSystem) {
      const isFirstSystem = pending.length === 0;
      const slice = section.bars.slice(start, start + barsPerSystem);
      const showTime = kind === "NOTATION" && isFirstSystem;
      const prefixWidth = kind === "NOTATION" ? notationPrefixUnits(doc, showTime) * scale : 0;
      const barWidth = (contentWidth - prefixWidth) / barsPerSystem;
      let x = MARGIN;
      const bars: LayoutBar[] = slice.map((bar, i) => {
        const barIndex = start + i;
        const isFirstInSystem = i === 0;
        const isSectionStart = barIndex === 0;
        const isSectionEnd = barIndex === section.bars.length - 1;
        const w = barWidth + (isFirstInSystem ? prefixWidth : 0);
        let endBarline: BarlineKind = "single";
        if (isSectionEnd && repeating) endBarline = "repeat-end";
        else if (isSectionEnd && isLastSection) endBarline = "end";
        else if (isSectionEnd) endBarline = "double";
        const lb: LayoutBar = {
          measure: measure++,
          sectionIndex,
          barIndex,
          bar,
          x: round(x),
          width: round(w),
          isFirstInSystem,
          sectionLabel: isSectionStart ? section.label : undefined,
          repeatBegin: isSectionStart && repeating,
          endBarline,
          repeatTimes: isSectionEnd && repeating ? section.repeat : undefined,
        };
        x += w;
        return lb;
      });
      const hasLyrics = slice.some((b) => Boolean(b.lyrics?.trim()));
      const startsSection = start === 0;
      pending.push({
        height: round(systemHeight(kind, scale, fontScale, hasLyrics, startsSection)),
        x: MARGIN,
        width: round(contentWidth),
        prefixWidth: round(prefixWidth),
        showClef: kind === "NOTATION",
        showKey: kind === "NOTATION",
        showTime,
        hasLyrics,
        startsSection,
        bars,
      });
    }
  });

  // 2) Fill pages top to bottom; never split a system.
  const pages: LayoutPage[] = [];
  const bottom = height - MARGIN - FOOTER;
  let page: LayoutPage = { number: 1, hasHeader: true, systems: [] };
  let y = MARGIN + hdr;
  pending.forEach((sys, index) => {
    if (page.systems.length > 0 && y + sys.height > bottom) {
      pages.push(page);
      page = { number: pages.length + 1, hasHeader: false, systems: [] };
      y = MARGIN;
    }
    page.systems.push({ ...sys, index, y: round(y) });
    y += sys.height + SYSTEM_GAP * fontScale;
  });
  pages.push(page);

  return {
    kind,
    orientation,
    page: { width, height, margin: MARGIN },
    scale,
    fontScale,
    beatsPerBar: doc.timeSignature.beats,
    headerHeight: hdr,
    footerHeight: FOOTER,
    totalBars,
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
