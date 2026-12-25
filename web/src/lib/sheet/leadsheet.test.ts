import { describe, expect, it } from "vitest";
import { transposePitch, transposeSheet } from "./chords";
import { updateBar } from "./edit";
import { computeVoltas, layoutSheet, notationSystemMetrics, type LayoutBar } from "./layout";
import { beamIndexGroups, docHasMelody, formatMelodyText, melodyExtent, melodyFit, parseMelodyText } from "./melody";
import { parseSheetDocument, type Bar, type MelodyNote, type SheetDocument } from "./model";
import { leadSheetSample, sampleSheet } from "./sample";
import { docNeedsKhmerFont, hasKhmer, textFontFamily } from "./text-fonts";

const TS44 = { beats: 4, beatUnit: 4 as const };

function notes(text: string): MelodyNote[] {
  const r = parseMelodyText(text);
  if (!r.ok) throw new Error(r.issues[0].message);
  return r.melody;
}

function allBars(doc: SheetDocument, kind: "NOTATION" | "CHORD_ONLY" = "NOTATION"): LayoutBar[] {
  return layoutSheet(doc, { kind }).pages.flatMap((p) => p.systems.flatMap((s) => s.bars));
}

function barsDoc(bars: Partial<Bar>[], style: "leadsheet" | "modern" = "leadsheet"): SheetDocument {
  return parseSheetDocument({
    schemaVersion: 1,
    title: "T",
    timeSignature: TS44,
    layout: { orientation: "PORTRAIT", barsPerSystem: 4, accidentals: "auto", fontScale: 1, style },
    sections: [{ id: "s", kind: "VERSE", label: "Verse", repeat: 1, bars: bars.map((b, i) => ({ id: `b${i}`, chords: [], ...b })) }],
  });
}

describe("melody text syntax", () => {
  it("parses pitches, rests, dots, ties, articulations and lyrics", () => {
    const m = notes("D5/8 Bb4/4. f#5/16~ r/2 A4/4!ferm:ខ្ញុំ C4/2..:two_words");
    expect(m[0]).toEqual({ pitch: "D5", duration: "8", dots: 0 });
    expect(m[1]).toMatchObject({ pitch: "Bb4", duration: "4", dots: 1 });
    expect(m[2]).toMatchObject({ pitch: "F#5", duration: "16", tie: true });
    expect(m[3]).toMatchObject({ pitch: null, duration: "2" });
    expect(m[4]).toMatchObject({ pitch: "A4", articulation: "fermata", lyric: "ខ្ញុំ" });
    expect(m[5]).toMatchObject({ pitch: "C4", dots: 2, lyric: "two words" });
  });

  it("round-trips through formatMelodyText", () => {
    const text = "D5/8 Bb4/4. F#5/16~ r/2 A4/4!ferm:ខ្ញុំ C4/2..:two_words";
    expect(formatMelodyText(notes(text))).toBe(text);
  });

  it("reports bad tokens with their index", () => {
    const r = parseMelodyText("D5/8 H4/4 C5/3 r/4~ C9/4");
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.issues.map((i) => i.index)).toEqual([1, 2, 3, 4]);
  });
});

describe("melody duration validation", () => {
  it("accepts a full bar and flags short/long bars", () => {
    expect(melodyFit(notes("D5/4. E5/8 F5/2"), TS44)).toMatchObject({ ok: true, status: "full", actual: 4 });
    expect(melodyFit(notes("D5/4 E5/4"), TS44)).toMatchObject({ ok: false, status: "short", actual: 2, expected: 4 });
    expect(melodyFit(notes("D5/1 E5/8"), TS44)).toMatchObject({ ok: false, status: "long" });
    expect(melodyFit([], TS44).status).toBe("empty");
    expect(melodyFit(notes("C5/4. C5/4. C5/4."), { beats: 9, beatUnit: 8 }).ok).toBe(true);
    expect(melodyFit(notes("C5/4. C5/4."), { beats: 9, beatUnit: 8 }).status).toBe("short");
    expect(melodyFit(notes("C5/4. C5/4."), { beats: 6, beatUnit: 8 }).ok).toBe(true);
  });

  it("still renders bars whose melody does not fill the bar", () => {
    const doc = barsDoc([{ chords: [{ symbol: "C", beat: 1 }], melody: notes("C5/4") }, { melody: notes("C5/1 D5/2") }]);
    expect(() => layoutSheet(doc, { kind: "NOTATION" })).not.toThrow();
  });
});

describe("beaming", () => {
  it("beams by half bar in 4/4 when the half is all eighths, else by beat", () => {
    expect(beamIndexGroups(notes("A4/8 Bb4/8 D5/8 E4/8 E4/8 F4/8 G4/8 A4/8"), TS44)).toEqual([
      [0, 1, 2, 3],
      [4, 5, 6, 7],
    ]);
    // quarter + two eighths in the first half: the eighths share beat 2.
    expect(beamIndexGroups(notes("A4/4 Bb4/8 D5/8 F4/8 F4/8 G4/8 A4/8"), TS44)).toEqual([
      [1, 2],
      [3, 4, 5, 6],
    ]);
    // dotted quarter + eighth: the lone eighth keeps its flag; a rest breaks the beam.
    expect(beamIndexGroups(notes("Bb4/4. A4/8 r/8 A4/8 G4/8 F4/8"), TS44)).toEqual([[4, 5]]);
  });

  it("beams compound meter by dotted quarter", () => {
    expect(beamIndexGroups(notes("C5/8 D5/8 E5/8 F5/8 G5/8 A5/8"), { beats: 6, beatUnit: 8 })).toEqual([
      [0, 1, 2],
      [3, 4, 5],
    ]);
  });
});

describe("staff extents", () => {
  it("reaches above the staff for high notes and up-stems, below for low notes and down-stems", () => {
    expect(melodyExtent(notes("A5/4")).above).toBeGreaterThan(0);
    expect(melodyExtent(notes("F4/4")).above).toBe(0); // up-stem stays inside the staff
    expect(melodyExtent(notes("C4/4")).below).toBeGreaterThan(melodyExtent(notes("F4/4")).below);
    expect(melodyExtent(notes("r/1"))).toEqual({ above: 0, below: 0 });
  });

  it("puts the chord baseline above the highest note and lyrics below the lowest", () => {
    const low = notationSystemMetrics([{ bar: { id: "a", chords: [], melody: notes("F4/1") }, showMelody: true }], { hasLyrics: true });
    const high = notationSystemMetrics([{ bar: { id: "a", chords: [], melody: notes("C6/1") }, showMelody: true }], { hasLyrics: true });
    expect(high.staff - high.chord).toBeGreaterThan(low.staff - low.chord);
    expect(low.lyric).toBeGreaterThan(low.staff + 40);
    const marks = notationSystemMetrics([{ bar: { id: "a", chords: [], rehearsal: "A" }, showMelody: false }], { hasLyrics: false });
    expect(marks.mark).toBeDefined();
    expect(marks.chord).toBeGreaterThan(marks.mark!);
  });
});

describe("lead-sheet layout", () => {
  it("flows bars continuously across sections, measure numbers on every system but the first", () => {
    const doc = sampleSheet(); // 4 + 8 + 8 + 8 + 4 bars, default style = leadsheet
    doc.layout.barsPerSystem = 6;
    const systems = layoutSheet(doc, { kind: "NOTATION" }).pages.flatMap((p) => p.systems);
    expect(systems[0].bars).toHaveLength(6); // intro (4) continues into the verse
    expect(systems[0].bars[4].sectionLabel).toBe("Verse");
    expect(systems[0].showMeasureNumber).toBe(false);
    expect(systems.slice(1).every((s) => s.showMeasureNumber)).toBe(true);
    const modern = layoutSheet({ ...doc, layout: { ...doc.layout, style: "modern" } }, { kind: "NOTATION" }).pages.flatMap((p) => p.systems);
    expect(modern[0].bars).toHaveLength(4);
    expect(modern.every((s) => s.showMeasureNumber)).toBe(true);
  });

  it("gives bars with more notes more width and breaks systems that would overflow", () => {
    const busy = notes("C5/16 D5/16 E5/16 F5/16 G5/16 A5/16 B5/16 C6/16 C5/16 D5/16 E5/16 F5/16 G5/16 A5/16 B5/16 C6/16");
    const doc = barsDoc([{ melody: busy }, {}, {}, {}]);
    const bars = allBars(doc);
    expect(bars[0].width).toBeGreaterThan(bars[1].width * 1.5);
    const crowded = barsDoc(Array.from({ length: 8 }, () => ({ melody: busy })));
    crowded.layout.barsPerSystem = 8;
    const systems = layoutSheet(crowded, { kind: "NOTATION" }).pages.flatMap((p) => p.systems);
    expect(systems[0].bars.length).toBeLessThan(8);
    for (const s of systems) {
      const last = s.bars[s.bars.length - 1];
      expect(last.x + last.width).toBeLessThanOrEqual(595.28 - 40 + 0.01);
    }
  });

  it("resolves bar-level repeats, double barlines before rehearsal marks and voltas", () => {
    const bars = allBars(leadSheetSample());
    expect(bars).toHaveLength(24);
    expect(bars[5].repeatBegin).toBe(true); // bar 6 |:
    expect(bars[12].endBarline).toBe("repeat-end"); // bar 13 :|
    expect(bars[12].repeatTimes).toBe(2);
    expect(bars[14].endBarline).toBe("double"); // before rehearsal R at bar 16
    expect(bars[23].endBarline).toBe("end");
    expect(bars.slice(10, 13).map((b) => b.volta)).toEqual([
      { label: "1.", start: true, end: false, closed: false },
      { label: "1.", start: false, end: false, closed: false },
      { label: "1.", start: false, end: true, closed: true },
    ]);
    expect(bars.slice(13, 15).map((b) => b.volta)).toEqual([
      { label: "2.", start: true, end: false, closed: false },
      { label: "2.", start: false, end: true, closed: false }, // last ending stays open
    ]);
    expect(bars[15].volta).toBeUndefined();
  });

  it("joins multi-number endings and splits different endings", () => {
    const v = computeVoltas([
      { bar: { id: "a", chords: [], volta: [1, 2] }, endBarline: "repeat-end" },
      { bar: { id: "b", chords: [], volta: [3] }, endBarline: "single" },
    ]);
    expect(v[0]).toEqual({ label: "1.2.", start: true, end: true, closed: true });
    expect(v[1]).toEqual({ label: "3.", start: true, end: true, closed: false });
  });

  it("numbers measures continuously and copies style/paper/melody flags", () => {
    const layout = layoutSheet(leadSheetSample(), { kind: "NOTATION" });
    expect(layout.style).toBe("leadsheet");
    expect(layout.paper).toBe("cream");
    expect(layout.hasMelody).toBe(true);
    const systems = layout.pages.flatMap((p) => p.systems);
    expect(systems.map((s) => s.bars[0].measure)).toEqual([1, 9, 17]);
    for (const s of systems) {
      expect(s.chordY).toBeLessThan(s.staffY);
      expect(s.lyricY).toBeGreaterThan(s.staffY);
    }
    expect(systems[1].voltaY).toBeDefined(); // system with the 1st/2nd endings
  });

  it("hides melody when showMelody is off (old slash look)", () => {
    const doc = leadSheetSample();
    doc.layout.showMelody = false;
    expect(docHasMelody(doc)).toBe(false);
    const layout = layoutSheet(doc, { kind: "NOTATION" });
    expect(layout.hasMelody).toBe(false);
    expect(layout.pages[0].systems.flatMap((s) => s.bars).every((b) => !b.showMelody)).toBe(true);
  });

  it("keeps old documents (no style/paper/melody fields) working", () => {
    const old = parseSheetDocument({
      schemaVersion: 1,
      title: "Old",
      timeSignature: TS44,
      layout: { orientation: "PORTRAIT", barsPerSystem: 4, accidentals: "auto", fontScale: 1 },
      sections: [{ id: "s", kind: "VERSE", label: "Verse", repeat: 2, bars: [{ id: "a", chords: [{ symbol: "C", beat: 1 }] }] }],
    });
    const layout = layoutSheet(old, { kind: "NOTATION" });
    expect(layout.style).toBe("leadsheet");
    expect(layout.paper).toBe("white");
    expect(layout.hasMelody).toBe(false);
    expect(layout.pages[0].systems[0].bars[0].endBarline).toBe("repeat-end");
  });
});

describe("Khmer font fallback", () => {
  it("adds the Khmer font only to text that contains Khmer", () => {
    expect(hasKhmer("កន្សែង")).toBe(true);
    expect(hasKhmer("\u19E0")).toBe(true); // Khmer symbols block
    expect(hasKhmer("Sok Vannak .10.10.2025")).toBe(false);
    expect(textFontFamily("Slow")).toBe("Academico");
    expect(textFontFamily("ខ្ញុំ")).toBe("Academico, Battambang");
    expect(textFontFamily("Song ខ្ញុំ")).toBe("Academico, Battambang");
  });

  it("knows when a sheet needs the Khmer font", () => {
    expect(docNeedsKhmerFont(sampleSheet())).toBe(false);
    expect(docNeedsKhmerFont(leadSheetSample())).toBe(true);
    const lyricOnly = barsDoc([{ melody: notes("C5/1:ខ្ញុំ") }]);
    expect(docNeedsKhmerFont(lyricOnly)).toBe(true);
  });
});

describe("transposition and editing with melody", () => {
  it("transposes melody pitches with the target key's spelling", () => {
    expect(transposePitch("D5", 2, "auto", { tonic: "E", mode: "minor" })).toBe("E5");
    expect(transposePitch("Bb4", 2, "auto", { tonic: "E", mode: "minor" })).toBe("C5");
    expect(transposePitch("B4", 1, "auto", { tonic: "C", mode: "major" })).toBe("C5");
    expect(transposePitch("C#5", -1, "flats")).toBe("C5");
    expect(transposePitch("A4", 1, "flats")).toBe("Bb4");
    expect(transposePitch("B6", 2)).toBe("C#6"); // above B6 moves down an octave
    const doc = transposeSheet(leadSheetSample(), 2);
    expect(doc.key).toEqual({ tonic: "E", mode: "minor" });
    expect(doc.sections[0].bars[1].melody![0].pitch).toBe("B4");
    expect(doc.sections[0].bars[1].chords[0].symbol).toBe("G");
  });

  it("updateBar sets and clears lead-sheet fields", () => {
    const doc = barsDoc([{}]);
    const set = updateBar(doc, 0, 0, { melody: notes("C5/1"), marks: ["segno"], volta: [1], rehearsal: " A ", repeatStart: true, repeatEnd: 2, text: "Ch" });
    const bar = set.sections[0].bars[0];
    expect(bar).toMatchObject({ marks: ["segno"], volta: [1], rehearsal: "A", repeatStart: true, repeatEnd: 2, text: "Ch" });
    expect(bar.melody).toHaveLength(1);
    const cleared = updateBar(set, 0, 0, { melody: null, marks: [], volta: [], rehearsal: "  ", repeatStart: false, repeatEnd: null, text: null });
    expect(Object.keys(cleared.sections[0].bars[0]).sort()).toEqual(["chords", "id"]);
    expect(() => parseSheetDocument(cleared)).not.toThrow();
  });
});
