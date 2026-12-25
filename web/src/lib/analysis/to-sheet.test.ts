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

describe("analysisToSheet melody", () => {
  const S16 = BEAT / 4;
  const note = (start16: number, len16: number, midi: number) => ({ startMs: start16 * S16, endMs: (start16 + len16) * S16, midi });
  const fmt = (b: { melody?: { pitch: string | null; duration: string; dots: number; tie?: boolean }[] }) =>
    b.melody?.map((n) => `${n.pitch ?? "r"}/${n.duration}${".".repeat(n.dots)}${n.tie ? "~" : ""}`).join(" ");
  const fourChords = [chord("Dm", 0, BAR), chord("Bb", BAR, 2 * BAR), chord("F", 2 * BAR, 3 * BAR), chord("C", 3 * BAR, 4 * BAR)];

  it("puts quantized melody notes in bars, spelled for the key, with ties across bars", () => {
    const doc = analysisToSheet(
      result({
        key: { tonic: "D", mode: "minor" },
        chords: fourChords,
        // melody starts in bar 2: D5 quarter, C5 8th, Bb4 8th, A4 half tied over into bar 3 for a quarter.
        melody: [note(16, 4, 74), note(20, 2, 72), note(22, 2, 70), note(24, 12, 69)],
      }),
      meta,
    );
    expect(() => sheetDocumentSchema.parse(doc)).not.toThrow();
    const bars = allBars(doc);
    expect(bars[0].melody).toBeUndefined(); // before the melody starts
    expect(fmt(bars[1])).toBe("D5/4 C5/8 Bb4/8 A4/2~");
    expect(fmt(bars[2])).toBe("A4/4 r/4 r/2");
    expect(bars[3].melody).toBeUndefined(); // after the last note's bar
  });

  it("keeps an intro bar that has melody but no chord", () => {
    const doc = analysisToSheet(
      result({ chords: [chord("C", BAR, 2 * BAR), chord("G", 2 * BAR, 3 * BAR)], melody: [note(8, 8, 72), note(16, 16, 76)] }),
      meta,
    );
    const bars = allBars(doc);
    expect(bars).toHaveLength(3);
    expect(bars[0].chords).toEqual([]);
    expect(fmt(bars[0])).toBe("r/2 C5/2");
    expect(fmt(bars[1])).toBe("E5/1");
    expect(bars[2].melody).toBeUndefined();
  });

  it("works in 3/4 and every bar sums to the bar length", () => {
    const BAR3 = 3 * BEAT;
    const doc = analysisToSheet(
      result({
        timeSignature: "3/4",
        downbeatsMs: Array.from({ length: 16 }, (_, i) => i * BAR3),
        chords: [chord("G", 0, BAR3), chord("C", BAR3, 2 * BAR3), chord("D", 2 * BAR3, 3 * BAR3)],
        key: { tonic: "G", mode: "major" },
        melody: [note(0, 4, 67), note(4, 8, 66), note(12, 6, 71), note(18, 18, 74)],
      }),
      meta,
    );
    const bars = allBars(doc);
    expect(fmt(bars[0])).toBe("G4/4 F#4/2");
    expect(fmt(bars[1])).toBe("B4/4. D5/4.~");
    expect(fmt(bars[2])).toBe("D5/2.");
  });

  it("converts old analyses without melody exactly as before", () => {
    const doc = analysisToSheet(result({ chords: fourChords }), meta);
    expect(allBars(doc).every((b) => b.melody === undefined)).toBe(true);
    expect(symbols(doc)).toEqual(["Dm@1", "Bb@1", "F@1", "C@1"]);
  });

  it("reports the melody verdict and leaves an unreliable melody off the sheet", () => {
    const shaky = Array.from({ length: 24 }, (_, i) => ({ ...note(i * 2, 2, 60 + ((i * 5) % 12)), confidence: 0.3 }));
    let verdict: { ok: boolean; reason?: string } | undefined;
    const doc = analysisToSheet(result({ chords: fourChords, melody: shaky }), meta, { onMelody: (q) => (verdict = q) });
    expect(verdict?.ok).toBe(false);
    expect(verdict?.reason).toBeTruthy();
    expect(allBars(doc).every((b) => b.melody === undefined)).toBe(true);
    expect(doc.layout.barsPerSystem).toBe(4);
  });

  it("ignores garbage melody entries from stored JSON", () => {
    const doc = analysisToSheet(
      result({ chords: fourChords, melody: [{ startMs: Number.NaN, endMs: 5, midi: 60 }, { startMs: 100, endMs: 50, midi: 60 }] }),
      meta,
    );
    expect(allBars(doc).every((b) => b.melody === undefined)).toBe(true);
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
