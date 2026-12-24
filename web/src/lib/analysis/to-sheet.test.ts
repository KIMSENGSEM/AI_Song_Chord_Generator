import { describe, expect, it } from "vitest";
import { sheetDocumentSchema } from "@/lib/sheet/model";
import type { AnalysisResult, DetectedChordResult } from "./engine";
import { analysisToSheet, parseTimeSignature } from "./to-sheet";

// 120 BPM, 4/4: beat = 500 ms, bar = 2000 ms.
const BEAT = 500;
const BAR = 2000;

function chord(symbol: string, startMs: number, endMs: number, confidence = 0.8): DetectedChordResult {
  const root = /^[A-G](#|b)?/.exec(symbol)![0];
  return { symbol, root, quality: symbol.slice(root.length).startsWith("m") ? "MINOR" : "MAJOR", startMs, endMs, confidence };
}

function result(partial: Partial<AnalysisResult>): AnalysisResult {
  const n = 16;
  return {
    engine: "librosa-hmm",
    engineVersion: "1.0.0",
    durationMs: n * BAR,
    key: { tonic: "C", mode: "major", confidence: 0.7 },
    bpm: 120,
    timeSignature: "4/4",
    beatsMs: Array.from({ length: n * 4 }, (_, i) => i * BEAT),
    downbeatsMs: Array.from({ length: n }, (_, i) => i * BAR),
    chords: [],
    sections: [{ section: "VERSE", startMs: 0, endMs: n * BAR }],
    ...partial,
  };
}

const meta = { title: "Test Song", artist: "Someone" };
const allBars = (doc: ReturnType<typeof analysisToSheet>) => doc.sections.flatMap((s) => s.bars);
const symbols = (doc: ReturnType<typeof analysisToSheet>) =>
  allBars(doc).map((b) => b.chords.map((c) => `${c.symbol}@${c.beat}`).join(" "));

describe("analysisToSheet", () => {
  it("places one chord per bar on beat 1 and copies key/bpm/meta", () => {
    const doc = analysisToSheet(
      result({ chords: [chord("C", 0, BAR), chord("Am", BAR, 2 * BAR), chord("F", 2 * BAR, 3 * BAR), chord("G", 3 * BAR, 4 * BAR)] }),
      meta,
    );
    expect(() => sheetDocumentSchema.parse(doc)).not.toThrow();
    expect(doc.title).toBe("Test Song");
    expect(doc.artist).toBe("Someone");
    expect(doc.key).toEqual({ tonic: "C", mode: "major" });
    expect(doc.bpm).toBe(120);
    expect(doc.timeSignature).toEqual({ beats: 4, beatUnit: 4 });
    expect(symbols(doc)).toEqual(["C@1", "Am@1", "F@1", "G@1"]);
    expect(allBars(doc)[1].chords[0]).toMatchObject({ sourceMs: BAR, confidence: 0.8 });
  });

  it("puts a chord that starts on beat 3 at beat 3", () => {
    const doc = analysisToSheet(result({ chords: [chord("C", 0, 2 * BEAT), chord("G", 2 * BEAT, BAR)] }), meta);
    expect(symbols(doc)).toEqual(["C@1 G@3"]);
  });

  it("rounds to the nearest half beat and snaps a slightly early chord to the next bar line", () => {
    const doc = analysisToSheet(
      result({ chords: [chord("C", 0, 1.5 * BEAT + 40), chord("F", 1.5 * BEAT + 40, BAR - 30), chord("G", BAR - 30, 2 * BAR)] }),
      meta,
    );
    expect(symbols(doc)).toEqual(["C@1 F@2.5", "G@1"]);
  });

  it("repeats a chord that spans bar lines on beat 1 of each bar it covers", () => {
    const doc = analysisToSheet(result({ chords: [chord("Cmaj7", BEAT * 2, 3 * BAR), chord("Dm7", 3 * BAR, 4 * BAR)] }), meta);
    expect(symbols(doc)).toEqual(["Cmaj7@3", "Cmaj7@1", "Cmaj7@1", "Dm7@1"]);
  });

  it("does not repeat a chord that only spills a little into the next bar", () => {
    const doc = analysisToSheet(result({ chords: [chord("C", 0, BAR + 100), chord("G", BAR + 100, 2 * BAR)] }), meta);
    expect(symbols(doc)).toEqual(["C@1", "G@1"]);
  });

  it("falls back to bpm + time signature when there are no downbeats", () => {
    const doc = analysisToSheet(
      result({
        downbeatsMs: undefined,
        beatsMs: undefined,
        bpm: 90, // beat 666.7 ms → 3/4 bar 2000 ms
        timeSignature: "3/4",
        chords: [chord("G", 0, 2000), chord("D", 2000, 3333), chord("Em", 3333, 4000)],
      }),
      meta,
    );
    expect(doc.timeSignature).toEqual({ beats: 3, beatUnit: 4 });
    expect(symbols(doc)).toEqual(["G@1", "D@1 Em@3"]);
  });

  it("falls back to beats when there is a beat grid but no downbeats", () => {
    const doc = analysisToSheet(result({ downbeatsMs: [], bpm: undefined, chords: [chord("C", 0, BAR), chord("F", BAR, 2 * BAR)] }), meta);
    expect(symbols(doc)).toEqual(["C@1", "F@1"]);
    expect(doc.bpm).toBeUndefined();
  });

  it("uses one bar per chord when there is no timing information at all", () => {
    const doc = analysisToSheet(
      result({ downbeatsMs: undefined, beatsMs: undefined, bpm: undefined, chords: [chord("C", 0, 900), chord("G", 900, 1700)] }),
      meta,
    );
    expect(symbols(doc)).toEqual(["C@1", "G@1"]);
  });

  it("extends the grid backwards for chords before the first downbeat (pickup)", () => {
    const doc = analysisToSheet(result({ downbeatsMs: [BAR, 2 * BAR, 3 * BAR], chords: [chord("G", 3 * BEAT, BAR), chord("C", BAR, 2 * BAR)] }), meta);
    expect(symbols(doc)).toEqual(["G@4", "C@1"]);
  });

  it("returns a valid empty sheet for an empty result", () => {
    const doc = analysisToSheet(result({ chords: [], sections: [] }), { title: "  " });
    expect(() => sheetDocumentSchema.parse(doc)).not.toThrow();
    expect(doc.sections).toEqual([]);
    expect(doc.title).toBe("Untitled");
  });

  it("keeps empty bars between chords but trims leading and trailing ones", () => {
    const doc = analysisToSheet(result({ chords: [chord("C", 2 * BAR, 3 * BAR), chord("G", 4 * BAR, 5 * BAR)] }), meta);
    expect(symbols(doc)).toEqual(["C@1", "", "G@1"]);
  });

  it("groups bars into numbered sections", () => {
    const chords = Array.from({ length: 8 }, (_, i) => chord(["C", "G", "Am", "F"][i % 4], i * BAR, (i + 1) * BAR));
    const doc = analysisToSheet(
      result({
        chords,
        sections: [
          { section: "VERSE", startMs: 0, endMs: 2 * BAR - 20 }, // boundary a few ms early
          { section: "CHORUS", startMs: 2 * BAR - 20, endMs: 4 * BAR },
          { section: "VERSE", startMs: 4 * BAR, endMs: 6 * BAR },
          { section: "OUTRO", startMs: 6 * BAR, endMs: 16 * BAR },
        ],
      }),
      meta,
    );
    expect(doc.sections.map((s) => [s.kind, s.label, s.bars.length])).toEqual([
      ["VERSE", "Verse 1", 2],
      ["CHORUS", "Chorus", 2],
      ["VERSE", "Verse 2", 2],
      ["OUTRO", "Outro", 2],
    ]);
    const ids = allBars(doc).map((b) => b.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("uses a single 'Song' section when the engine returned none", () => {
    const doc = analysisToSheet(result({ sections: [], chords: [chord("C", 0, BAR)] }), meta);
    expect(doc.sections).toHaveLength(1);
    expect(doc.sections[0]).toMatchObject({ kind: "OTHER", label: "Song" });
  });

  it("keeps the longer chord when two land on the same slot and dedupes repeats within a bar", () => {
    const doc = analysisToSheet(
      result({ chords: [chord("C", 0, 2 * BEAT - 60), chord("D", 2 * BEAT - 60, 2 * BEAT + 20), chord("Em", 2 * BEAT + 20, BAR)] }),
      meta,
    );
    expect(symbols(doc)).toEqual(["C@1 Em@3"]);
  });

  it("ignores an invalid key tonic and out-of-range bpm", () => {
    const doc = analysisToSheet(result({ key: { tonic: "H", mode: "major" }, bpm: 999, chords: [chord("C", 0, BAR)] }), meta);
    expect(doc.key).toBeUndefined();
    expect(doc.bpm).toBeUndefined();
  });
});

describe("parseTimeSignature", () => {
  it.each([
    ["4/4", { beats: 4, beatUnit: 4 }],
    ["3/4", { beats: 3, beatUnit: 4 }],
    ["6/8", { beats: 6, beatUnit: 8 }],
    ["7/5", { beats: 4, beatUnit: 4 }],
    [undefined, { beats: 4, beatUnit: 4 }],
  ])("%s", (ts, expected) => {
    expect(parseTimeSignature(ts)).toEqual(expected);
  });
});
