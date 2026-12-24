/**
 * Shared page chrome for both renderers (header, footer) and VexFlow SVG context setup.
 * Isomorphic: pass `window.document` in the browser or a jsdom document in Node.
 */
import { Renderer, type SVGContext } from "vexflow/bravura";
import { formatKey } from "./chords";
import type { SheetLayout } from "./layout";
import type { SheetDocument } from "./model";

export const TEXT_FONT = "Academico";
export const MUSIC_FONT = "Bravura";
export const INK = "#111111";
export const MUTED = "#555555";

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
  // White paper.
  ctx.save();
  ctx.setFillStyle("#ffffff");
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

export function drawText(
  pc: PageCanvas,
  text: string,
  xPt: number,
  yPt: number,
  opts: { size: number; weight?: "normal" | "bold"; style?: "normal" | "italic"; align?: "left" | "center" | "right"; color?: string; family?: string },
) {
  if (!text) return;
  const { ctx, u, px } = pc;
  ctx.save();
  ctx.setFont(opts.family ?? TEXT_FONT, px(opts.size), opts.weight ?? "normal", opts.style ?? "normal");
  ctx.setFillStyle(opts.color ?? INK);
  const w = opts.align && opts.align !== "left" ? textWidth(ctx, text) : 0;
  const x = u(xPt) - (opts.align === "center" ? w / 2 : opts.align === "right" ? w : 0);
  ctx.fillText(text, x, u(yPt));
  ctx.restore();
}

/** Title, artist and the info line (key, tempo, meter, transposition). */
export function drawHeader(pc: PageCanvas, doc: SheetDocument, layout: SheetLayout) {
  const fs = layout.fontScale;
  const { width, margin } = layout.page;
  let y = margin + 22 * fs;
  drawText(pc, doc.title, width / 2, y, { size: 22 * fs, weight: "bold", align: "center" });
  if (doc.artist) {
    y += 18 * fs;
    drawText(pc, doc.artist, width / 2, y, { size: 12 * fs, style: "italic", align: "center", color: MUTED });
  }
  const info = [
    doc.key ? `Key: ${formatKey(doc.key)}` : null,
    doc.bpm ? `Tempo: ${Math.round(doc.bpm)} BPM` : null,
    `${doc.timeSignature.beats}/${doc.timeSignature.beatUnit}`,
    doc.transpose ? `Transposed ${doc.transpose > 0 ? "+" : ""}${doc.transpose}` : null,
  ]
    .filter(Boolean)
    .join("   ");
  drawText(pc, info, margin, margin + layout.headerHeight - 14 * fs, { size: 9.5 * fs, color: MUTED });
}

export function drawFooter(pc: PageCanvas, layout: SheetLayout, pageNumber: number) {
  const { width, height, margin } = layout.page;
  drawText(pc, `Page ${pageNumber} of ${layout.pages.length}`, width / 2, height - margin + 6, { size: 9, align: "center", color: MUTED });
}

export function drawEmptyMessage(pc: PageCanvas, layout: SheetLayout) {
  const { width, margin } = layout.page;
  drawText(pc, "This sheet has no bars yet.", width / 2, margin + layout.headerHeight + 40, { size: 12, align: "center", color: MUTED });
}

function round(n: number) {
  return Math.round(n * 100) / 100;
}
