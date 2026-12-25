/**
 * Symbol guide page (legend) appended after the sheet pages on request: every symbol with its glyph, English
 * name and Khmer meaning, plus the keyboard reminders. Same page size/paper as the sheet; Khmer goes through
 * the normal text pipeline (Battambang fallback), music glyphs through Bravura. Isomorphic.
 */
import type { SheetLayout } from "./layout";
import { createPageCanvas, drawLine, drawText, measureText, MUSIC_FONT, MUTED, type PageCanvas } from "./render-common";
import { KEYBOARD_REMINDERS, SMUFL, SYMBOL_GROUPS, SYMBOL_GUIDE_TITLE, type GlyphPart } from "./symbols";

type Line = { kind: "heading"; text: string } | { kind: "row"; glyph: GlyphPart[]; name: string; khmer: string } | { kind: "reminder"; term: string; khmer: string };

const H = { heading: 24, row: 19, reminder: 16 } as const;

function lines(): Line[] {
  const out: Line[] = [];
  SYMBOL_GROUPS.forEach((g, i) => {
    out.push({ kind: "heading", text: `${i + 1}. ${g.title} – ${g.khmerTitle}` });
    for (const e of g.entries) out.push({ kind: "row", glyph: e.glyph, name: e.name, khmer: e.khmer });
  });
  out.push({ kind: "heading", text: `${SYMBOL_GUIDE_TITLE.reminders} – ${SYMBOL_GUIDE_TITLE.remindersKm}` });
  for (const r of KEYBOARD_REMINDERS) out.push({ kind: "reminder", term: r.term, khmer: r.khmer });
  return out;
}

/** Size (pt) and baseline shift (pt, + = down) per music glyph so each sits centred on the text line. */
const GLYPH_FMT: Record<string, { size: number; dy: number }> = {
  [SMUFL.repeatLeft]: { size: 12, dy: 2 },
  [SMUFL.repeatRight]: { size: 12, dy: 2 },
  [SMUFL.segno]: { size: 16, dy: 1 },
  [SMUFL.coda]: { size: 15, dy: 0 },
  [SMUFL.fermata]: { size: 20, dy: 0 },
  [SMUFL.restQuarter]: { size: 20, dy: -4 },
};
const DEFAULT_FMT = { size: 20, dy: -4 };
const GLYPH_COL = 80;

/** Draw a symbol picture centred at cx on baseline y, at most `max` wide. */
function drawGlyph(pc: PageCanvas, parts: GlyphPart[], cx: number, y: number, max: number) {
  let size = 11;
  const width = (p: GlyphPart, textSize: number) =>
    "music" in p
      ? measureText(pc, p.music, { size: (GLYPH_FMT[p.music] ?? DEFAULT_FMT).size, family: MUSIC_FONT })
      : "tie" in p
        ? 16
        : measureText(pc, p.text, { size: textSize, style: p.italic ? "italic" : "normal", weight: p.bold ? "bold" : "normal" });
  let total = parts.reduce((w, p) => w + width(p, size), 0);
  if (total > max) {
    size = Math.max(6, (size * max) / total);
    total = parts.reduce((w, p) => w + width(p, size), 0);
  }
  let x = cx - total / 2;
  for (const p of parts) {
    if ("music" in p) {
      const f = GLYPH_FMT[p.music] ?? DEFAULT_FMT;
      drawText(pc, p.music, x, y + f.dy, { size: f.size, family: MUSIC_FONT });
    } else if ("tie" in p) {
      const { ctx, u } = pc;
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(u(x + 1), u(y - 7));
      ctx.quadraticCurveTo(u(x + 8), u(y), u(x + 15), u(y - 7));
      ctx.quadraticCurveTo(u(x + 8), u(y - 3), u(x + 1), u(y - 7));
      ctx.fill();
      ctx.restore();
    } else drawText(pc, p.text, x, y, { size, style: p.italic ? "italic" : "normal", weight: p.bold ? "bold" : "normal" });
    x += width(p, size);
  }
}

/** Render the symbol guide as one page (two columns in landscape, or when one column would overflow). */
export function renderSymbolGuidePage(document: Document, layout: SheetLayout): SVGSVGElement {
  const pc = createPageCanvas(document, layout);
  const { width, height, margin } = layout.page;
  drawText(pc, `${SYMBOL_GUIDE_TITLE.en} / ${SYMBOL_GUIDE_TITLE.km}`, width / 2, margin + 18, { size: 18, weight: "bold", align: "center" });
  const top = margin + 40;
  const bottom = height - margin;
  const all = lines();
  const total = all.reduce((h, l) => h + H[l.kind], 0);
  const columns = total > bottom - top ? 2 : 1;
  const gap = 24;
  const colW = (width - margin * 2 - gap * (columns - 1)) / columns;
  let col = 0;
  let y = top;
  for (const l of all) {
    const h = H[l.kind];
    // Keep a heading with its first row.
    const need = l.kind === "heading" ? h + H.row : h;
    if (y + need > bottom && col < columns - 1) {
      col++;
      y = top;
    }
    const x = margin + col * (colW + gap);
    y += h;
    if (l.kind === "heading") {
      drawText(pc, l.text, x, y - 6, { size: 11, weight: "bold" });
      drawLine(pc, x, y - 2, x + colW, y - 2, 0.5);
    } else if (l.kind === "row") {
      drawGlyph(pc, l.glyph, x + GLYPH_COL / 2, y - 5, GLYPH_COL - 6);
      drawText(pc, l.name, x + GLYPH_COL + 4, y - 5, { size: 10, weight: "bold" });
      const nameW = Math.max(118, measureText(pc, l.name, { size: 10, weight: "bold" }) + 10);
      const kx = x + GLYPH_COL + 4 + nameW;
      const room = x + colW - kx;
      const kw = measureText(pc, l.khmer, { size: 10 });
      drawText(pc, l.khmer, kx, y - 5, { size: kw > room ? Math.max(6, (10 * room) / kw) : 10 });
    } else {
      drawText(pc, `${l.term} =`, x + 12, y - 4, { size: 10, weight: "bold" });
      drawText(pc, l.khmer, x + 62, y - 4, { size: 10 });
    }
  }
  drawText(pc, "AI Song Chord Generator", width - margin, height - margin + 6, { size: 8, align: "right", color: MUTED });
  return pc.svg;
}
