import { describe, expect, it } from "vitest";
import { confidenceLevel, formatBpm, formatKey, formatMs, formatPercent, melodyNoteCount, sectionLabel } from "./format";

describe("analysis formatting", () => {
  it.each([
    [0, "0:00"],
    [999, "0:00"],
    [83_500, "1:23"],
    [600_000, "10:00"],
    [3_723_000, "1:02:03"],
    [-5, "0:00"],
    [Number.NaN, "0:00"],
  ])("formatMs(%s) = %s", (ms, out) => expect(formatMs(ms)).toBe(out));

  it("labels sections", () => {
    expect(sectionLabel("VERSE", 2, 3)).toBe("Verse 2");
    expect(sectionLabel("CHORUS", 1, 1)).toBe("Chorus");
    expect(sectionLabel("PRE_CHORUS", 1, 2)).toBe("Pre-Chorus 1");
  });

  it("buckets confidence", () => {
    expect(confidenceLevel(0.9)).toBe("high");
    expect(confidenceLevel(0.4)).toBe("medium");
    expect(confidenceLevel(0.1)).toBe("low");
    expect(confidenceLevel(null)).toBeNull();
    expect(formatPercent(0.734)).toBe("73%");
    expect(formatPercent(undefined)).toBeNull();
  });

  it("formats key and bpm", () => {
    expect(formatKey("D minor")).toBe("D minor");
    expect(formatKey(null)).toBeNull();
    expect(formatBpm(95.6)).toBe("96");
    expect(formatBpm(null)).toBeNull();
  });
});

describe("melodyNoteCount", () => {
  it("counts melody events in the raw result and is null for older analyses", () => {
    expect(melodyNoteCount({ melody: [{ startMs: 0, endMs: 1, midi: 60 }, { startMs: 1, endMs: 2, midi: 62 }] })).toBe(2);
    expect(melodyNoteCount({ melody: [] })).toBe(0);
    expect(melodyNoteCount({ chords: [] })).toBeNull();
    expect(melodyNoteCount(null)).toBeNull();
    expect(melodyNoteCount("x")).toBeNull();
  });
});
