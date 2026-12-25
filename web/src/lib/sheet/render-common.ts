/**
 * Shared page chrome for both renderers (header, footer, paper) and VexFlow SVG context setup.
 * Isomorphic: pass `window.document` in the browser or a jsdom document in Node.
 */
import { Renderer, type SVGContext } from "vexflow/bravura";
import { formatKey } from "./chords";
import { LINE_HEADER_SIZES, lineHeader, metronomeMark, tempoMark, type HeaderItem, type LineHeader, type SheetLayout } from "./layout";
import type { Bar, SheetDocument } from "./model";
import { MARK_TEXT } from "./symbols";
import { MUSIC_FONT, TEXT_FONT, textFontFamily } from "./text-fonts";

export { MUSIC_FONT, TEXT_FONT };
export const INK = "#111111";
export const MUTED = "#555555";
/** Paper colours (cream approximates a printed lead sheet). */
export const PAPER = { white: "#ffffff", cream: "#f6f1e4" } as const;

export interface PageCanvas {
  ctx: SVGContext;
  svg: SVGSVGElement;
  /** Convert points to drawing units. */
  u: (pt: number) => number;
  /** Font size string for a size in points. */
  px: (pt: number) => string;
  host: HTMLElement;
}

/**
 * Create an SVG drawing surface for one page. Drawing units are points / `scale`, so VexFlow can draw
 * at its native size while the page keeps exact A4 dimensions (width/height in pt via viewBox).
 */
export function createPageCanvas(document: Document, layout: SheetLayout): PageCanvas {
  const host = document.createElement("div");
  const renderer = new Renderer(host as HTMLDivElement, Renderer.Backends.SVG);
  const { width, height } = layout.page;
  const s = layout.scale;
  renderer.resize(width / s, height / s);
  const ctx = renderer.getContext() as SVGContext;
  const svg = ctx.svg;
  svg.setAttribute("width", `${width}pt`);
  svg.setAttribute("height", `${height}pt`);
  svg.setAttribute("viewBox", `0 0 ${round(width / s)} ${round(height / s)}`);
  svg.removeAttribute("style");
  ctx.save();
  ctx.setFillStyle(PAPER[layout.paper] ?? PAPER.white);
  ctx.fillRect(0, 0, width / s, height / s);
  ctx.restore();
  ctx.setFillStyle(INK);
  ctx.setStrokeStyle(INK);
  const u = (pt: number) => pt / s;
  const px = (pt: number) => `${round(pt / s)}px`;
  return { ctx, svg, u, px, host };
}

export function textWidth(ctx: SVGContext, text: string): number {
  return ctx.measureText(text).width;
}

export interface TextOpts {
  size: number;
  weight?: "normal" | "bold";
  style?: "normal" | "italic";
  align?: "left" | "center" | "right";
  color?: string;
  /** Font family; defaults to the text font (plus the Khmer fallback when the text contains Khmer). */
  family?: string;
}

/** Width of a text in points. */
export function measureText(pc: PageCanvas, text: string, opts: Omit<TextOpts, "align" | "color">): number {
  const { ctx, px } = pc;
  ctx.save();
  ctx.setFont(opts.family ?? textFontFamily(text), px(opts.size), opts.weight ?? "normal", opts.style ?? "normal");
  const w = textWidth(ctx, text);
  ctx.restore();
  return w / pc.u(1);
}

export function drawText(pc: PageCanvas, text: string, xPt: number, yPt: number, opts: TextOpts) {
  if (!text) return;
  const { ctx, u, px } = pc;
  ctx.save();
  ctx.setFont(opts.family ?? textFontFamily(text), px(opts.size), opts.weight ?? "normal", opts.style ?? "normal");
  ctx.setFillStyle(opts.color ?? INK);
  const w = opts.align && opts.align !== "left" ? textWidth(ctx, text) : 0;
  const x = u(xPt) - (opts.align === "center" ? w / 2 : opts.align === "right" ? w : 0);
  ctx.fillText(text, x, u(yPt));
  ctx.restore();
}

/** SMuFL glyphs used for page chrome and lead-sheet marks (Bravura). */
export const GLYPHS = {
  quarterNote: "\uECA5",
  segno: "\uE047",
  coda: "\uE048",
  fermata: "\uE4C0",
  /** repeat1Bar — the one-bar repeat (simile) sign. */
  repeat1Bar: "\uE500",
  /** repeat2Bars — the two-bar repeat sign. */
  repeat2Bars: "\uE501",
} as const;

/** Draw "♩ = 103" (Bravura note + text) at x; returns its width in points. */
export function drawMetronome(pc: PageCanvas, bpm: number, x: number, y: number, size: number, opts: { parens?: boolean; measureOnly?: boolean } = {}): number {
  const noteSize = size * 1.25;
  const open = opts.parens ? "(" : "";
  const rest = ` = ${bpm}${opts.parens ? ")" : ""}`;
  const wOpen = open ? measureText(pc, open, { size }) + size * 0.12 : 0;
  const wNote = measureText(pc, GLYPHS.quarterNote, { size: noteSize, family: MUSIC_FONT });
  const wRest = measureText(pc, rest, { size });
  if (!opts.measureOnly) {
    if (open) drawText(pc, open, x, y, { size });
    drawText(pc, GLYPHS.quarterNote, x + wOpen, y, { size: noteSize, family: MUSIC_FONT });
    drawText(pc, rest, x + wOpen + wNote, y, { size });
  }
  return wOpen + wNote + wRest;
}

function dottedLine(pc: PageCanvas, x1: number, x2: number, y: number) {
  if (x2 - x1 < 4) return;
  const { ctx, u } = pc;
  ctx.save();
  ctx.setLineWidth(u(0.7));
  ctx.setLineCap("round");
  ctx.setLineDash([u(0.1), u(2.2)]);
  ctx.beginPath();
  ctx.moveTo(u(x1), u(y));
  ctx.lineTo(u(x2), u(y));
  ctx.stroke();
  ctx.restore();
}

/** Measure / draw a header item "label: value" at scale k; returns its width. */
function headerItem(pc: PageCanvas, item: HeaderItem, x: number, y: number, k: number, valueSize: number, opts: { draw: boolean; weight?: "bold" | "normal" }): { width: number; valueX: number } {
  const S = LINE_HEADER_SIZES;
  let w = 0;
  if (item.label) {
    const label = `${item.label}:`;
    if (opts.draw) drawText(pc, label, x, y, { size: S.label * k, color: INK });
    w += measureText(pc, label, { size: S.label * k }) + 4 * k;
  }
  const valueX = x + w;
  if (opts.draw) drawText(pc, item.value, valueX, y, { size: valueSize * k, weight: opts.weight });
  w += measureText(pc, item.value, { size: valueSize * k, weight: opts.weight });
  return { width: w, valueX };
}

function tempoWidth(pc: PageCanvas, t: NonNullable<LineHeader["tempo"]>, x: number, y: number, k: number, draw: boolean): number {
  const size = LINE_HEADER_SIZES.value * k;
  let w = 0;
  if (t.text) {
    if (draw) drawText(pc, t.text, x, y, { size, style: "italic" });
    w += measureText(pc, t.text, { size, style: "italic" }) + (t.bpm ? 5 * k : 0);
  }
  if (t.bpm) w += drawMetronome(pc, t.bpm, x + w, y, size, { parens: true, measureOnly: !draw });
  return w;
}

/**
 * One-line header of a handwritten-style sheet: arranger + note, (♩ = bpm), title on a dotted leader,
 * singer at the right. Shrinks (to 60%) to stay on one line; with layout.headerLines = 2 the title gets
 * its own line under the others. Items never overlap: a too-long title shrinks to the room left.
 */
export function drawLineHeader(pc: PageCanvas, doc: SheetDocument, layout: SheetLayout) {
  const h = lineHeader(doc);
  const S = LINE_HEADER_SIZES;
  const fs = layout.fontScale;
  const { width, margin } = layout.page;
  const W = width - margin * 2;
  const right = margin + W;
  const two = layout.headerLines > 1;

  /** Widths of the line-1 parts at scale k (title included only on a single line). */
  const parts = (k: number) => {
    const left = h.left.map((i) => headerItem(pc, i, 0, 0, k, S.value, { draw: false }).width);
    const tempo = h.tempo ? tempoWidth(pc, h.tempo, 0, 0, k, false) : 0;
    const title = headerItem(pc, h.title, 0, 0, k, S.title, { draw: false, weight: "bold" }).width;
    const singer = h.right ? headerItem(pc, h.right, 0, 0, k, S.value, { draw: false }).width : 0;
    const gap = S.gap * k;
    const leftTotal = left.reduce((a, b) => a + b + gap, 0) + (h.tempo ? tempo + gap : 0);
    return { left, tempo, title, singer, gap, leftTotal };
  };
  const fits = (k: number) => {
    const p = parts(k);
    const line1 = p.leftTotal + (p.singer ? p.singer + p.gap : 0);
    return two ? line1 <= W : line1 + p.title + S.leaderMin * k <= W;
  };
  let k = fs;
  while (k > fs * 0.6 && !fits(k)) k -= fs * 0.05;
  const p = parts(k);
  const y1 = margin + 15 * fs;

  let x = margin;
  h.left.forEach((item, i) => {
    headerItem(pc, item, x, y1, k, S.value, { draw: true });
    x += p.left[i] + p.gap;
  });
  if (h.tempo) {
    tempoWidth(pc, h.tempo, x, y1, k, true);
    x += p.tempo + p.gap;
  }
  let singerX = right;
  if (h.right) {
    singerX = right - p.singer;
    headerItem(pc, h.right, singerX, y1, k, S.value, { draw: true });
  }

  // Title on a dotted leader: on line 1 between the left part and the singer, or alone on line 2.
  const titleY = two ? y1 + 20 * fs : y1;
  const start = two ? margin : x;
  const end = two ? right : singerX - p.gap;
  const room = Math.max(20, end - start);
  let tk = k;
  const titleW = (kk: number) => headerItem(pc, h.title, 0, 0, kk, S.title, { draw: false, weight: "bold" }).width;
  while (tk > 0.3 && titleW(tk) + 8 * tk > room) tk -= 0.05 * fs;
  const labelW = h.title.label ? measureText(pc, `${h.title.label}:`, { size: S.label * tk }) + 4 * tk : 0;
  dottedLine(pc, start + labelW, end, titleY + 2 * tk);
  const free = room - titleW(tk);
  headerItem(pc, h.title, start + Math.min(free * 0.08, 14 * tk), titleY, tk, S.title, { draw: true, weight: "bold" });
}

/** Title, composer/artist and tempo (lead sheet) or the info line (modern). */
export function drawHeader(pc: PageCanvas, doc: SheetDocument, layout: SheetLayout) {
  if (layout.header === "line") {
    drawLineHeader(pc, doc, layout);
    return;
  }
  drawCenteredHeader(pc, doc, layout);
}

function drawCenteredHeader(pc: PageCanvas, doc: SheetDocument, layout: SheetLayout) {
  const fs = layout.fontScale;
  const { width, margin } = layout.page;
  if (layout.style === "leadsheet") {
    let y = margin + 24 * fs;
    drawText(pc, doc.title, width / 2, y, { size: 24 * fs, align: "center" });
    const composer = doc.composer || doc.artist;
    if (composer) {
      y += 16 * fs;
      drawText(pc, composer, width - margin, y, { size: 10.5 * fs, style: "italic", align: "right" });
    }
    const tempo = tempoMark(doc);
    const mm = metronomeMark(doc);
    const tempoY = margin + layout.headerHeight - 4 * fs;
    if (tempo) {
      drawText(pc, tempo, margin + 4, tempoY, { size: 12 * fs, style: "italic" });
      // With the metronome mark on, "♩ = bpm" follows the tempo text.
      if (mm) drawMetronome(pc, mm.bpm, margin + 4 + measureText(pc, tempo, { size: 12 * fs, style: "italic" }) + 8 * fs, tempoY, 11 * fs, { parens: true });
    } else if (doc.bpm) {
      drawMetronome(pc, Math.round(doc.bpm), margin + 4, tempoY, 11 * fs);
    }
    return;
  }
  let y = margin + 22 * fs;
  drawText(pc, doc.title, width / 2, y, { size: 22 * fs, weight: "bold", align: "center" });
  const byline = [doc.artist, doc.composer && doc.composer !== doc.artist ? doc.composer : undefined].filter(Boolean).join(" · ");
  if (byline) {
    y += 18 * fs;
    drawText(pc, byline, width / 2, y, { size: 12 * fs, style: "italic", align: "center", color: MUTED });
  }
  const info = [
    doc.tempoText?.trim() || null,
    doc.key ? `Key: ${formatKey(doc.key)}` : null,
    doc.bpm ? `Tempo: ${Math.round(doc.bpm)} BPM` : null,
    `${doc.timeSignature.beats}/${doc.timeSignature.beatUnit}`,
    doc.transpose ? `Transposed ${doc.transpose > 0 ? "+" : ""}${doc.transpose}` : null,
  ]
    .filter(Boolean)
    .join("   ");
  drawText(pc, info, margin, margin + layout.headerHeight - 14 * fs, { size: 9.5 * fs, color: MUTED });
}

/** Page numbers and, on the last page, the credit line. */
export function drawFooter(pc: PageCanvas, layout: SheetLayout, pageNumber: number, doc?: SheetDocument) {
  const { width, height, margin } = layout.page;
  const total = layout.pages.length;
  const credit = pageNumber === total ? doc?.credit?.trim() : undefined;
  const y = height - margin + 6;
  if (layout.style === "leadsheet") {
    if (credit) drawText(pc, credit, width / 2, y, { size: 10, style: "italic", align: "center" });
    if (total > 1) drawText(pc, `${pageNumber} / ${total}`, width - margin, y, { size: 9, align: "right", color: MUTED });
    return;
  }
  if (credit) drawText(pc, credit, width / 2, y - 13, { size: 9.5, style: "italic", align: "center" });
  drawText(pc, `Page ${pageNumber} of ${total}`, width / 2, y, { size: 9, align: "center", color: MUTED });
}

export function drawEmptyMessage(pc: PageCanvas, layout: SheetLayout) {
  const { width, margin } = layout.page;
  drawText(pc, "This sheet has no bars yet.", width / 2, margin + layout.headerHeight + 40, { size: 12, align: "center", color: MUTED });
}

function round(n: number) {
  return Math.round(n * 100) / 100;
}

export function drawLine(pc: PageCanvas, x1: number, y1: number, x2: number, y2: number, width = 0.7) {
  const { ctx, u } = pc;
  ctx.save();
  ctx.setLineWidth(u(width));
  ctx.beginPath();
  ctx.moveTo(u(x1), u(y1));
  ctx.lineTo(u(x2), u(y2));
  ctx.stroke();
  ctx.restore();
}

export function drawCircle(pc: PageCanvas, cx: number, cy: number, r: number) {
  const { ctx, u } = pc;
  ctx.save();
  ctx.setLineWidth(u(0.9));
  ctx.beginPath();
  ctx.arc(u(cx), u(cy), u(r), 0, Math.PI * 2, false);
  ctx.stroke();
  ctx.restore();
}

export function drawRect(pc: PageCanvas, x: number, y: number, w: number, h: number) {
  const { ctx, u } = pc;
  ctx.save();
  ctx.setLineWidth(u(0.9));
  ctx.beginPath();
  ctx.rect(u(x), u(y), u(w), u(h));
  ctx.stroke();
  ctx.restore();
}

/** Order of navigation texts from the right end of a bar leftwards. */
const RIGHT_MARK_ORDER = ["dsAlCoda", "dcAlCoda", "dcAlFine", "dsAlFine", "ds", "dc", "fine"] as const;

export interface MarkRowOptions {
  bar: Bar;
  sectionLabel?: string;
  /** Left start and right end (points) of the bar's mark row, and its baseline. */
  x: number;
  right: number;
  y: number;
  fs: number;
  /** Music glyph scale (notation: the staff scale). */
  glyphScale: number;
  /** Draw a coda at this point (right aligned) instead of in the row. */
  codaInMargin?: { x: number; y: number };
}

/**
 * The road-map row above a bar (notation and chord charts): section label box, rehearsal circle, segno, coda and
 * small text on the left; To Coda, D.S./D.C. instructions and Fine on the right. Returns the left x after the marks.
 */
export function drawMarkRow(pc: PageCanvas, o: MarkRowOptions): number {
  const { fs, y } = o;
  const g = o.glyphScale;
  const marks = o.bar.marks ?? [];
  let x = o.x;
  if (o.sectionLabel) {
    const size = 9.5 * fs;
    const w = measureText(pc, o.sectionLabel, { size, weight: "bold" });
    drawRect(pc, x, y - size * 0.95, w + 6 * fs, size * 1.3);
    drawText(pc, o.sectionLabel, x + 3 * fs, y, { size, weight: "bold" });
    x += w + 12 * fs;
  }
  if (o.bar.rehearsal) {
    const size = 10 * fs;
    const text = o.bar.rehearsal;
    const w = measureText(pc, text, { size, weight: "bold" });
    const r = Math.max(w / 2 + 2.5 * fs, 7 * fs);
    drawCircle(pc, x + r, y - size * 0.35, r);
    drawText(pc, text, x + r, y, { size, weight: "bold", align: "center" });
    x += r * 2 + 6 * fs;
  }
  if (marks.includes("segno")) {
    drawText(pc, GLYPHS.segno, x, y + 1 * fs, { size: 26 * g, family: MUSIC_FONT });
    x += 16 * fs;
  }
  if (marks.includes("coda")) {
    if (o.codaInMargin) {
      drawText(pc, GLYPHS.coda, o.codaInMargin.x, o.codaInMargin.y, { size: 30 * g, family: MUSIC_FONT, align: "right" });
    } else {
      drawText(pc, GLYPHS.coda, x, y - 4 * fs, { size: 30 * g, family: MUSIC_FONT });
      x += 18 * fs;
    }
  }
  if (o.bar.text) {
    drawText(pc, o.bar.text, x, y, { size: 10 * fs, style: "italic" });
    x += measureText(pc, o.bar.text, { size: 10 * fs, style: "italic" }) + 6 * fs;
  }
  // Right side: navigation instructions at the end of the bar.
  let rx = o.right;
  if (marks.includes("toCoda")) {
    drawText(pc, GLYPHS.coda, rx, y - 3 * fs, { size: 22 * g, family: MUSIC_FONT, align: "right" });
    rx -= 15 * fs;
    drawText(pc, "To Coda", rx, y, { size: 9.5 * fs, style: "italic", align: "right" });
    rx -= measureText(pc, "To Coda", { size: 9.5 * fs, style: "italic" }) + 6 * fs;
  }
  for (const mark of RIGHT_MARK_ORDER) {
    const label = MARK_TEXT[mark];
    if (!marks.includes(mark) || !label) continue;
    const bold = mark === "fine";
    drawText(pc, label, rx, y, { size: 9.5 * fs, style: "italic", weight: bold ? "bold" : "normal", align: "right" });
    rx -= measureText(pc, label, { size: 9.5 * fs, style: "italic", weight: bold ? "bold" : "normal" }) + 6 * fs;
  }
  return x;
}
