/**
 * Chord-only chart renderer: section headers, a bar grid with chord names placed by beat, repeat signs,
 * measure numbers and optional lyric lines. Drawn through VexFlow's SVGContext (same fonts and
 * text-to-path export as the notation renderer), no staves.
 */
import { chordParts, splitHoldSuffix } from "./chords";
import { beatX, CHART_MARK_ROW, type LayoutBar, type LayoutSystem, type SheetLayout } from "./layout";
import type { SheetDocument } from "./model";
import {
  createPageCanvas,
  drawEmptyMessage,
  drawFooter,
  drawHeader,
  drawLine,
  drawMarkRow,
  drawText,
  GLYPHS,
  measureText,
  MUSIC_FONT,
  MUTED,
  TEXT_FONT,
  textWidth,
  type PageCanvas,
} from "./render-common";

/** Bravura chord-symbol accidentals (SMuFL csymAccidentalFlat / csymAccidentalSharp). */
const GLYPH = { b: "", "#": "" } as const;

const ROW = 40;
const HEADER_ROW = 26;

/** Draw a chord at (x, baseline) and return its width in points. */
export function drawChordText(pc: PageCanvas, symbol: string, x: number, y: number, size: number): number {
  const hold = splitHoldSuffix(symbol);
  if (hold) {
    // Held chord "G •–": the chord, then the hold dash in plain weight.
    const w = drawChordText(pc, hold.chord, x, y, size);
    const gap = size * 0.3;
    drawText(pc, hold.suffix, x + w + gap, y, { size: size * 0.8 });
    return w + gap + measureText(pc, hold.suffix, { size: size * 0.8 });
  }
  const { ctx } = pc;
  const parts = chordParts(symbol);
  const pieces: { text: string; size: number; dy: number; family: string; weight: "bold" | "normal" }[] = [];
  const add = (text: string, s: number, dy = 0, family = TEXT_FONT, weight: "bold" | "normal" = "bold") =>
    text && pieces.push({ text, size: s, dy, family, weight });
  if (!parts) add(symbol, size);
  else {
    let q = parts.quality;
    const minor = q.startsWith("m") && !q.startsWith("maj") && !q.startsWith("mMaj");
    if (minor) q = q.slice(1);
    if (parts.accidental) {
      add(parts.root, size);
      add(GLYPH[parts.accidental], size * 0.85, -size * 0.12, MUSIC_FONT, "normal");
      if (minor) add("m", size);
    } else {
      add(parts.root + (minor ? "m" : ""), size);
    }
    // Superscript quality; alterations use accidental glyphs.
    for (const seg of q.split(/([b#])(?=\d)/)) {
      if (!seg) continue;
      if (seg === "b" || seg === "#") add(GLYPH[seg], size * 0.58, -size * 0.4, MUSIC_FONT, "normal");
      else add(seg, size * 0.66, -size * 0.36, TEXT_FONT, "normal");
    }
    if (parts.bass) {
      add("/", size);
      add(parts.bass[0], size);
      if (parts.bass[1]) add(GLYPH[parts.bass[1] as "b" | "#"], size * 0.85, -size * 0.12, MUSIC_FONT, "normal");
    }
  }
  let cx = x;
  for (const p of pieces) {
    ctx.save();
    ctx.setFont(p.family, pc.px(p.size), p.weight, "normal");
    const w = textWidth(ctx, p.text) / pc.u(1);
    ctx.restore();
    const gap = p.family === MUSIC_FONT ? size * 0.05 : 0;
    drawText(pc, p.text, cx + gap, y + p.dy, { size: p.size, weight: p.weight, family: p.family });
    cx += w + gap * 2;
  }
  return cx - x;
}

function vline(pc: PageCanvas, x: number, y1: number, y2: number, width: number) {
  const { ctx, u } = pc;
  ctx.save();
  ctx.setLineWidth(u(width));
  ctx.beginPath();
  ctx.moveTo(u(x), u(y1));
  ctx.lineTo(u(x), u(y2));
  ctx.stroke();
  ctx.restore();
}

function dots(pc: PageCanvas, x: number, top: number, bottom: number) {
  const { ctx, u } = pc;
  const mid = (top + bottom) / 2;
  for (const y of [mid - 5, mid + 5]) {
    ctx.beginPath();
    ctx.arc(u(x), u(y), u(1.9), 0, Math.PI * 2, false);
    ctx.fill();
  }
}

function drawBarline(pc: PageCanvas, kind: LayoutBar["endBarline"] | "start" | "repeat-begin", x: number, top: number, bottom: number) {
  switch (kind) {
    case "double":
      vline(pc, x - 3, top, bottom, 0.8);
      vline(pc, x, top, bottom, 0.8);
      break;
    case "end":
      vline(pc, x - 4.5, top, bottom, 0.8);
      vline(pc, x - 1.2, top, bottom, 2.6);
      break;
    case "repeat-end":
      dots(pc, x - 9, top, bottom);
      vline(pc, x - 4.5, top, bottom, 0.8);
      vline(pc, x - 1.2, top, bottom, 2.6);
      break;
    case "repeat-begin":
      vline(pc, x + 1.2, top, bottom, 2.6);
      vline(pc, x + 4.5, top, bottom, 0.8);
      dots(pc, x + 9, top, bottom);
      break;
    default:
      vline(pc, x, top, bottom, 0.8);
  }
}

function drawSystem(pc: PageCanvas, doc: SheetDocument, layout: SheetLayout, sys: LayoutSystem) {
  const fs = layout.fontScale;
  let top = sys.y;
  if (sys.startsSection) {
    const first = sys.bars[0];
    const section = doc.sections[first.sectionIndex];
    const label = section.label.toUpperCase();
    const size = 10.5 * fs;
    pc.ctx.save();
    pc.ctx.setFont(TEXT_FONT, pc.px(size), "bold", "normal");
    const w = textWidth(pc.ctx, label);
    pc.ctx.restore();
    pc.ctx.save();
    pc.ctx.setFillStyle("#111111");
    pc.ctx.fillRect(pc.u(sys.x), pc.u(top + 3 * fs), pc.u(w + 12 * fs), pc.u(16 * fs));
    pc.ctx.restore();
    drawText(pc, label, sys.x + 6 * fs, top + 15 * fs, { size, weight: "bold", color: "#ffffff" });
    if (section.repeat > 1) drawText(pc, `x${section.repeat}`, sys.x + w + 18 * fs, top + 15 * fs, { size, weight: "bold" });
    top += HEADER_ROW * fs;
  }
  if (sys.hasMarkRow) {
    drawChartMarks(pc, layout, sys);
    top += CHART_MARK_ROW * fs;
  }
  const rowTop = top + 4 * fs;
  const rowBottom = top + ROW * fs - 6 * fs;
  const baseline = rowBottom - 10 * fs;
  const chordSize = 15 * fs;

  sys.bars.forEach((bar) => {
    if (bar.isFirstInSystem) {
      drawBarline(pc, bar.repeatBegin ? "repeat-begin" : "start", bar.x, rowTop, rowBottom);
      drawText(pc, String(bar.measure), bar.x, rowTop - 2, { size: 7 * fs, color: MUTED });
    } else if (bar.repeatBegin) {
      drawBarline(pc, "repeat-begin", bar.x, rowTop, rowBottom);
    }
    drawBarline(pc, bar.endBarline, bar.x + bar.width, rowTop, rowBottom);

    const pad = (bar.repeatBegin ? 16 : 8) * fs;
    if (bar.repeatTimes && bar.repeatTimes > 2) {
      drawText(pc, `×${bar.repeatTimes}`, bar.x + bar.width - 12 * fs, rowTop - 2, { size: 8 * fs, weight: "bold", align: "right" });
    }
    if (bar.simile2 === "first") {
      // Two-bar repeat: the sign sits on the barline between the two bars (mid-bar when the pair breaks).
      const next = sys.bars[sys.bars.indexOf(bar) + 1];
      const cx = next?.simile2 === "second" ? next.x : bar.x + bar.width / 2;
      drawText(pc, GLYPHS.repeat2Bars, cx, (rowTop + rowBottom) / 2, { size: 30 * fs, family: MUSIC_FONT, align: "center" });
    }
    const chords = [...bar.bar.chords].sort((a, b) => a.beat - b.beat);
    if (chords.length === 0 && bar.simile2) {
      // nothing: the two-bar sign covers both bars
    } else if (chords.length === 0) {
      // A simile bar shows "%" (repeat the previous bar); an empty bar a light dash.
      if (bar.bar.simile) drawText(pc, "%", bar.x + bar.width / 2, baseline, { size: chordSize, weight: "bold", align: "center" });
      else drawText(pc, "–", bar.x + bar.width / 2, baseline, { size: chordSize, align: "center", color: "#aaaaaa" });
    }
    let minX = bar.x + pad;
    for (const ch of chords) {
      const x = Math.max(minX, beatX(bar, ch.beat, layout.beatsPerBar, pad));
      const w = drawChordText(pc, ch.symbol, x, baseline, chordSize);
      minX = x + w + 6 * fs;
    }
    if (bar.bar.simile && chords.length > 0) {
      // Chords over a repeated bar: the "%" goes at the right end of the bar, clear of the chords.
      const size = chordSize * 0.8;
      const x = Math.max(minX, bar.x + bar.width - 8 * fs - measureText(pc, "%", { size }));
      drawText(pc, "%", x, baseline, { size, color: MUTED });
    }
    const cue = bar.bar.cue?.trim();
    if (cue && sys.cueY !== undefined) drawText(pc, cue, bar.x + pad, sys.cueY, { size: 8.5 * fs });
    if (bar.bar.lyrics?.trim()) {
      const ly = rowBottom + 13 * fs + (sys.hasCues ? 13 * fs : 0);
      drawText(pc, bar.bar.lyrics.trim(), bar.x + pad, ly, { size: 9.5 * fs, style: "italic", color: MUTED });
    }
  });
}

/** Voltas (1./2. brackets) and road-map marks in the row above the chords. */
function drawChartMarks(pc: PageCanvas, layout: SheetLayout, sys: LayoutSystem) {
  const fs = layout.fontScale;
  const glyphScale = 0.62 * fs;
  for (const bar of sys.bars) {
    const v = bar.volta;
    let x = bar.x + (bar.repeatBegin ? 12 : 4) * fs;
    let right = bar.x + bar.width - 4 * fs;
    if (v && sys.voltaY !== undefined) {
      const y = sys.voltaY;
      // Leave the measure number at the start of a system clear of the hook.
      const x1 = bar.x + (v.start ? (bar.isFirstInSystem ? 10 * fs : 2) : 0);
      const x2 = bar.x + bar.width - (v.end ? 3 : 0);
      const hook = (CHART_MARK_ROW - 2) * fs;
      drawLine(pc, x1, y, x2, y);
      if (v.start) {
        drawLine(pc, x1, y, x1, y + hook);
        drawText(pc, v.label, x1 + 3, y + 10 * fs, { size: 9 * fs });
        x = Math.max(x, x1 + 3 + measureText(pc, v.label, { size: 9 * fs }) + 6 * fs);
      }
      if (v.end && v.closed) {
        drawLine(pc, x2, y, x2, y + hook);
        right = x2 - 4 * fs;
      }
    }
    if (sys.markY === undefined) continue;
    const after = drawMarkRow(pc, { bar: bar.bar, x, right, y: sys.markY, fs, glyphScale });
    if (bar.bar.marks?.includes("fermata")) {
      // Over the bar's first chord, left of any right-hand instruction.
      drawText(pc, GLYPHS.fermata, after + 16 * fs, sys.markY + 3 * fs, { size: 36 * glyphScale, family: MUSIC_FONT, align: "center" });
    }
  }
}

/** Render one page of a CHORD_ONLY layout into an SVG element (owned by `document`). */
export function renderChartPage(document: Document, doc: SheetDocument, layout: SheetLayout, pageIndex: number): SVGSVGElement {
  if (layout.kind !== "CHORD_ONLY") throw new Error("renderChartPage needs a CHORD_ONLY layout");
  const page = layout.pages[pageIndex];
  if (!page) throw new RangeError(`Page ${pageIndex + 1} does not exist`);
  const pc = createPageCanvas(document, layout);
  if (page.hasHeader) drawHeader(pc, doc, layout);
  if (layout.totalBars === 0) drawEmptyMessage(pc, layout);
  for (const sys of page.systems) drawSystem(pc, doc, layout, sys);
  drawFooter(pc, layout, page.number, doc);
  return pc.svg;
}
