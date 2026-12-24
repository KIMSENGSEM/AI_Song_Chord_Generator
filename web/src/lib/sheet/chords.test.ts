import { describe, expect, it } from "vitest";
import {
  formatKey,
  keyFifths,
  keySignatureSpec,
  normalizeChord,
  parseChord,
  parseKey,
  respellSheet,
  semitonesBetween,
  transposeChord,
  transposeKey,
  transposeSheet,
} from "./chords";
import { emptySheet, parseSheetDocument, type SheetDocument } from "./model";

describe("parseChord", () => {
  it.each([
    ["C", "C", "", undefined, "MAJOR"],
    ["Dm", "D", "m", undefined, "MINOR"],
    ["G7", "G", "7", undefined, "DOMINANT_7"],
    ["Fmaj7", "F", "maj7", undefined, "MAJOR_7"],
    ["Am7", "A", "m7", undefined, "MINOR_7"],
    ["Bdim", "B", "dim", undefined, "DIMINISHED"],
    ["Caug", "C", "aug", undefined, "AUGMENTED"],
    ["Dsus2", "D", "sus2", undefined, "SUS2"],
    ["Asus4", "A", "sus4", undefined, "SUS4"],
    ["E6", "E", "6", undefined, "MAJOR"],
    ["G9", "G", "9", undefined, "DOMINANT_7"],
    ["Cadd9", "C", "add9", undefined, "MAJOR"],
    ["C/E", "C", "", "E", "MAJOR"],
    ["F#m7b5", "F#", "m7b5", undefined, "DIMINISHED"],
    ["Bbmaj7", "Bb", "maj7", undefined, "MAJOR_7"],
    ["Ebm/Gb", "Eb", "m", "Gb", "MINOR"],
    ["D7sus4", "D", "7sus4", undefined, "SUS4"],
    ["C6/9", "C", "6/9", undefined, "MAJOR"],
    ["C6/9/E", "C", "6/9", "E", "MAJOR"],
    ["G7b9#11", "G", "7b9#11", undefined, "DOMINANT_7"],
    ["AmMaj7", "A", "mMaj7", undefined, "MINOR"],
    ["C5", "C", "5", undefined, "MAJOR"],
  ])("%s", (input, root, quality, bass, family) => {
    const c = parseChord(input);
    expect(c).not.toBeNull();
    expect(c!.root.letter + c!.root.accidental).toBe(root);
    expect(c!.quality).toBe(quality);
    expect(c!.bass && c!.bass.letter + c!.bass.accidental).toBe(bass);
    expect(c!.family).toBe(family);
  });

  it.each(["", "N.C.", "H", "%", "x", "C/H", "Cfoo", "C7zz", "123", "/E"])("rejects %j", (input) => {
    expect(parseChord(input)).toBeNull();
  });
});

describe("normalizeChord", () => {
  it.each([
    ["C-7", "Cm7"],
    ["Cmin7", "Cm7"],
    ["Cmi", "Cm"],
    ["CM7", "Cmaj7"],
    ["CMaj7", "Cmaj7"],
    ["CΔ7", "Cmaj7"],
    ["CΔ", "Cmaj7"],
    ["CM", "C"],
    ["Cmaj", "C"],
    ["Bø", "Bm7b5"],
    ["Bø7", "Bm7b5"],
    ["Bm7(b5)", "Bm7b5"],
    ["B°", "Bdim"],
    ["B°7", "Bdim7"],
    ["Bo7", "Bdim7"],
    ["C+", "Caug"],
    ["C+7", "Caug7"],
    ["C7+5", "C7#5"],
    ["C7-9", "C7b9"],
    ["Csus", "Csus4"],
    ["C7sus", "C7sus4"],
    ["C69", "C6/9"],
    ["Cm(maj7)", "CmMaj7"],
    ["CmM7", "CmMaj7"],
    ["E♭maj7", "Ebmaj7"],
    ["F♯m", "F#m"],
    ["am", "Am"],
    ["bb7", "Bb7"],
    ["C7(b9, #11)", "C7b9#11"],
    [" G / B ", "G/B"],
    ["G/B", "G/B"],
    ["G/b", "G/B"],
  ])("%s → %s", (input, expected) => {
    expect(normalizeChord(input)).toBe(expected);
  });
});

describe("transposeChord", () => {
  it("re-spells enharmonics: Bb ↔ A#", () => {
    expect(transposeChord("A#", 0, "flats")).toBe("Bb");
    expect(transposeChord("Bb", 0, "sharps")).toBe("A#");
    expect(transposeChord("Bbm7", 0, "sharps")).toBe("A#m7");
    expect(transposeChord("A#maj7", 0, "flats")).toBe("Bbmaj7");
  });

  it("moves slash bass with the chord: C/E → D/F#", () => {
    expect(transposeChord("C/E", 2)).toBe("D/F#");
    expect(transposeChord("C/E", 2, "auto", { tonic: "D", mode: "major" })).toBe("D/F#");
    expect(transposeChord("C/E", 2, "flats")).toBe("D/Gb");
  });

  it("keeps qualities: F#m7b5 up a semitone", () => {
    expect(transposeChord("F#m7b5", 1, "auto", { tonic: "C", mode: "minor" })).toBe("Gm7b5");
    expect(transposeChord("F#m7b5", -1, "sharps")).toBe("Fm7b5");
    expect(transposeChord("F#m7b5", 5, "auto", { tonic: "B", mode: "major" })).toBe("Bm7b5");
  });

  it("follows the key's accidental side in auto mode", () => {
    // F major is a flat key: A# would be wrong.
    expect(transposeChord("A", 1, "auto", { tonic: "F", mode: "major" })).toBe("Bb");
    // E major is a sharp key.
    expect(transposeChord("C", 1, "auto", { tonic: "E", mode: "major" })).toBe("C#");
    // D minor (1 flat).
    expect(transposeChord("C", 1, "auto", { tonic: "D", mode: "minor" })).toBe("Db");
  });

  it("keeps the writer's accidental style when no key is known", () => {
    expect(transposeChord("F#", 2)).toBe("G#");
    expect(transposeChord("Gb", 2)).toBe("Ab");
    expect(transposeChord("G", 3)).toBe("Bb");
  });

  it("normalizes while transposing", () => {
    expect(transposeChord("C-7", 2)).toBe("Dm7");
    expect(transposeChord("BØ", 0)).toBe("BØ"); // unparseable → unchanged
  });

  it("leaves unparseable symbols unchanged", () => {
    expect(transposeChord("N.C.", 5)).toBe("N.C.");
  });

  it("round-trips every chord ±12 and +n then -n", () => {
    const chords = [
      ["C", "auto"],
      ["C#m", "sharps"],
      ["Dbmaj7", "flats"],
      ["D7sus4", "auto"],
      ["Ebm7b5", "flats"],
      ["E/G#", "sharps"],
      ["F6/9", "auto"],
      ["F#dim7", "sharps"],
      ["Gadd9", "flats"],
      ["Abaug", "flats"],
      ["A9", "sharps"],
      ["Bbm/Db", "flats"],
      ["B13", "auto"],
    ] as const;
    for (const [ch, pref] of chords) {
      expect(transposeChord(ch, 12, pref)).toBe(normalizeChord(ch));
      expect(transposeChord(ch, -12, pref)).toBe(normalizeChord(ch));
      for (let n = -11; n <= 11; n++) {
        expect(transposeChord(transposeChord(ch, n, pref), -n, pref)).toBe(transposeChord(ch, 0, pref));
      }
    }
  });
});

describe("keys", () => {
  it("counts key signature accidentals with enharmonic spellings", () => {
    expect(keyFifths({ tonic: "C", mode: "major" })).toBe(0);
    expect(keyFifths({ tonic: "A", mode: "minor" })).toBe(0);
    expect(keyFifths({ tonic: "D", mode: "minor" })).toBe(-1);
    expect(keyFifths({ tonic: "F#", mode: "major" })).toBe(6);
    expect(keyFifths({ tonic: "Gb", mode: "major" })).toBe(-6);
    expect(keyFifths({ tonic: "D#", mode: "minor" })).toBe(6);
    expect(keyFifths({ tonic: "Eb", mode: "minor" })).toBe(-6);
    expect(keyFifths({ tonic: "C#", mode: "major" })).toBe(7);
    expect(keyFifths({ tonic: "A#", mode: "minor" })).toBe(7);
  });

  it("maps impossible signatures to a standard enharmonic for VexFlow", () => {
    expect(keySignatureSpec({ tonic: "D", mode: "minor" })).toBe("Dm");
    expect(keySignatureSpec({ tonic: "G#", mode: "major" })).toBe("Ab");
    expect(keySignatureSpec({ tonic: "Db", mode: "minor" })).toBe("C#m");
    expect(keySignatureSpec(undefined)).toBe("C");
  });

  it("transposes keys to conventional names", () => {
    expect(transposeKey({ tonic: "C", mode: "major" }, 1)).toEqual({ tonic: "Db", mode: "major" });
    expect(transposeKey({ tonic: "A", mode: "minor" }, 4)).toEqual({ tonic: "C#", mode: "minor" });
    expect(transposeKey({ tonic: "E", mode: "major" }, 2)).toEqual({ tonic: "F#", mode: "major" });
    expect(transposeKey({ tonic: "F", mode: "major" }, 1)).toEqual({ tonic: "Gb", mode: "major" });
    expect(transposeKey({ tonic: "D", mode: "minor" }, -2)).toEqual({ tonic: "C", mode: "minor" });
  });

  it("parses and formats keys", () => {
    expect(parseKey("Dm")).toEqual({ tonic: "D", mode: "minor" });
    expect(parseKey("f# minor")).toEqual({ tonic: "F#", mode: "minor" });
    expect(parseKey("Bb")).toEqual({ tonic: "Bb", mode: "major" });
    expect(parseKey("H")).toBeNull();
    expect(formatKey({ tonic: "Eb", mode: "minor" })).toBe("Ebm");
  });

  it("measures the shortest distance between keys", () => {
    expect(semitonesBetween({ tonic: "C", mode: "major" }, { tonic: "D", mode: "major" })).toBe(2);
    expect(semitonesBetween({ tonic: "C", mode: "major" }, { tonic: "Bb", mode: "major" })).toBe(-2);
    expect(semitonesBetween({ tonic: "C", mode: "major" }, { tonic: "F#", mode: "major" })).toBe(6);
  });
});

function sample(): SheetDocument {
  const doc = emptySheet("Test");
  doc.key = { tonic: "D", mode: "minor" };
  doc.sections = [
    {
      id: "s1",
      kind: "VERSE",
      label: "Verse",
      repeat: 1,
      bars: [
        { id: "b1", chords: [{ symbol: "Dm", beat: 1 }] },
        { id: "b2", chords: [{ symbol: "Bb", beat: 1 }, { symbol: "C/E", beat: 3 }] },
        { id: "b3", chords: [{ symbol: "N.C.", beat: 1 }] },
      ],
    },
  ];
  return parseSheetDocument(doc);
}

describe("transposeSheet", () => {
  it("transposes chords, key and the transpose counter", () => {
    const up = transposeSheet(sample(), 2);
    expect(up.key).toEqual({ tonic: "E", mode: "minor" });
    expect(up.transpose).toBe(2);
    const chords = up.sections[0].bars.flatMap((b) => b.chords.map((c) => c.symbol));
    expect(chords).toEqual(["Em", "C", "D/F#", "N.C."]);
  });

  it("spells for the new key (D minor → Eb minor uses flats)", () => {
    const up = transposeSheet(sample(), 1);
    expect(up.key).toEqual({ tonic: "Eb", mode: "minor" });
    expect(up.sections[0].bars[1].chords.map((c) => c.symbol)).toEqual(["B", "Db/F"]);
  });

  it("round-trips and keeps the counter inside the schema range", () => {
    let doc = sample();
    for (let i = 0; i < 15; i++) doc = transposeSheet(doc, 1);
    expect(doc.transpose).toBe(3);
    doc = transposeSheet(doc, -3);
    expect(doc.transpose).toBe(0);
    expect(doc.key).toEqual({ tonic: "D", mode: "minor" });
    expect(doc.sections[0].bars[1].chords.map((c) => c.symbol)).toEqual(["Bb", "C/E"]);
    expect(() => parseSheetDocument(transposeSheet(sample(), -11))).not.toThrow();
  });

  it("does not mutate the input", () => {
    const doc = sample();
    const before = JSON.stringify(doc);
    transposeSheet(doc, 5);
    expect(JSON.stringify(doc)).toBe(before);
  });

  it("re-spells with a new accidental preference without changing pitch", () => {
    const doc = respellSheet(sample(), "sharps");
    expect(doc.layout.accidentals).toBe("sharps");
    expect(doc.sections[0].bars[1].chords[0].symbol).toBe("A#");
  });
});
