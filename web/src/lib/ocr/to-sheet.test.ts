import { describe, expect, it } from "vitest";
import { sheetDocumentSchema } from "@/lib/sheet/model";
import { annotateBars, countSheetChords, layoutPage, recognitionToSheet, staffForChord } from "./to-sheet";
import type { OcrLine, RecognitionPage, RecognizedChord, Staff } from "./types";

let n = 0;
function chord(normalized: string, x: number, y: number, confidence = 0.9): RecognizedChord {
  return { id: `c${++n}`, symbol: normalized, normalized, bbox: { x0: x, y0: y, x1: x + 40, y1: y + 30 }, confidence };
}
function line(kind: OcrLine["kind"], text: string, x: number, y: number, extra: Partial<OcrLine> = {}): OcrLine {
  const words = text.split(" ").map((w, i) => ({ text: w, bbox: { x0: x + i * 100, y0: y, x1: x + i * 100 + 80, y1: y + 30 }, confidence: 0.9 }));
  return { kind, text, bbox: { x0: x, y0: y, x1: x + words.length * 100, y1: y + 30 }, words, ...extra };
}
function page(p: Partial<RecognitionPage>): RecognitionPage {
  return { pageNumber: 1, width: 2000, height: 2000, source: "ocr", staves: [], chords: [], lines: [], ...p };
}
const symbols = (doc: ReturnType<typeof recognitionToSheet>) => doc.sections.map((s) => s.bars.map((b) => b.chords.map((c) => c.symbol)));

describe("recognitionToSheet", () => {
  it("one bar per evenly spaced chord, under a default section, and validates", () => {
    const doc = recognitionToSheet({ title: "T", pages: [page({ chords: [chord("Dm", 100, 100), chord("Bb", 500, 100), chord("F", 900, 100), chord("C", 1300, 100)] })] });
    expect(sheetDocumentSchema.parse(doc)).toEqual(doc);
    expect(doc.title).toBe("T");
    expect(doc.sections).toHaveLength(1);
    expect(doc.sections[0]).toMatchObject({ kind: "OTHER", label: "Imported" });
    expect(symbols(doc)).toEqual([[["Dm"], ["Bb"], ["F"], ["C"]]]);
    expect(doc.sections[0].bars[0].chords[0]).toEqual({ symbol: "Dm", beat: 1, confidence: 0.9 });
  });

  it("chords packed closer than the typical gap share a bar", () => {
    const doc = recognitionToSheet({ pages: [page({ chords: [chord("G", 100, 100), chord("D", 500, 100), chord("Em", 900, 100), chord("C", 1060, 100)] })] });
    expect(symbols(doc)).toEqual([[["G"], ["D"], ["Em", "C"]]]);
    expect(doc.sections[0].bars[2].chords.map((c) => c.beat)).toEqual([1, 3]);
    expect(doc.title).toBe("Imported sheet");
  });

  it("splits bars at | separators and resolves % repeats", () => {
    const chords = [chord("Gm7", 140, 100), chord("C7", 300, 100), chord("F", 480, 100), chord("%", 680, 100)];
    const l = line("chords", "| Gm7 C7 | F | % |", 100, 100, { barSeparators: [110, 450, 650, 850] });
    const doc = recognitionToSheet({ pages: [page({ chords, lines: [l] })] });
    expect(symbols(doc)).toEqual([[["Gm7", "C7"], ["F"], ["F"]]]);
  });

  it("keeps empty bars between consecutive separators", () => {
    const chords = [chord("G", 140, 100), chord("C", 700, 100)];
    const l = line("chords", "| G | | C |", 100, 100, { barSeparators: [110, 400, 650, 900] });
    const doc = recognitionToSheet({ pages: [page({ chords, lines: [l] })] });
    expect(symbols(doc)).toEqual([[["G"], [], ["C"]]]);
  });

  it("starts sections at markers, in page and reading order", () => {
    const doc = recognitionToSheet({
      pages: [
        page({
          lines: [line("section", "Verse 1", 100, 50, { section: { kind: "VERSE", label: "Verse 1" } }), line("section", "Chorus", 100, 300, { section: { kind: "CHORUS", label: "Chorus" } })],
          chords: [chord("G", 100, 120), chord("D", 500, 120), chord("C", 100, 380)],
        }),
        page({ pageNumber: 2, chords: [chord("Am", 100, 100)] }),
      ],
    });
    expect(doc.sections.map((s) => [s.kind, s.label])).toEqual([["VERSE", "Verse 1"], ["CHORUS", "Chorus"]]);
    expect(symbols(doc)).toEqual([[["G"], ["D"]], [["C"], ["Am"]]]);
    expect(doc.sections[1].bars.map((b) => b.id)).toEqual(["s2-b1", "s2-b2"]);
  });

  it("splits the lyric line under a chord row across its bars", () => {
    const lyrics: OcrLine = {
      kind: "lyrics",
      text: "Walking down the road",
      bbox: { x0: 100, y0: 140, x1: 900, y1: 170 },
      words: [
        { text: "Walking", bbox: { x0: 100, y0: 140, x1: 250, y1: 170 }, confidence: 1 },
        { text: "down", bbox: { x0: 270, y0: 140, x1: 350, y1: 170 }, confidence: 1 },
        { text: "the", bbox: { x0: 520, y0: 140, x1: 580, y1: 170 }, confidence: 1 },
        { text: "road", bbox: { x0: 600, y0: 140, x1: 700, y1: 170 }, confidence: 1 },
      ],
    };
    const doc = recognitionToSheet({ pages: [page({ chords: [chord("G", 100, 100), chord("D", 500, 100)], lines: [lyrics] })] });
    expect(doc.sections[0].bars.map((b) => b.lyrics)).toEqual(["Walking down", "the road"]);
  });

  it("maps chords above a stave to bars between its bar lines", () => {
    const staff: Staff = { top: 500, bottom: 588, left: 100, right: 1700, lineYs: [500, 522, 544, 566, 588], spacing: 22, barLines: [100, 500, 900, 1300, 1700] };
    const chords = [chord("Am", 150, 420), chord("E7", 550, 420), chord("F", 950, 420), chord("G", 1130, 420), chord("C", 1350, 420)];
    const p = page({ staves: [staff], chords });
    expect(staffForChord(chords[0], [staff])).toBe(0);
    const doc = recognitionToSheet({ pages: [p] });
    expect(symbols(doc)).toEqual([[["Am"], ["E7"], ["F", "G"], ["C"]]]);
    // G sits halfway through bar 3 → beat 3
    expect(doc.sections[0].bars[2].chords).toEqual([
      { symbol: "F", beat: 1, confidence: 0.9 },
      { symbol: "G", beat: 3, confidence: 0.9 },
    ]);
    const annotated = annotateBars(p);
    expect(annotated.chords.map((c) => c.barIndex)).toEqual([0, 1, 2, 2, 3]);
    expect(annotated.chords.every((c) => c.staffIndex === 0)).toBe(true);
  });

  it("keeps empty stave bars (a held chord) and ignores chords far from any stave", () => {
    const staff: Staff = { top: 500, bottom: 588, left: 100, right: 1300, lineYs: [500, 522, 544, 566, 588], spacing: 22, barLines: [500, 900] };
    const rows = layoutPage(page({ staves: [staff], chords: [chord("C", 150, 420), chord("G", 950, 420), chord("Em", 150, 1500)] }));
    expect(rows.map((r) => r.bars.map((b) => b.chords.map((c) => c.normalized)))).toEqual([[["C"], [], ["G"]], [["Em"]]]);
  });

  it("uses recognized meta and option overrides", () => {
    const doc = recognitionToSheet(
      { title: "OCR title", artist: "OCR artist", meta: { key: { tonic: "D", mode: "minor" }, bpm: 96, timeSignature: { beats: 3, beatUnit: 4 } }, pages: [page({ chords: [chord("Dm", 100, 100)] })] },
      { title: "  Fixed title ", artist: "" },
    );
    expect(doc.title).toBe("Fixed title");
    expect(doc.artist).toBeUndefined();
    expect(doc.key).toEqual({ tonic: "D", mode: "minor" });
    expect(doc.bpm).toBe(96);
    expect(doc.timeSignature).toEqual({ beats: 3, beatUnit: 4 });
    expect(countSheetChords(doc)).toBe(1);
  });

  it("produces a valid empty sheet when nothing was recognized", () => {
    const doc = recognitionToSheet({ pages: [page({})] });
    expect(doc.sections).toEqual([]);
    expect(() => sheetDocumentSchema.parse(doc)).not.toThrow();
  });
});
