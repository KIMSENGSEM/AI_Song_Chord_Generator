/**
 * Lead-sheet notation renderer (VexFlow). One page of a SheetLayout → SVG.
 *
 * Bars with a melody (and layout.showMelody) draw real notes: beams per beat group, ties, dots, rests,
 * accidentals against the key signature, articulations and lyric syllables. Bars without melody draw
 * rhythm slashes when the sheet has no melody at all (audio analysis gives chords only — no melody is
 * invented), or a whole-bar rest when other bars carry the melody (as on a printed lead sheet).
 * Chord symbols sit on one baseline per system, aligned to the note at (or interpolated to) their beat.
 * Repeats, volta brackets, segno/coda/D.S./Fine marks, rehearsal marks, small texts and measure numbers are
 * drawn from the layout. Works in the browser and in Node (export.ts supplies jsdom + text measurement).
 */
import {
  Articulation,
  BarlineType,
  Beam,
  Dot,
  Formatter,
  Accidental,
  ModifierPosition,
  Stave,
  StaveNote,
  StaveTie,
  Voice,
  type SVGContext,
} from "vexflow/bravura";
import { drawChordText } from "./chart";
import { keySignatureSpec } from "./chords";
import { CHORD_UNITS, NOTATION_ROWS, type LayoutBar, type LayoutSystem, type SheetLayout } from "./layout";
import { barQuarters, beamIndexGroups, melodyFit, noteQuarters, vexKey } from "./melody";
import type { MelodyNote, SheetDocument } from "./model";
import {
  createPageCanvas,
  drawEmptyMessage,
  drawFooter,
  drawHeader,
  drawText,
  GLYPHS,
  measureText,
  MUSIC_FONT,
  MUTED,
  type PageCanvas,
} from "./render-common";

const SLASH_DURATION: Record<number, string> = { 2: "2s", 4: "4s", 8: "8s" };
const VF_DURATION: Record<MelodyNote["duration"], string> = { "1": "w", "2": "h", "4": "q", "8": "8", "16": "16" };
const ARTICULATION: Record<NonNullable<MelodyNote["articulation"]>, string> = { accent: "a>", staccato: "a.", tenuto: "a-", fermata: "a@a" };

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

interface BarNotes {
  notes: StaveNote[];
  /** Start of each note in quarter notes from the bar start. */
  offsets: number[];
  /** Melody note per StaveNote (melody bars only). */
  source?: MelodyNote[];
  soft: boolean;
  /** Draw chords proportionally across the bar (whole-bar rest). */
  proportional: boolean;
  beams: Beam[];
}

function slashNotes(doc: SheetDocument): BarNotes {
  const beats = doc.timeSignature.beats;
  const duration = SLASH_DURATION[doc.timeSignature.beatUnit] ?? "4s";
  const notes = Array.from({ length: beats }, () => new StaveNote({ keys: ["b/4"], duration }));
  // Slashes stay stemless, as on a lead sheet.
  for (const n of notes) n.setStemStyle({ strokeStyle: "none", fillStyle: "none" }).setFlagStyle({ strokeStyle: "none", fillStyle: "none" });
  const q = 4 / doc.timeSignature.beatUnit;
  return { notes, offsets: notes.map((_, i) => i * q), soft: false, proportional: false, beams: [] };
}

function wholeRest(): BarNotes {
  return { notes: [new StaveNote({ keys: ["d/5"], duration: "wr", alignCenter: true })], offsets: [0], soft: true, proportional: true, beams: [] };
}

function melodyNotes(doc: SheetDocument, melody: MelodyNote[]): BarNotes {
  const notes: StaveNote[] = [];
  const offsets: number[] = [];
  let t = 0;
  const onlyWholeRest = melody.length === 1 && melody[0].pitch === null && melody[0].duration === "1";
  for (const m of melody) {
    const dots = m.dots ?? 0;
    let note: StaveNote;
    if (m.pitch === null) {
      const whole = m.duration === "1";
      note = new StaveNote({ keys: [whole ? "d/5" : "b/4"], duration: `${VF_DURATION[m.duration]}r`, dots, alignCenter: whole && onlyWholeRest });
    } else {
      note = new StaveNote({ keys: [vexKey(m.pitch)], duration: VF_DURATION[m.duration], dots, autoStem: true, clef: "treble" });
    }
    if (dots > 0) Dot.buildAndAttach([note], { all: true });
    notes.push(note);
    offsets.push(t);
    t += noteQuarters(m);
  }
  const fit = melodyFit(melody, doc.timeSignature);
  return { notes, offsets, source: melody, soft: !fit.ok, proportional: onlyWholeRest, beams: [] };
}

/** Chord x positions (drawing units) for one formatted bar. */
function chordPositions(doc: SheetDocument, bar: LayoutBar, stave: Stave, bn: BarNotes): { x: number; symbol: string }[] {
  const chords = [...bar.bar.chords].sort((a, b) => a.beat - b.beat);
  if (chords.length === 0) return [];
  const startX = stave.getNoteStartX() + 4;
  const endX = stave.getNoteEndX() - 6;
  const total = barQuarters(doc.timeSignature);
  const qPerBeat = 4 / doc.timeSignature.beatUnit;
  // Anchor points: each note's head x at its start offset, then the bar end.
  const anchors = bn.proportional
    ? [
        { t: 0, x: startX },
        { t: total, x: endX },
      ]
    : [...bn.notes.map((n, i) => ({ t: bn.offsets[i], x: n.getAbsoluteX() })), { t: Math.max(total, bn.offsets[bn.offsets.length - 1] + 0.01), x: endX }];
  const xAt = (q: number) => {
    for (let i = 0; i < anchors.length - 1; i++) {
      const a = anchors[i];
      const b = anchors[i + 1];
      if (q < b.t - 1e-6 || i === anchors.length - 2) {
        if (q <= a.t + 1e-6) return a.x;
        return a.x + ((Math.min(q, b.t) - a.t) / (b.t - a.t)) * (b.x - a.x);
      }
    }
    return anchors[0].x;
  };
  return chords.map((c) => ({ x: xAt((c.beat - 1) * qPerBeat) - 1, symbol: c.symbol }));
}

interface PendingTie {
  note: StaveNote;
  system: number;
}

interface SystemState {
  pendingTie?: PendingTie;
}

function drawSystem(pc: PageCanvas, doc: SheetDocument, layout: SheetLayout, sys: LayoutSystem, state: SystemState) {
  const { ctx, u } = pc;
  const fs = layout.fontScale;
  const scale = layout.scale;
  const lead = layout.style === "leadsheet";
  const keySpec = keySignatureSpec(doc.key);
  const chordPt = CHORD_UNITS[layout.style] * scale;
  const ts = doc.timeSignature;
  const chords: { x: number; symbol: string; bar: LayoutBar }[] = [];
  const lyrics: { x: number; text: string }[] = [];

  // A tie left open at the end of the previous system ends here as a half tie into the first note.
  if (state.pendingTie && state.pendingTie.system !== sys.index) {
    new StaveTie({ firstNote: state.pendingTie.note, firstIndexes: [0] }).setContext(ctx).draw();
  }

  for (const bar of sys.bars) {
    // Stave y is the top of its "space above": VexFlow puts the first line 4 spaces lower.
    const stave = new Stave(u(bar.x), u(sys.staffY) - 40, u(bar.width), { leftBar: true });
    if (bar.isFirstInSystem) {
      if (sys.showClef) stave.addClef("treble");
      if (sys.showKey) stave.addKeySignature(keySpec);
      if (sys.showTime) {
        const common = lead && ts.beatUnit === (ts.beats === 2 ? 2 : 4) && (ts.beats === 4 || ts.beats === 2);
        stave.addTimeSignature(common ? (ts.beats === 4 ? "C" : "C|") : `${ts.beats}/${ts.beatUnit}`);
      }
      if (!lead) stave.setMeasure(bar.measure);
    }
    if (bar.repeatBegin) stave.setBegBarType(BarlineType.REPEAT_BEGIN);
    stave.setEndBarType(barlineType(bar.endBarline));
    stave.setContext(ctx).draw();

    let bn: BarNotes;
    if (bar.showMelody && bar.bar.melody?.length) bn = melodyNotes(doc, bar.bar.melody);
    else if (layout.hasMelody || bar.bar.chords.length === 0) bn = wholeRest();
    else bn = slashNotes(doc);

    const voice = new Voice({ numBeats: ts.beats, beatValue: ts.beatUnit });
    if (bn.soft) voice.setMode(Voice.Mode.SOFT);
    voice.addTickables(bn.notes);
    if (bn.source) {
      Accidental.applyAccidentals([voice], keySpec);
      bn.beams = beamIndexGroups(bn.source, ts).map((g) => new Beam(g.map((i) => bn.notes[i]), true));
      bn.source.forEach((m, i) => {
        if (!m.articulation) return;
        const note = bn.notes[i];
        const art = new Articulation(ARTICULATION[m.articulation]);
        const above = m.articulation === "fermata" || note.getStemDirection() < 0 || m.pitch === null;
        art.setPosition(above ? ModifierPosition.ABOVE : ModifierPosition.BELOW);
        note.addModifier(art, 0);
      });
    }
    const available = Math.max(10, stave.getNoteEndX() - stave.getNoteStartX() - 14);
    new Formatter().joinVoices([voice]).format([voice], available);
    voice.draw(ctx, stave);
    for (const b of bn.beams) b.setContext(ctx).draw();

    // Ties: inside the system draw full ties; across systems half ties.
    if (bn.source) {
      bn.source.forEach((m, i) => {
        const note = bn.notes[i];
        if (m.pitch === null) return;
        if (state.pendingTie && state.pendingTie.system === sys.index) {
          new StaveTie({ firstNote: state.pendingTie.note, lastNote: note, firstIndexes: [0], lastIndexes: [0] }).setContext(ctx).draw();
        } else if (state.pendingTie) {
          new StaveTie({ lastNote: note, lastIndexes: [0] }).setContext(ctx).draw();
        }
        state.pendingTie = m.tie ? { note, system: sys.index } : undefined;
        if (m.lyric?.trim()) lyrics.push({ x: (note.getAbsoluteX() + note.getGlyphWidth() / 2) * scale, text: m.lyric.trim() });
      });
    } else if (state.pendingTie) {
      state.pendingTie = undefined; // a tie into a bar without melody has nowhere to go
    }

    for (const c of chordPositions(doc, bar, stave, bn)) chords.push({ x: c.x * scale, symbol: c.symbol, bar });

    if (bar.repeatTimes && bar.repeatTimes > 2) {
      drawText(pc, `×${bar.repeatTimes}`, bar.x + bar.width - 2, sys.staffY - 3 * fs, { size: 10 * fs, weight: "bold", align: "right" });
    }
    if (bar.bar.lyrics?.trim()) {
      drawText(pc, bar.bar.lyrics.trim(), bar.x + (bar.isFirstInSystem ? sys.prefixWidth : 0) + 6, sys.lyricY, { size: 9.5 * fs, style: "italic", color: MUTED });
    }
    drawBarMarks(pc, layout, sys, bar);
  }

  // Chords on one baseline; push right when a chord would collide with the previous one.
  let minX = -Infinity;
  for (const c of chords) {
    const x = Math.max(c.x, minX);
    const w = drawChordText(pc, c.symbol, x, sys.chordY, chordPt);
    minX = x + w + 5 * fs;
    if (c.bar.bar.marks?.includes("fermata") && c === chords.find((d) => d.bar === c.bar)) {
      drawText(pc, GLYPHS.fermata, x + w / 2, sys.chordY - chordPt * 0.95, { size: 28 * scale, family: MUSIC_FONT, align: "center" });
    }
  }
  for (const bar of sys.bars) {
    if (bar.bar.marks?.includes("fermata") && !chords.some((c) => c.bar === bar)) {
      drawText(pc, GLYPHS.fermata, bar.x + bar.width / 2, sys.chordY - 4 * fs, { size: 28 * scale, family: MUSIC_FONT, align: "center" });
    }
  }

  let lyricMin = -Infinity;
  for (const l of lyrics) {
    const size = 10.5 * fs;
    const w = measureText(pc, l.text, { size });
    const x = Math.max(l.x - w / 2, lyricMin);
    drawText(pc, l.text, x, sys.lyricY, { size });
    lyricMin = x + w + 3;
  }

  // Lead-sheet measure numbers: italic, at the start of every system but the first.
  if (lead && sys.showMeasureNumber && sys.bars.length) {
    drawText(pc, String(sys.bars[0].measure), sys.x - 1, sys.staffY - 5 * fs, { size: 9 * fs, style: "italic" });
  }
  drawVoltas(pc, layout, sys);
}

/** Volta brackets ("1.", "2.") over consecutive bars. */
function drawVoltas(pc: PageCanvas, layout: SheetLayout, sys: LayoutSystem) {
  if (sys.voltaY === undefined) return;
  const y = sys.voltaY;
  const hook = NOTATION_ROWS.volta * layout.scale * 0.75;
  const fs = layout.fontScale;
  for (const bar of sys.bars) {
    const v = bar.volta;
    if (!v) continue;
    const x1 = bar.x + (bar.isFirstInSystem ? sys.prefixWidth : 0) + (v.start ? 2 : 0);
    const x2 = bar.x + bar.width - (v.end ? 3 : 0);
    line(pc, x1, y, x2, y);
    if (v.start) {
      line(pc, x1, y, x1, y + hook);
      drawText(pc, v.label, x1 + 3, y + 9 * fs, { size: 9 * fs });
    }
    if (v.end && v.closed) line(pc, x2, y, x2, y + hook);
  }
}

function line(pc: PageCanvas, x1: number, y1: number, x2: number, y2: number, width = 0.7) {
  const { ctx, u } = pc;
  ctx.save();
  ctx.setLineWidth(u(width));
  ctx.beginPath();
  ctx.moveTo(u(x1), u(y1));
  ctx.lineTo(u(x2), u(y2));
  ctx.stroke();
  ctx.restore();
}

function circle(pc: PageCanvas, cx: number, cy: number, r: number) {
  const { ctx, u } = pc;
  ctx.save();
  ctx.setLineWidth(u(0.9));
  ctx.beginPath();
  ctx.arc(u(cx), u(cy), u(r), 0, Math.PI * 2, false);
  ctx.stroke();
  ctx.restore();
}

function rect(pc: PageCanvas, x: number, y: number, w: number, h: number) {
  const { ctx, u } = pc;
  ctx.save();
  ctx.setLineWidth(u(0.9));
  ctx.beginPath();
  ctx.rect(u(x), u(y), u(w), u(h));
  ctx.stroke();
  ctx.restore();
}

const RIGHT_MARKS: Partial<Record<NonNullable<LayoutBar["bar"]["marks"]>[number], string>> = {
  dsAlCoda: "D.S. al Coda",
  dcAlFine: "D.C. al Fine",
  dsAlFine: "D.S. al Fine",
  fine: "Fine",
};

/** Section label, rehearsal mark, segno/coda, small text (left) and navigation texts (right) above a bar. */
function drawBarMarks(pc: PageCanvas, layout: SheetLayout, sys: LayoutSystem, bar: LayoutBar) {
  if (sys.markY === undefined) return;
  const fs = layout.fontScale;
  const y = sys.markY;
  const marks = bar.bar.marks ?? [];
  let x = bar.isFirstInSystem ? bar.x + 2 : bar.x + 4;
  if (bar.repeatBegin) x += 4;
  if (bar.sectionLabel) {
    const size = 9.5 * fs;
    const w = measureText(pc, bar.sectionLabel, { size, weight: "bold" });
    rect(pc, x, y - size * 0.95, w + 6 * fs, size * 1.3);
    drawText(pc, bar.sectionLabel, x + 3 * fs, y, { size, weight: "bold" });
    x += w + 12 * fs;
  }
  if (bar.bar.rehearsal) {
    const size = 10 * fs;
    const text = bar.bar.rehearsal;
    const w = measureText(pc, text, { size, weight: "bold" });
    const r = Math.max(w / 2 + 2.5 * fs, 7 * fs);
    circle(pc, x + r, y - size * 0.35, r);
    drawText(pc, text, x + r, y, { size, weight: "bold", align: "center" });
    x += r * 2 + 6 * fs;
  }
  if (marks.includes("segno")) {
    drawText(pc, GLYPHS.segno, x, y + 1 * fs, { size: 26 * layout.scale, family: MUSIC_FONT });
    x += 16 * fs;
  }
  if (marks.includes("coda")) {
    drawText(pc, GLYPHS.coda, x, y - 4 * fs, { size: 30 * layout.scale, family: MUSIC_FONT });
    x += 18 * fs;
  }
  if (bar.bar.text) {
    drawText(pc, bar.bar.text, x, y, { size: 10 * fs, style: "italic" });
  }
  // Right side: navigation instructions at the end of the bar.
  const right = bar.x + bar.width - 3;
  let rx = right;
  if (marks.includes("toCoda")) {
    drawText(pc, GLYPHS.coda, rx, y - 3 * fs, { size: 22 * layout.scale, family: MUSIC_FONT, align: "right" });
    rx -= 15 * fs;
    drawText(pc, "To Coda", rx, y, { size: 9.5 * fs, style: "italic", align: "right" });
    rx -= measureText(pc, "To Coda", { size: 9.5 * fs, style: "italic" }) + 6 * fs;
  }
  for (const [mark, label] of Object.entries(RIGHT_MARKS)) {
    if (!marks.includes(mark as never) || !label) continue;
    const bold = mark === "fine";
    drawText(pc, label, rx, y, { size: 9.5 * fs, style: "italic", weight: bold ? "bold" : "normal", align: "right" });
    rx -= measureText(pc, label, { size: 9.5 * fs, style: "italic", weight: bold ? "bold" : "normal" }) + 6 * fs;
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
  const state: SystemState = {};
  for (const sys of page.systems) drawSystem(pc, doc, layout, sys, state);
  // A tie still open at the end of the page ends as a half tie at the right edge.
  if (state.pendingTie) new StaveTie({ firstNote: state.pendingTie.note, firstIndexes: [0] }).setContext(pc.ctx).draw();
  drawFooter(pc, layout, page.number, doc);
  return pc.svg;
}

export type { SVGContext };
