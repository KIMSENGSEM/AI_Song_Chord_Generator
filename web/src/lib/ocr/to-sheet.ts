/**
 * Recognition result → SheetDocument. Pure module (safe for client and server).
 *
 * Bars are derived from geometry every time, so the converter also works on chord lists the user
 * corrected in the review screen (moved, added or deleted chords):
 *   1. Chords sitting just above a detected stave belong to that stave; its bar lines split bars.
 *   2. Other chords are grouped into rows (chord lines). A row is split into bars at the "|"
 *      separators found on that line; without separators, each widely spaced chord starts a bar
 *      and chords packed closer than the row's typical gap share a bar.
 *   3. Section markers (Intro / Verse 2 / [Chorus] …) start a new section; rows below a marker
 *      belong to it. Lyric lines right under a row are split across that row's bars.
 */
import {
  sheetDocumentSchema,
  type Bar,
  type ChordPlacement,
  type Section,
  type SheetDocument,
} from "@/lib/sheet/model";
import type { BBox, OcrLine, RecognitionPage, RecognizedChord, SectionRef, SheetMeta, Staff } from "./types";

export interface RecognitionInput {
  title?: string;
  artist?: string;
  meta?: SheetMeta;
  pages: RecognitionPage[];
}

interface LaidBar {
  /** Left edge of the bar (for lyric splitting). */
  x0: number;
  chords: RecognizedChord[];
}

export interface LaidRow {
  pageNumber: number;
  y0: number;
  y1: number;
  staffIndex?: number;
  bars: LaidBar[];
}

const cx = (b: BBox) => (b.x0 + b.x1) / 2;
const cy = (b: BBox) => (b.y0 + b.y1) / 2;
const median = (xs: number[]) => {
  if (xs.length === 0) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

/** The stave a chord annotates: the nearest stave whose top is just below the chord. */
export function staffForChord(chord: RecognizedChord, staves: Staff[]): number | undefined {
  const y = cy(chord.bbox);
  const x = cx(chord.bbox);
  let best: number | undefined;
  let bestDist = Infinity;
  staves.forEach((s, i) => {
    if (x < s.left - s.spacing * 2 || x > s.right + s.spacing * 2) return;
    const above = s.top - y; // positive when the chord is above the stave
    if (above < -s.spacing * 1.5 || above > s.spacing * 6) return;
    if (above < bestDist) {
      bestDist = above;
      best = i;
    }
  });
  return best;
}

function staffBoundaries(s: Staff): number[] {
  const raw = [s.left, ...s.barLines, s.right].sort((a, b) => a - b);
  const out: number[] = [];
  for (const x of raw) {
    if (out.length === 0 || x - out[out.length - 1] > s.spacing * 2) out.push(x);
    else out[out.length - 1] = Math.max(out[out.length - 1], x);
  }
  return out;
}

/** Group chords into chord rows by vertical overlap. */
function groupRows(chords: RecognizedChord[]): RecognizedChord[][] {
  const sorted = [...chords].sort((a, b) => cy(a.bbox) - cy(b.bbox));
  const rows: RecognizedChord[][] = [];
  for (const c of sorted) {
    const row = rows[rows.length - 1];
    if (row) {
      const ry0 = Math.min(...row.map((r) => r.bbox.y0));
      const ry1 = Math.max(...row.map((r) => r.bbox.y1));
      const h = Math.max(ry1 - ry0, c.bbox.y1 - c.bbox.y0, 1);
      if (cy(c.bbox) <= ry1 + h * 0.15 && cy(c.bbox) >= ry0 - h * 0.15) {
        row.push(c);
        continue;
      }
    }
    rows.push([c]);
  }
  return rows.map((r) => r.sort((a, b) => a.bbox.x0 - b.bbox.x0));
}

function separatorsForRow(row: RecognizedChord[], lines: OcrLine[]): number[] {
  const y0 = Math.min(...row.map((r) => r.bbox.y0));
  const y1 = Math.max(...row.map((r) => r.bbox.y1));
  const seps: number[] = [];
  for (const l of lines) {
    if (l.kind !== "chords" || !l.barSeparators?.length) continue;
    const overlap = Math.min(y1, l.bbox.y1) - Math.max(y0, l.bbox.y0);
    if (overlap > 0.4 * Math.min(y1 - y0, l.bbox.y1 - l.bbox.y0)) seps.push(...l.barSeparators);
  }
  return [...new Set(seps)].sort((a, b) => a - b);
}

function barsFromSeparators(row: RecognizedChord[], seps: number[]): LaidBar[] {
  const bars: LaidBar[] = [];
  const rowStart = Math.min(row[0].bbox.x0, seps[0]);
  const bounds = [rowStart, ...seps.filter((s) => s > rowStart + 1)];
  const lastChordX = row[row.length - 1].bbox.x0;
  for (let i = 0; i < bounds.length; i++) {
    const a = bounds[i];
    const b = i + 1 < bounds.length ? bounds[i + 1] : Infinity;
    const inBar = row.filter((c) => cx(c.bbox) >= a && cx(c.bbox) < b);
    // Leading space before the first "|" and the space after the closing "|" are not bars.
    if (inBar.length === 0 && (i === 0 || a > lastChordX)) continue;
    bars.push({ x0: a, chords: inBar });
  }
  return bars;
}

function barsFromSpacing(row: RecognizedChord[]): LaidBar[] {
  if (row.length <= 2) return row.map((c) => ({ x0: c.bbox.x0, chords: [c] }));
  const gaps = row.slice(1).map((c, i) => c.bbox.x0 - row[i].bbox.x0);
  const typical = median(gaps);
  const bars: LaidBar[] = [{ x0: row[0].bbox.x0, chords: [row[0]] }];
  for (let i = 1; i < row.length; i++) {
    if (gaps[i - 1] < typical * 0.55) bars[bars.length - 1].chords.push(row[i]);
    else bars.push({ x0: row[i].bbox.x0, chords: [row[i]] });
  }
  return bars;
}

/** Lay out one page's chords into rows of bars (staff rows and chord-line rows), top to bottom. */
export function layoutPage(page: RecognitionPage): LaidRow[] {
  const rows: LaidRow[] = [];
  const byStaff = new Map<number, RecognizedChord[]>();
  const loose: RecognizedChord[] = [];
  for (const c of page.chords) {
    const si = page.staves.length ? staffForChord(c, page.staves) : undefined;
    if (si === undefined) loose.push(c);
    else byStaff.set(si, [...(byStaff.get(si) ?? []), c]);
  }

  page.staves.forEach((s, si) => {
    const chords = (byStaff.get(si) ?? []).sort((a, b) => a.bbox.x0 - b.bbox.x0);
    const bounds = staffBoundaries(s);
    let bars: LaidBar[];
    if (bounds.length >= 2) {
      bars = [];
      for (let i = 0; i + 1 < bounds.length; i++) {
        const a = bounds[i];
        const b = bounds[i + 1];
        const last = i + 2 === bounds.length;
        bars.push({ x0: a, chords: chords.filter((c) => cx(c.bbox) >= a - (i === 0 ? s.spacing * 3 : 0) && (cx(c.bbox) < b || (last && cx(c.bbox) <= b + s.spacing * 3))) });
      }
    } else {
      bars = chords.length ? barsFromSpacing(chords) : [];
    }
    if (bars.length === 0) return;
    const y0 = Math.min(s.top - s.spacing * 4, ...chords.map((c) => c.bbox.y0));
    rows.push({ pageNumber: page.pageNumber, y0, y1: s.bottom, staffIndex: si, bars });
  });

  for (const row of groupRows(loose)) {
    const seps = separatorsForRow(row, page.lines);
    const bars = seps.length ? barsFromSeparators(row, seps) : barsFromSpacing(row);
    rows.push({
      pageNumber: page.pageNumber,
      y0: Math.min(...row.map((c) => c.bbox.y0)),
      y1: Math.max(...row.map((c) => c.bbox.y1)),
      bars,
    });
  }
  return rows.sort((a, b) => a.y0 - b.y0);
}

/** Recompute `barIndex` / `staffIndex` on every chord of a page (for the review overlay). */
export function annotateBars(page: RecognitionPage): RecognitionPage {
  const rows = layoutPage(page);
  const index = new Map<string, { barIndex: number; staffIndex?: number }>();
  let n = 0;
  for (const row of rows) {
    for (const bar of row.bars) {
      for (const c of bar.chords) index.set(c.id, { barIndex: n, staffIndex: row.staffIndex });
      n++;
    }
  }
  return {
    ...page,
    chords: page.chords.map((c) => {
      const hit = index.get(c.id);
      const rest = { ...c };
      delete rest.barIndex;
      delete rest.staffIndex;
      return hit ? { ...rest, barIndex: hit.barIndex, ...(hit.staffIndex !== undefined ? { staffIndex: hit.staffIndex } : {}) } : rest;
    }),
  };
}

function beatsFor(bar: LaidBar, nextX0: number | undefined, beatsPerBar: number): ChordPlacement[] {
  const chords = bar.chords;
  if (chords.length === 0) return [];
  const out: ChordPlacement[] = [];
  const width = nextX0 !== undefined && nextX0 > bar.x0 ? nextX0 - bar.x0 : undefined;
  let prev = 0;
  chords.forEach((c, k) => {
    let beat: number;
    if (k === 0) beat = 1;
    else if (width) beat = 1 + Math.round(((c.bbox.x0 - bar.x0) / width) * beatsPerBar);
    else beat = 1 + Math.round(((k * beatsPerBar) / chords.length) * 2) / 2;
    beat = Math.min(beatsPerBar + 0.5, Math.max(beat, prev + 0.5));
    if (beat > beatsPerBar + 0.5 || beat > 16) return; // more chords than half-beats: drop extras
    prev = beat;
    out.push({ symbol: c.normalized, beat, confidence: Math.round(c.confidence * 100) / 100 });
  });
  return out;
}

function lyricLinesBelow(row: LaidRow, nextRowY0: number, lines: OcrLine[]): OcrLine | undefined {
  const rowH = Math.max(8, row.y1 - row.y0);
  return lines
    .filter((l) => l.kind === "lyrics" && l.bbox.y0 >= row.y1 - rowH * 0.3 && l.bbox.y0 < nextRowY0 && l.bbox.y0 - row.y1 < rowH * 3)
    .sort((a, b) => a.bbox.y0 - b.bbox.y0)[0];
}

export interface ConvertOptions {
  title?: string;
  artist?: string;
  /** Collected conversion notes (truncation etc.). */
  warnings?: string[];
}

/** Convert a (possibly user-corrected) recognition result into a valid SheetDocument. */
export function recognitionToSheet(input: RecognitionInput, opts: ConvertOptions = {}): SheetDocument {
  const warnings = opts.warnings ?? [];
  const meta = input.meta ?? {};
  const ts = meta.timeSignature ?? { beats: 4, beatUnit: 4 as const };
  const title = (opts.title ?? input.title ?? "").trim().slice(0, 200) || "Imported sheet";
  const artist = (opts.artist ?? input.artist ?? "").trim().slice(0, 200) || undefined;

  type Event = { y: number; page: number } & ({ type: "section"; section: SectionRef } | { type: "row"; row: LaidRow; lyrics?: OcrLine });
  const events: Event[] = [];
  for (const page of [...input.pages].sort((a, b) => a.pageNumber - b.pageNumber)) {
    const rows = layoutPage(page);
    const sectionLines = page.lines.filter((l) => l.kind === "section" && l.section);
    rows.forEach((row, i) => {
      const nextY = Math.min(
        rows[i + 1]?.y0 ?? Infinity,
        ...sectionLines.filter((s) => s.bbox.y0 > row.y1).map((s) => s.bbox.y0),
      );
      events.push({ type: "row", row, y: row.y0, page: page.pageNumber, lyrics: lyricLinesBelow(row, nextY, page.lines) });
    });
    for (const l of sectionLines) events.push({ type: "section", section: l.section!, y: l.bbox.y0, page: page.pageNumber });
  }
  events.sort((a, b) => a.page - b.page || a.y - b.y || (a.type === "section" ? -1 : 1));

  const sections: Section[] = [];
  let current: Section | null = null;
  let lastSymbol: string | undefined;
  const newSection = (ref: SectionRef): Section => {
    const s: Section = { id: `s${sections.length + 1}`, kind: ref.kind, label: ref.label, repeat: 1, bars: [] };
    sections.push(s);
    return s;
  };

  for (const ev of events) {
    if (ev.type === "section") {
      if (sections.length >= 64) {
        warnings.push("More than 64 sections: later section markers were merged into the last section.");
        continue;
      }
      current = newSection(ev.section);
      continue;
    }
    if (!current) current = newSection({ kind: "OTHER", label: "Imported" });
    const { row, lyrics } = ev;
    // Lyrics: each word goes to the last bar starting at or before its centre.
    const lyricByBar: string[][] = row.bars.map(() => []);
    if (lyrics) {
      for (const w of lyrics.words) {
        let k = 0;
        for (let b = 0; b < row.bars.length; b++) if (row.bars[b].x0 <= cx(w.bbox) + 2) k = b;
        lyricByBar[k].push(w.text);
      }
    }
    row.bars.forEach((bar, b) => {
      if (current!.bars.length >= 512) {
        warnings.push(`Section "${current!.label}" has more than 512 bars; the rest were dropped.`);
        return;
      }
      const resolved = { ...bar, chords: bar.chords.map((c) => (c.normalized === "%" ? { ...c, normalized: lastSymbol ?? "%" } : c)).filter((c) => c.normalized !== "%") };
      const chords = beatsFor(resolved, row.bars[b + 1]?.x0, ts.beats);
      if (chords.length) lastSymbol = chords[chords.length - 1].symbol;
      const words = lyricByBar[b].join(" ").trim().slice(0, 500);
      const out: Bar = { id: `${current!.id}-b${current!.bars.length + 1}`, chords: chords.slice(0, 16), ...(words ? { lyrics: words } : {}) };
      current!.bars.push(out);
    });
  }

  // Drop sections with no bars at all (e.g. a marker followed only by lyrics) unless it is the only one.
  const kept = sections.filter((s) => s.bars.length > 0);
  kept.forEach((s, i) => {
    const id = `s${i + 1}`;
    s.bars.forEach((b, j) => (b.id = `${id}-b${j + 1}`));
    s.id = id;
  });

  const doc: SheetDocument = {
    schemaVersion: 1,
    title,
    ...(artist ? { artist } : {}),
    ...(meta.key ? { key: meta.key } : {}),
    transpose: 0,
    ...(meta.bpm ? { bpm: meta.bpm } : {}),
    timeSignature: ts,
    layout: { orientation: "PORTRAIT", barsPerSystem: 4, accidentals: "auto", fontScale: 1, style: "leadsheet", paper: "white", showMelody: true },
    sections: kept,
  };
  return sheetDocumentSchema.parse(doc);
}

/** Count chords placed in a sheet. */
export function countSheetChords(doc: SheetDocument): number {
  return doc.sections.reduce((n, s) => n + s.bars.reduce((m, b) => m + b.chords.length, 0), 0);
}
