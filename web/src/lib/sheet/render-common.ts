/**
 * Shared page chrome for both renderers (header, footer, paper) and VexFlow SVG context setup.
 * Isomorphic: pass `window.document` in the browser or a jsdom document in Node.
 */
import { Renderer, type SVGContext } from "vexflow/bravura";
import { formatKey } from "./chords";
import { tempoMark, type SheetLayout } from "./layout";
import type { SheetDocument } from "./model";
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
} as const;

/** Title, composer/artist and tempo (lead sheet) or the info line (modern). */
export function drawHeader(pc: PageCanvas, doc: SheetDocument, layout: SheetLayout) {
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
    const tempoY = margin + layout.headerHeight - 4 * fs;
    if (tempo) drawText(pc, tempo, margin + 4, tempoY, { size: 12 * fs, style: "italic" });
    else if (doc.bpm) {
      drawText(pc, GLYPHS.quarterNote, margin + 4, tempoY, { size: 14 * fs, family: MUSIC_FONT });
      drawText(pc, `= ${Math.round(doc.bpm)}`, margin + 4 + 9 * fs, tempoY, { size: 11 * fs });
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
