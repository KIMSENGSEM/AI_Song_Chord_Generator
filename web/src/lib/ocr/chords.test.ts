import { describe, expect, it } from "vitest";
import { classifyLine, classifyToken, editDistance, parseChordToken, parseSectionMarker, parseSheetMeta, repairChordToken } from "./chords";

const norm = (s: string) => parseChordToken(s)?.normalized ?? null;

describe("parseChordToken", () => {
  it.each([
    ["C", "C"],
    ["Dm", "Dm"],
    ["Bb", "Bb"],
    ["F#m7", "F#m7"],
    ["B♭maj7", "Bbmaj7"],
    ["C♯m", "C#m"],
    ["Cmaj7", "Cmaj7"],
    ["CM7", "Cmaj7"],
    ["CΔ", "Cmaj7"],
    ["CΔ7", "Cmaj7"],
    ["Cmaj", "C"],
    ["Cmin7", "Cm7"],
    ["C-7", "Cm7"],
    ["Bm7b5", "Bm7b5"],
    ["Bø", "Bm7b5"],
    ["Bø7", "Bm7b5"],
    ["Bdim", "Bdim"],
    ["B°", "Bdim"],
    ["B°7", "Bdim7"],
    ["Bdim7", "Bdim7"],
    ["Caug", "Caug"],
    ["C+", "Caug"],
    ["Gsus", "Gsus4"],
    ["Gsus4", "Gsus4"],
    ["Gsus2", "Gsus2"],
    ["G7sus4", "G7sus4"],
    ["Cadd9", "Cadd9"],
    ["C6/9", "C69"],
    ["C7(b9)", "C7b9"],
    ["C7#9", "C7#9"],
    ["C7+5", "C7#5"],
    ["Am(maj7)", "Ammaj7"],
    ["AmM7", "Ammaj7"],
    ["D/F#", "D/F#"],
    ["F/A", "F/A"],
    ["Am7/G", "Am7/G"],
    ["E5", "E5"],
    ["C13", "C13"],
  ])("%s → %s", (raw, expected) => {
    expect(norm(raw)).toBe(expected);
  });

  it.each(["the", "Hello", "a", "am", "Dim", "Bad", "Each", "H7", "Cx", "C/x", "C7(b9", "", "Go", "Be", "Add", "Cmajor"])(
    "rejects %j",
    (raw) => {
      expect(parseChordToken(raw)).toBeNull();
    },
  );

  it("returns root, suffix and bass", () => {
    expect(parseChordToken("Bbm7/Ab")).toEqual({ normalized: "Bbm7/Ab", root: "Bb", suffix: "m7", bass: "Ab" });
  });
});

describe("classifyToken", () => {
  it("recognizes separators, repeats and fillers", () => {
    expect(classifyToken("|").role).toBe("separator");
    expect(classifyToken("||").role).toBe("separator");
    expect(classifyToken("%").role).toBe("repeat");
    expect(classifyToken("/").role).toBe("filler");
    expect(classifyToken("x2").role).toBe("filler");
  });
  it("strips glued bar lines and punctuation", () => {
    const t = classifyToken("|G");
    expect(t).toMatchObject({ role: "chord", text: "G", leadingBar: true });
    expect(classifyToken("C|")).toMatchObject({ role: "chord", text: "C", trailingBar: true });
    expect(classifyToken("(Am)")).toMatchObject({ role: "chord", text: "Am" });
    expect(classifyToken("G,")).toMatchObject({ role: "chord", text: "G" });
  });
});

describe("classifyLine", () => {
  it("accepts chord-only lines", () => {
    expect(classifyLine(["Dm", "Bb", "F", "C"]).isChordLine).toBe(true);
    expect(classifyLine(["|", "G", "|", "%", "|", "C", "|"]).isChordLine).toBe(true);
    expect(classifyLine(["A"]).isChordLine).toBe(true);
    expect(classifyLine(["A", "D", "E"]).isChordLine).toBe(true);
  });
  it("rejects lyric lines even when they contain chord-like words", () => {
    expect(classifyLine(["Am", "I", "the", "one"]).isChordLine).toBe(false);
    expect(classifyLine(["A", "day", "in", "the", "life"]).isChordLine).toBe(false);
    expect(classifyLine(["Am", "|", "the", "one"]).isChordLine).toBe(false);
  });
  it("demotes chord tokens inside lyric lines to words", () => {
    const res = classifyLine(["A", "Bb", "day", "and", "night"]);
    expect(res.isChordLine).toBe(false);
    expect(res.tokens.every((t) => t.role !== "chord")).toBe(true);
  });
  it("needs an unambiguous chord when the line mixes chords and words", () => {
    // "Am A" with a stray word: 2/3 chords but both ambiguous → lyrics
    expect(classifyLine(["Am", "A", "dream"]).isChordLine).toBe(false);
    // Clear chord line with one OCR-garbage token
    expect(classifyLine(["G", "D", "Em", "C", "xyz"]).isChordLine).toBe(true);
  });
});

describe("parseSectionMarker", () => {
  it.each([
    [["Intro"], "INTRO", "Intro", 1],
    [["Verse", "2:"], "VERSE", "Verse 2", 2],
    [["[Chorus]"], "CHORUS", "Chorus", 1],
    [["(Bridge)"], "BRIDGE", "Bridge", 1],
    [["V1"], "VERSE", "Verse 1", 1],
    [["Pre-Chorus"], "PRE_CHORUS", "Pre-Chorus", 1],
    [["Pre", "Chorus"], "PRE_CHORUS", "Pre-Chorus", 2],
    [["Outro:"], "OUTRO", "Outro", 1],
    [["Chorus", "G", "D"], "CHORUS", "Chorus", 1],
    [["[erse]"], "VERSE", "Verse", 1],
  ] as const)("%j", (tokens, kind, label, consumed) => {
    expect(parseSectionMarker([...tokens])).toEqual({ section: { kind, label }, consumed });
  });
  it("does not treat chords or lyric words as markers", () => {
    expect(parseSectionMarker(["C", "G"])).toBeNull();
    expect(parseSectionMarker(["V"])).toBeNull();
    expect(parseSectionMarker(["Walking", "down"])).toBeNull();
    // fuzzy matching only when the token stands alone or is bracketed
    expect(parseSectionMarker(["Verge", "of", "tears"])).toBeNull();
  });
});

describe("parseSheetMeta", () => {
  it("reads key, tempo and time signature", () => {
    expect(parseSheetMeta("Key: Dm    Tempo 96")).toEqual({ key: { tonic: "D", mode: "minor" }, bpm: 96 });
    expect(parseSheetMeta("Key of Bb  120 bpm  3/4")).toEqual({ key: { tonic: "Bb", mode: "major" }, bpm: 120, timeSignature: { beats: 3, beatUnit: 4 } });
    expect(parseSheetMeta("Walking down the road")).toEqual({});
  });
});

it("editDistance", () => {
  expect(editDistance("verse", "erse")).toBe(1);
  expect(editDistance("chorus", "chorus")).toBe(0);
  expect(editDistance("abc", "xyz")).toBe(3);
});

describe("OCR confusion repair", () => {
  it("repairs n→m, rn→m, p→b and mai→maj", () => {
    expect(repairChordToken("An")).toBe("Am");
    expect(repairChordToken("Ern7")).toBe("Em7");
    expect(repairChordToken("Apmai7")).toBe("Abmaj7");
    expect(repairChordToken("Fn")).toBe("Fm");
    expect(repairChordToken("And")).toBeNull();
    expect(repairChordToken("Anna")).toBeNull();
    expect(repairChordToken("hello")).toBeNull();
  });

  it("recovers misread chords on lines with real chord evidence", () => {
    const line = classifyLine(["F", "|", "G", "|", "Bm", "|", "An"]);
    expect(line.isChordLine).toBe(true);
    expect(line.tokens.filter((t) => t.role === "chord").map((t) => t.text)).toEqual(["F", "G", "Bm", "Am"]);
    const barsOnly = classifyLine(["|", "An", "|", "C"]);
    expect(barsOnly.isChordLine).toBe(true);
    expect(barsOnly.tokens.find((t) => t.text === "Am")?.role).toBe("chord");
  });

  it("does not turn lyrics into chords", () => {
    expect(classifyLine(["An", "old", "man", "came", "home"]).isChordLine).toBe(false);
    expect(classifyLine(["An"]).isChordLine).toBe(false);
  });
});
