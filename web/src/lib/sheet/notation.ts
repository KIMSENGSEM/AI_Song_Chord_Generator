/**
 * Lead-sheet notation renderer (VexFlow). One page of a SheetLayout → SVG.
 *
 * Audio analysis gives chords, not melody, so bars carry rhythm slashes (one per beat) with chord
 * symbols above; a bar without chords gets a whole-bar rest. No melody notes are invented.
 * Works in the browser (pass window.document after fonts load, see ensureBrowserFonts) and in Node
 * (pass a jsdom document; export.ts sets up text measurement).
 */
import {
  BarlineType,
  ChordSymbol,
  Formatter,
  Stave,
  StaveNote,
  Voice,
  type SVGContext,
} from "vexflow/bravura";
import { chordParts, keySignatureSpec } from "./chords";
import type { LayoutBar, LayoutSystem, SheetLayout } from "./layout";
import type { SheetDocument } from "./model";
import { createPageCanvas, drawEmptyMessage, drawFooter, drawHeader, drawText, MUTED, type PageCanvas } from "./render-common";

/** Units above the stave's top line inside a system (chord symbols + optional section label). */
const ABOVE = 34;
const SECTION_EXTRA = 16;

const SLASH_DURATION: Record<number, string> = { 2: "2s", 4: "4s", 8: "8s" };

/** Build a VexFlow chord symbol: root, accidental glyph, quality (minor "m" inline, the rest superscript), slash bass. */
export function buildChordSymbol(symbol: string, fontSizePx: number): ChordSymbol {
  const cs = new ChordSymbol();
  cs.setFontSize(`${fontSizePx}px`);
  const parts = chordParts(symbol);
  if (!parts) {
    cs.addText(symbol);
    return cs;
  }
  let q = parts.quality;
  const minor = q.startsWith("m") && !q.startsWith("maj") && !q.startsWith("mMaj");
  if (minor) q = q.slice(1);
  // One block for root + accidental (+ "m"): separate blocks get inter-block spacing ("D m").
  cs.addGlyphOrText(parts.root + parts.accidental + (minor ? "m" : ""));
  if (q) cs.addGlyphOrText(q, { symbolModifier: ChordSymbol.symbolModifiers.SUPERSCRIPT });
  if (parts.bass) {
    // Plain "/" reads better than the wide diagonal arrangement glyph.
    const acc = parts.bass[1] as "b" | "#" | undefined;
    cs.addText(`/${parts.bass[0]}${acc ? ChordSymbol.glyphs[acc] : ""}`);
  }
  cs.setKerning("auto");
  return cs;
}

function barlineType(kind: LayoutBar["endBarline"]): BarlineType {
  switch (kind) {
    case "double":
      return BarlineType.DOUBLE;
    case "end":
      return BarlineType.END;
    case "repeat-end":
      return BarlineType.REPEAT_END;
    default:
      return BarlineType.SINGLE;
  }
}

function barNotes(doc: SheetDocument, bar: LayoutBar, chordPx: number): { notes: StaveNote[]; soft: boolean } {
  const beats = doc.timeSignature.beats;
  if (bar.bar.chords.length === 0) {
    return { notes: [new StaveNote({ keys: ["d/5"], duration: "wr", alignCenter: true })], soft: true };
  }
  const duration = SLASH_DURATION[doc.timeSignature.beatUnit] ?? "4s";
  const notes = Array.from({ length: beats }, () => new StaveNote({ keys: ["b/4"], duration }));
  // Slashes stay stemless, as on a lead sheet.
  for (const n of notes) n.setStemStyle({ strokeStyle: "none", fillStyle: "none" }).setFlagStyle({ strokeStyle: "none", fillStyle: "none" });
  const byBeat = new Map<number, string[]>();
  for (const ch of [...bar.bar.chords].sort((a, b) => a.beat - b.beat)) {
    const idx = Math.min(beats - 1, Math.max(0, Math.floor(ch.beat) - 1));
    byBeat.set(idx, [...(byBeat.get(idx) ?? []), ch.symbol]);
  }
  for (const [idx, symbols] of byBeat) {
    // Two chords on one beat (fractional beats) are shown together rather than stacked.
    notes[idx].addModifier(buildChordSymbol(symbols.join(" "), chordPx), 0);
  }
  return { notes, soft: false };
}

function drawSystem(pc: PageCanvas, doc: SheetDocument, layout: SheetLayout, sys: LayoutSystem) {
  const { ctx, u } = pc;
  const fs = layout.fontScale;
  const chordPx = 19; // VexFlow units; scales with the page
  const staveTop = u(sys.y) + (sys.startsSection ? SECTION_EXTRA : 0);
  const keySpec = keySignatureSpec(doc.key);

  for (const bar of sys.bars) {
    // Stave y is the top of its "space above": VexFlow puts the first line 4 spaces lower.
    const stave = new Stave(u(bar.x), staveTop + ABOVE - 40, u(bar.width), { leftBar: true });
    if (bar.isFirstInSystem) {
      if (sys.showClef) stave.addClef("treble");
      if (sys.showKey) stave.addKeySignature(keySpec);
      if (sys.showTime) stave.addTimeSignature(`${doc.timeSignature.beats}/${doc.timeSignature.beatUnit}`);
      stave.setMeasure(bar.measure);
    }
    if (bar.repeatBegin) stave.setBegBarType(BarlineType.REPEAT_BEGIN);
    stave.setEndBarType(barlineType(bar.endBarline));
    if (bar.sectionLabel) stave.setSection(bar.sectionLabel, -SECTION_EXTRA - 8, 0, 13, true);
    stave.setContext(ctx).draw();

    const { notes, soft } = barNotes(doc, bar, chordPx);
    const voice = new Voice({ numBeats: doc.timeSignature.beats, beatValue: doc.timeSignature.beatUnit });
    if (soft) voice.setMode(Voice.Mode.SOFT);
    voice.addTickables(notes);
    const available = Math.max(10, stave.getNoteEndX() - stave.getNoteStartX() - 14);
    new Formatter().joinVoices([voice]).format([voice], available);
    voice.draw(ctx, stave);

    if (bar.repeatTimes && bar.repeatTimes > 2) {
      drawText(pc, `x${bar.repeatTimes}`, bar.x + bar.width - 2, sys.y + (sys.startsSection ? SECTION_EXTRA : 0) * layout.scale + 12, {
        size: 10 * fs,
        weight: "bold",
        align: "right",
      });
    }
    if (bar.bar.lyrics?.trim()) {
      const lyricY = (staveTop + ABOVE + 40 + 22) * layout.scale;
      drawText(pc, bar.bar.lyrics.trim(), bar.x + (bar.isFirstInSystem ? sys.prefixWidth : 0) + 6, lyricY, {
        size: 9.5 * fs,
        style: "italic",
        color: MUTED,
      });
    }
  }
}

/** Render one page of a NOTATION layout into an SVG element (owned by `document`). */
export function renderNotationPage(document: Document, doc: SheetDocument, layout: SheetLayout, pageIndex: number): SVGSVGElement {
  if (layout.kind !== "NOTATION") throw new Error("renderNotationPage needs a NOTATION layout");
  const page = layout.pages[pageIndex];
  if (!page) throw new RangeError(`Page ${pageIndex + 1} does not exist`);
  const pc = createPageCanvas(document, layout);
  if (page.hasHeader) drawHeader(pc, doc, layout);
  if (layout.totalBars === 0) drawEmptyMessage(pc, layout);
  for (const sys of page.systems) drawSystem(pc, doc, layout, sys);
  drawFooter(pc, layout, page.number);
  return pc.svg;
}

export type { SVGContext };
