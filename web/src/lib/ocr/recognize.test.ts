import { describe, expect, it } from "vitest";
import { analyzeWords, dedupeSymbols, detectTitleArtist, groupWordsIntoLines } from "./recognize";
import type { OcrWord } from "./types";

function w(text: string, x: number, y: number, h = 30, confidence = 0.95): OcrWord {
  return { text, bbox: { x0: x, y0: y, x1: x + text.length * 18, y1: y + h }, confidence };
}

describe("groupWordsIntoLines", () => {
  it("groups by vertical overlap regardless of input order", () => {
    const lines = groupWordsIntoLines([w("C", 900, 102), w("Dm", 100, 100), w("Walking", 100, 160), w("Bb", 500, 98)]);
    expect(lines.map((l) => l.map((x) => x.text))).toEqual([["Dm", "Bb", "C"], ["Walking"]]);
  });
});

describe("analyzeWords", () => {
  it("classifies section, chord and lyric lines and extracts chords with separators", () => {
    const words = [
      w("Verse", 100, 50), w("1", 210, 50),
      w("|", 100, 100), w("G", 140, 100), w("D", 300, 100), w("|", 400, 100), w("Em", 440, 100), w("|", 560, 100),
      w("Am", 100, 160), w("I", 160, 160), w("the", 190, 160), w("one", 260, 160),
      w("Chorus:", 100, 220), w("C", 300, 220), w("G", 500, 220),
    ];
    const res = analyzeWords(words, 1);
    expect(res.lines.map((l) => l.kind)).toEqual(["section", "chords", "lyrics", "section", "chords"]);
    expect(res.lines[0].section).toEqual({ kind: "VERSE", label: "Verse 1" });
    expect(res.lines[1].barSeparators).toEqual([109, 409, 569]);
    expect(res.chords.map((c) => c.normalized)).toEqual(["G", "D", "Em", "C", "G"]);
    expect(new Set(res.chords.map((c) => c.id)).size).toBe(5);
  });

  it("collects key/tempo from header text and drops specks", () => {
    const res = analyzeWords([w("Key:", 100, 50), w("G", 180, 50), w("Tempo", 240, 50), w("120", 340, 50), w(".", 600, 52, 3), w("G", 100, 120), w("C", 400, 120)], 1);
    expect(res.meta).toEqual({ key: { tonic: "G", mode: "major" }, bpm: 120 });
    expect(res.lines.some((l) => l.text.includes("."))).toBe(false);
  });
});

describe("detectTitleArtist", () => {
  it("picks the largest top line as title and the line below as artist", () => {
    const { lines } = analyzeWords([w("Amazing", 700, 60, 70), w("Grace", 900, 60, 70), w("John", 760, 150, 36), w("Newton", 860, 150, 36), w("G", 100, 400), w("C", 400, 400), w("Amazing", 100, 460), w("grace", 260, 460)], 1);
    expect(detectTitleArtist({ height: 2000, lines })).toMatchObject({ title: "Amazing Grace", artist: "John Newton" });
  });
  it("understands 'by …' lines and 'Title - Artist'", () => {
    const a = analyzeWords([w("My", 100, 60, 60), w("Song", 160, 60, 60), w("words", 100, 300), w("by", 200, 300), w("Jane", 260, 300)], 1);
    expect(detectTitleArtist({ height: 2000, lines: a.lines }).title).toBe("My Song");
    const b = analyzeWords([w("Song", 100, 60, 60), w("-", 200, 60, 60), w("Band", 240, 60, 60), w("G", 100, 300), w("D", 300, 300)], 1);
    expect(detectTitleArtist({ height: 2000, lines: b.lines })).toMatchObject({ title: "Song", artist: "Band" });
  });
  it("returns nothing when there is no text in the header area", () => {
    expect(detectTitleArtist({ height: 1000, lines: [] })).toEqual({});
  });
});

it("dedupeSymbols drops the phantom glyph tesseract emits for isolated letters", () => {
  const box = (x0: number, x1: number) => ({ x0, y0: 0, x1, y1: 30 });
  expect(dedupeSymbols({ text: "Cc", symbols: [{ text: "C", bbox: box(94, 108) }, { text: "c", bbox: box(94, 121) }] })).toBe("C");
  expect(dedupeSymbols({ text: "Cm", symbols: [{ text: "C", bbox: box(94, 108) }, { text: "m", bbox: box(110, 130) }] })).toBe("Cm");
  expect(dedupeSymbols({ text: "Am", symbols: null })).toBe("Am");
});
