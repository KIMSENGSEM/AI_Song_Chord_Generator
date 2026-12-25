/**
 * Handwritten band-sheet support: chord-token repairs, cue / tempo parsing, glyph geometry around
 * staves, bar tidying, annotations → bars, header fields. Synthetic inputs only.
 */
import { describe, expect, it } from "vitest";
import { sheetDocumentSchema } from "@/lib/sheet/model";
import { parseCue, parseTempoMark, repairHandwrittenChord, stripPhoneNumbers } from "./chords";
import {
  chordBandTokens,
  clusterGlyphs,
  connectedComponents,
  eraseThinStrokes,
  isStraightBracket,
  removeStaffLines,
  staffBands,
  type Component,
} from "./glyphs";
import { detectLineHeader, mergeStaffReading, redactContact } from "./recognize";
import { detectStaves, type Bitmap } from "./staff";
import { layoutPage, recognitionToSheet, tidyStaffBars } from "./to-sheet";
import type { Annotation, OcrLine, OcrWord, RecognitionPage, RecognizedChord, Staff } from "./types";

// ───────────────────────── helpers ─────────────────────────

function blank(width: number, height: number): Bitmap {
  return { width, height, data: new Uint8Array(width * height) };
}
function rect(bm: Bitmap, x0: number, y0: number, x1: number, y1: number) {
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) bm.data[y * bm.width + x] = 1;
}
function hline(bm: Bitmap, y: number, x0: number, x1: number, t = 2) {
  rect(bm, x0, y, x1, y + t);
}
function vline(bm: Bitmap, x: number, y0: number, y1: number, t = 2) {
  rect(bm, x, y0, x + t, y1 + 1);
}
function blob(bm: Bitmap, cx: number, cy: number, rx: number, ry: number) {
  for (let y = cy - ry; y <= cy + ry; y++)
    for (let x = cx - rx; x <= cx + rx; x++) if (((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2 <= 1) bm.data[y * bm.width + x] = 1;
}
function staffAt(top: number, sp = 14, left = 40, right = 1960, barLines: number[] = []): Staff {
  return { top, bottom: top + 4 * sp, left, right, lineYs: [0, 1, 2, 3, 4].map((i) => top + i * sp), spacing: sp, barLines };
}
function drawStaff(bm: Bitmap, s: Staff) {
  for (const y of s.lineYs) hline(bm, Math.round(y), s.left, s.right);
}
let n = 0;
function chord(normalized: string, x: number, y: number, confidence = 0.9, w = 30): RecognizedChord {
  return { id: `c${++n}`, symbol: normalized, normalized, bbox: { x0: x, y0: y, x1: x + w, y1: y + 30 }, confidence };
}
function mark(kind: Annotation["kind"], x: number, y: number, text?: string, w = 60): Annotation {
  return { id: `a${++n}`, kind, bbox: { x0: x, y0: y, x1: x + w, y1: y + 24 }, confidence: 0.8, ...(text ? { text } : {}) };
}
function page(p: Partial<RecognitionPage>): RecognitionPage {
  return { pageNumber: 1, width: 2000, height: 1200, source: "ocr", staves: [], chords: [], lines: [], ...p };
}
function word(text: string, x: number, y: number, confidence = 0.9, h = 24): OcrWord {
  return { text, bbox: { x0: x, y0: y, x1: x + Math.max(12, text.length * 14), y1: y + h }, confidence };
}
function lineOf(words: OcrWord[], kind: OcrLine["kind"] = "lyrics"): OcrLine {
  return {
    kind,
    text: words.map((w) => w.text).join(" "),
    words,
    bbox: { x0: Math.min(...words.map((w) => w.bbox.x0)), y0: Math.min(...words.map((w) => w.bbox.y0)), x1: Math.max(...words.map((w) => w.bbox.x1)), y1: Math.max(...words.map((w) => w.bbox.y1)) },
  };
}
const comp = (x0: number, y0: number, x1: number, y1: number, extra: Partial<Component> = {}): Component => ({
  x0,
  y0,
  x1,
  y1,
  area: (x1 - x0) * (y1 - y0),
  touchesBottom: false,
  touchesTop: false,
  ...extra,
});

// ───────────────────────── token repairs ─────────────────────────

describe("repairHandwrittenChord", () => {
  it.each([
    ["G", "G"],
    ["6", "G"],
    ["67", "G7"],
    ["Go", "G"],
    ["G0", "G"],
    ["G.-", "G"],
    ["G•–", "G"],
    ["Bt", "B7"],
    ["BZ", "B7"],
    ["87", "B7"],
    ["B1", "B7"],
    ["D1", "D7"],
    ["Dz", "D7"],
    ["07", "D7"],
    ["Ern", "Em"],
    ["En", "Em"],
    ["Eni", "Em"],
    ["Em7", "Em7"],
    ["c", "C"],
    ["A7", "A7"],
    ["F#m", "F#m"],
    ["Ga", "G"],
  ])("%s → %s", (raw, want) => {
    expect(repairHandwrittenChord(raw)).toBe(want);
  });

  it.each(["%", "0/0", "o/o", "°/o", "/."])("reads %s as a repeat sign", (raw) => {
    expect(repairHandwrittenChord(raw)).toBe("%");
  });

  it.each(["", "7", "77", "Q", "mm", "+", "XYZ", "Hello"])("rejects %s", (raw) => {
    expect(repairHandwrittenChord(raw)).toBeNull();
  });
});

describe("parseCue", () => {
  it.each([
    ["OR+VIO", "OR+VIO"],
    ["ORVIO", "OR+VIO"],
    ["OR+VO", "OR+VIO"],
    ["OR+V10", "OR+VIO"],
    ["VI", "VIO"],
    ["VIO", "VIO"],
    ["BASS", "BASS"],
    ["bass", "BASS"],
    ["BA5S", "BASS"],
    ["GT+SAX", "GT+SAX"],
  ])("%s → %s", (raw, want) => {
    expect(parseCue(raw)).toBe(want);
  });

  it.each(["", "A", "7", "Z", "HELLO", "QQQ", "ABCDEFGH"])("rejects %s", (raw) => {
    expect(parseCue(raw)).toBeNull();
  });
});

describe("parseTempoMark", () => {
  it.each([
    ["(♩ = 103)", 103],
    ["(J =103)", 103],
    ["J=96", 96],
    ["= 120)", 120],
  ])("%s → %d", (raw, want) => {
    expect(parseTempoMark(raw)).toBe(want);
  });
  it.each(["=10%)", "= 999", "103", "Tempo"])("ignores %s", (raw) => {
    expect(parseTempoMark(raw)).toBeNull();
  });
});

describe("stripPhoneNumbers", () => {
  it("removes contact numbers but keeps names and short numbers", () => {
    expect(stripPhoneNumbers("Sok Dara Tel: 099 123 456")).toBe("Sok Dara");
    expect(stripPhoneNumbers("Call 010-222-333 now")).toBe("Call now");
    expect(stripPhoneNumbers("Song 2")).toBe("Song 2");
  });
});

// ───────────────────────── glyph geometry ─────────────────────────

describe("removeStaffLines", () => {
  it("erases the lines but keeps a stroke crossing them", () => {
    const bm = blank(300, 200);
    const s = staffAt(60, 14, 10, 290);
    drawStaff(bm, s);
    vline(bm, 150, 40, 130, 3); // crosses every line
    const out = removeStaffLines(bm, [s]);
    expect(out.data[60 * 300 + 50]).toBe(0); // line pixel away from the stroke
    expect(out.data[60 * 300 + 151]).toBe(1); // stroke pixel on a line row
    expect(bm.data[60 * 300 + 50]).toBe(1); // input untouched
  });
});

describe("connectedComponents / clusterGlyphs", () => {
  it("finds components and flags ones cut by the region edge", () => {
    const bm = blank(200, 100);
    rect(bm, 10, 10, 20, 40);
    rect(bm, 50, 60, 60, 100);
    const comps = connectedComponents(bm, { x0: 0, y0: 0, x1: 199, y1: 80 });
    expect(comps).toHaveLength(2);
    const cut = comps.find((c) => c.x0 === 50)!;
    expect(cut.touchesBottom).toBe(true);
    expect(comps.find((c) => c.x0 === 10)!.touchesBottom).toBe(false);
  });

  it("groups letters of one chord and separates chords", () => {
    const D = comp(100, 10, 120, 40);
    const seven = comp(124, 10, 140, 40);
    const G = comp(260, 10, 282, 40);
    const tokens = clusterGlyphs([G, seven, D], 30);
    expect(tokens.map((t) => [t.x0, t.x1])).toEqual([
      [100, 140],
      [260, 282],
    ]);
  });
});

describe("chordBandTokens", () => {
  const s = staffAt(200);
  it("drops stems reaching into the stave, flat ties, and specks", () => {
    const comps = [
      comp(100, 150, 125, 180), // letter
      comp(130, 150, 150, 180), // letter (same token)
      comp(300, 160, 304, 214, { touchesBottom: true }), // stem
      comp(400, 170, 500, 178), // tie / dash
      comp(600, 175, 604, 179), // dot
      comp(700, 150, 725, 182), // letter
    ];
    const { tokens } = chordBandTokens(comps, s);
    expect(tokens.map((t) => t.x0)).toEqual([100, 700]);
  });

  it("reports straight volta brackets", () => {
    const bm = blank(1200, 400);
    hline(bm, 120, 300, 900, 2);
    vline(bm, 300, 120, 150, 2);
    const comps = connectedComponents(bm, { x0: 0, y0: 0, x1: 1199, y1: 214 });
    expect(isStraightBracket(bm, comps[0], 14)).toBe(true);
    const { brackets, tokens } = chordBandTokens(comps, s, bm);
    expect(brackets).toHaveLength(1);
    expect(tokens).toHaveLength(0);
  });
});

describe("eraseThinStrokes", () => {
  it("cuts a tie that glues two letters together and keeps the letters", () => {
    const s = staffAt(200);
    const bm = blank(600, 300);
    rect(bm, 100, 120, 125, 160); // letter 1 (solid)
    rect(bm, 300, 120, 325, 160); // letter 2
    // thin curved tie joining them
    for (let x = 125; x < 300; x++) hline(bm, 155 - Math.round(25 * Math.sin((Math.PI * (x - 125)) / 175)), x, x + 1, 2);
    const comps = connectedComponents(bm, { x0: 0, y0: 0, x1: 599, y1: 214 });
    expect(comps).toHaveLength(1);
    const out = eraseThinStrokes(bm, comps, s);
    const after = connectedComponents(out, { x0: 0, y0: 0, x1: 599, y1: 214 });
    expect(after.map((c) => c.x0).sort((a, b) => a - b)).toEqual([100, 300]);
  });
});

describe("staffBands", () => {
  it("splits the gap between staves into cue band (upper part) and chord band (lower part)", () => {
    const a = staffAt(200);
    const b = staffAt(400);
    const [ba, bb] = staffBands([a, b], { width: 2000, height: 800 });
    expect(ba.below.y0).toBeGreaterThan(a.bottom);
    expect(bb.chords.y0).toBeGreaterThanOrEqual(ba.below.y1 - 1);
    expect(bb.chords.y1).toBeGreaterThan(b.top);
  });
});

// ───────────────────────── staff / bar detection (handwritten) ─────────────────────────

describe("detectStaves on hand-drawn staves", () => {
  it("measures the stave across broken lines and keeps a bar line next to a note", () => {
    const bm = blank(1400, 300);
    const s = staffAt(100, 14, 40, 1360);
    for (const y of s.lineYs) {
      // faded ends: the line breaks (10 px gaps) near both ends
      hline(bm, y, s.left, 290);
      hline(bm, y, 300, 1200);
      hline(bm, y, 1210, s.right);
    }
    for (const x of [40, 500, 1358]) vline(bm, x, 100, 156, 3);
    blob(bm, 520, 128, 7, 5); // note head close to (not touching) the bar line at 500
    vline(bm, 526, 128, 170, 2); // its stem, down out of the stave
    const [st] = detectStaves(bm);
    expect(st.left).toBeLessThanOrEqual(45);
    expect(st.right).toBeGreaterThanOrEqual(1350);
    expect(st.barLines.some((x) => Math.abs(x - 501) <= 3)).toBe(true);
  });

  it("rejects a stem spanning the stave with its head drawn over it", () => {
    const bm = blank(800, 300);
    const s = staffAt(100, 14, 40, 760);
    drawStaff(bm, s);
    vline(bm, 40, 100, 157, 3);
    vline(bm, 758, 100, 157, 3);
    vline(bm, 300, 100, 157, 4); // stem over the whole stave
    blob(bm, 302, 150, 8, 6); // head centred on the stem at the bottom
    const [st] = detectStaves(bm);
    expect(st.barLines.some((x) => Math.abs(x - 302) <= 3)).toBe(false);
  });
});

// ───────────────────────── layout / conversion ─────────────────────────

describe("tidyStaffBars", () => {
  it("drops the clef segment, merges a sliver and drops the unused end of the stave", () => {
    const c = chord("G", 0, 0);
    const bars = [
      { x0: 40, x1: 150, chords: [] }, // clef + time signature
      { x0: 150, x1: 400, chords: [c] },
      { x0: 400, x1: 430, chords: [] }, // stem taken for a bar line
      { x0: 430, x1: 650, chords: [c] },
      { x0: 650, x1: 900, chords: [c] },
      { x0: 900, x1: 1900, chords: [] }, // blank rest of the stave
    ];
    const out = tidyStaffBars(bars);
    expect(out.map((b) => [b.x0, b.x1])).toEqual([
      [150, 400],
      [400, 650],
      [650, 900],
    ]);
  });
});

describe("handwritten staff page → sheet", () => {
  const s1 = staffAt(200, 14, 40, 1960, [300, 560, 820, 1080]);
  const s2 = staffAt(500, 14, 40, 1960, [520, 1000, 1480]);
  const chords = [
    chord("G", 100, 160),
    chord("C", 330, 160),
    chord("G", 590, 160),
    chord("D7", 700, 160, 0.9, 40),
    chord("%", 860, 160),
    chord("Em", 1100, 160, 0.9, 40),
    chord("C", 100, 460),
    chord("D7", 560, 460, 0.9, 40),
    chord("G", 1040, 460),
    chord("G", 1520, 460),
  ];
  const annotations = [
    mark("cue", 90, 270, "OR+VIO"),
    mark("simile", 900, 215), // inside staff 1, bar 4 (820–1080)
    mark("volta", 570, 140, undefined, 480), // over bars 3 and 4 of staff 1
    mark("cue", 1530, 570, "BASS"),
  ];
  const p = page({ staves: [s1, s2], chords, annotations });

  it("lays out bars from bar lines and puts marks on the right bars", () => {
    const rows = layoutPage(p);
    expect(rows.map((r) => r.bars.map((b) => b.chords.map((c) => c.normalized).join(" ")))).toEqual([
      ["G", "C", "G D7", "%", "Em"],
      ["C", "D7", "G", "G"],
    ]);
  });

  it("converts: % repeats the chord, two chords → beats 1 and 3, cue / simile / volta / layout", () => {
    const warnings: string[] = [];
    const doc = recognitionToSheet(
      { meta: { bpm: 103 }, header: { layout: "line", tempoMark: true }, pages: [p] },
      { title: "Song", header: { singer: "Singer Name", singerLabel: "ច្រៀង", titleLabel: "បទ", arrangerLabel: "សម្រួលតន្ត្រី" }, warnings },
    );
    expect(sheetDocumentSchema.parse(doc)).toEqual(doc);
    const bars = doc.sections[0].bars;
    expect(bars.map((b) => b.chords.map((c) => c.symbol).join(" "))).toEqual(["G", "C", "G D7", "D7", "Em", "C", "D7", "G", "G"]);
    expect(bars[2].chords.map((c) => c.beat)).toEqual([1, 3]);
    expect(bars[0].cue).toBe("OR+VIO");
    expect(bars[8].cue).toBe("BASS");
    expect(bars[3].simile).toBe(true);
    expect(bars[2].volta).toEqual([1]);
    expect(bars[3].volta).toEqual([1]);
    expect(bars[4].volta).toBeUndefined();
    expect(doc.bpm).toBe(103);
    expect(doc.layout).toMatchObject({ header: "line", tempoMark: true });
    expect(doc.layout.barsPerSystem).toBe(5);
    expect(doc).toMatchObject({ singer: "Singer Name", singerLabel: "ច្រៀង", titleLabel: "បទ", arrangerLabel: "សម្រួលតន្ត្រី" });
    expect(doc.arranger).toBeUndefined();
  });

  it("the user can clear the tempo and switch back to a centred header", () => {
    const doc = recognitionToSheet({ meta: { bpm: 103 }, header: { layout: "line", tempoMark: true }, pages: [p] }, { header: { layout: "centered", bpm: null } });
    expect(doc.bpm).toBeUndefined();
    expect(doc.layout).toMatchObject({ header: "centered", tempoMark: false });
  });

  it("keeps up to 12 bars per system without a warning", () => {
    const many = staffAt(200, 14, 40, 1960, [240, 440, 640, 840, 1040, 1240, 1440, 1640, 1840]);
    const cs = [100, 300, 500, 700, 900, 1100, 1300, 1500, 1700, 1880].map((x) => chord("G", x, 160));
    const warnings: string[] = [];
    const doc = recognitionToSheet({ pages: [page({ staves: [many], chords: cs })] }, { warnings });
    expect(doc.layout.barsPerSystem).toBe(10);
    expect(warnings.some((w) => /bars per line/.test(w))).toBe(false);
  });

  it("caps bars per system at 12 and says so", () => {
    const xs = Array.from({ length: 13 }, (_, i) => 180 + i * 140);
    const many = staffAt(200, 14, 40, 2000, xs);
    const cs = [100, ...xs.map((x) => x + 60)].map((x) => chord("G", x, 160));
    const warnings: string[] = [];
    const doc = recognitionToSheet({ pages: [page({ staves: [many], chords: cs })] }, { warnings });
    expect(doc.layout.barsPerSystem).toBe(12);
    expect(warnings.some((w) => /14 bars per line/.test(w))).toBe(true);
  });
});

// ───────────────────────── header / merge ─────────────────────────

describe("detectLineHeader", () => {
  const staff = staffAt(300);
  it("detects a one-line header, keeps confident names, and locates the tempo mark", () => {
    const header = lineOf([
      word("Arr.:", 40, 40),
      word("Sok", 120, 40, 0.9),
      word("Dara", 180, 40, 0.9),
      word("Tel:", 300, 40),
      word("099", 360, 40),
      word("123456", 420, 40),
      word("(J", 560, 40),
      word("=96)", 600, 40, 0.5),
      word("Title:", 760, 40),
      word("xx", 860, 40, 0.1),
      word("Singer:", 1500, 40),
      word("BOLA", 1620, 40, 0.3),
    ]);
    const g = detectLineHeader({ width: 2000, lines: [header], staves: [staff] });
    expect(g).not.toBeNull();
    expect(g!.layout).toBe("line");
    expect(g!.arranger).toBe("Sok Dara");
    expect(g!.singer).toBeUndefined(); // read with 30 % confidence: left for the user
    expect(g!.tempoBox).toBeDefined();
    expect(g!.tempoFromText).toBeUndefined(); // "=96)" read with low confidence
  });

  it("ignores narrow lines and lines without labels or tempo", () => {
    const title = lineOf([word("My", 800, 40), word("Song", 860, 40)]);
    expect(detectLineHeader({ width: 2000, lines: [title], staves: [staff] })).toBeNull();
    const wide = lineOf([word("just", 40, 40), word("words", 1700, 40)]);
    expect(detectLineHeader({ width: 2000, lines: [wide], staves: [staff] })).toBeNull();
  });
});

describe("redactContact", () => {
  it("drops the Tel: label and the digits after it", () => {
    const l = lineOf([word("Arr.:", 40, 40), word("Sok", 120, 40), word("Tel:", 300, 40), word("099", 360, 40), word("123456", 420, 40), word("(J", 560, 40), word("=96)", 600, 40)]);
    expect(redactContact(l).text).toBe("Arr.: Sok (J =96)");
  });
});

describe("mergeStaffReading", () => {
  const s = staffAt(300);
  it("prefers the staff reading when it found more chords and stops chord-band junk being lyrics", () => {
    const pageChords = [chord("C", 100, 260)];
    const staffChords = [{ ...chord("G", 100, 260), staffIndex: 0 }, { ...chord("D7", 400, 260), staffIndex: 0 }];
    const loose = chord("Am", 100, 900);
    const junk = lineOf([word("6", 100, 262, 0.4), word("D/se..", 400, 262, 0.4)]);
    const realLyrics = lineOf([word("Walking", 100, 950, 0.95), word("home", 300, 950, 0.95)]);
    const merged = mergeStaffReading({ chords: [...pageChords, loose], lines: [junk, realLyrics] }, [s], staffChords, []);
    expect(merged.chords.map((c) => c.normalized).sort()).toEqual(["Am", "D7", "G"]);
    expect(merged.lines.map((l) => l.kind)).toEqual(["text", "lyrics"]);
  });
});
