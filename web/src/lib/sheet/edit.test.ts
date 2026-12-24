import { describe, expect, it } from "vitest";
import {
  addBar,
  addSection,
  duplicateSection,
  initHistory,
  moveSection,
  nextSectionLabel,
  pushHistory,
  redo,
  removeBar,
  removeSection,
  undo,
  updateBar,
  updateSection,
  validateBarChords,
} from "./edit";
import { emptySheet, parseSheetDocument } from "./model";
import { sampleSheet } from "./sample";

describe("section and bar editing", () => {
  it("adds sections with numbered labels and valid ids", () => {
    let doc = emptySheet("x");
    doc = addSection(doc, "VERSE");
    doc = addSection(doc, "CHORUS", 8);
    doc = addSection(doc, "VERSE");
    expect(doc.sections.map((s) => s.label)).toEqual(["Verse", "Chorus", "Verse 2"]);
    expect(doc.sections[1].bars).toHaveLength(8);
    expect(nextSectionLabel(doc, "VERSE")).toBe("Verse 3");
    const ids = doc.sections.flatMap((s) => [s.id, ...s.bars.map((b) => b.id)]);
    expect(new Set(ids).size).toBe(ids.length);
    expect(() => parseSheetDocument(doc)).not.toThrow();
  });

  it("moves, duplicates and removes sections without mutating", () => {
    const doc = sampleSheet();
    const before = JSON.stringify(doc);
    const moved = moveSection(doc, 0, 1);
    expect(moved.sections.map((s) => s.id).slice(0, 2)).toEqual(["verse", "intro"]);
    expect(moveSection(doc, 0, -1)).toBe(doc);
    const dup = duplicateSection(doc, 0);
    expect(dup.sections).toHaveLength(doc.sections.length + 1);
    expect(dup.sections[1].bars[0].chords[0].symbol).toBe("Dm");
    expect(dup.sections[1].id).not.toBe(dup.sections[0].id);
    expect(removeSection(doc, 0).sections[0].id).toBe("verse");
    expect(JSON.stringify(doc)).toBe(before);
  });

  it("clamps repeats and labels", () => {
    const doc = updateSection(sampleSheet(), 0, { repeat: 20, label: "x".repeat(100) });
    expect(doc.sections[0].repeat).toBe(8);
    expect(doc.sections[0].label).toHaveLength(60);
  });

  it("adds and removes bars", () => {
    const doc = sampleSheet();
    const added = addBar(doc, 0, 0);
    expect(added.sections[0].bars).toHaveLength(5);
    expect(added.sections[0].bars[1].chords).toEqual([]);
    expect(removeBar(added, 0, 1).sections[0].bars.map((b) => b.id)).toEqual(doc.sections[0].bars.map((b) => b.id));
  });

  it("sorts chords by beat and drops empty lyrics", () => {
    let doc = updateBar(sampleSheet(), 0, 0, { chords: [{ symbol: "G", beat: 3 }, { symbol: "C", beat: 1 }], lyrics: "la" });
    expect(doc.sections[0].bars[0].chords.map((c) => c.symbol)).toEqual(["C", "G"]);
    expect(doc.sections[0].bars[0].lyrics).toBe("la");
    doc = updateBar(doc, 0, 0, { lyrics: "  " });
    expect("lyrics" in doc.sections[0].bars[0]).toBe(false);
  });
});

describe("validateBarChords", () => {
  it("normalizes valid input", () => {
    const r = validateBarChords([{ symbol: "c-7", beat: 3 }, { symbol: "F#ø", beat: 1 }, { symbol: "nc", beat: 4 }], 4);
    expect(r).toEqual({ ok: true, chords: [{ symbol: "F#m7b5", beat: 1 }, { symbol: "Cm7", beat: 3 }, { symbol: "N.C.", beat: 4 }] });
  });

  it("reports bad symbols, beats and duplicates", () => {
    const r = validateBarChords([{ symbol: "Hm", beat: 1 }, { symbol: "C", beat: 5 }, { symbol: "", beat: 2 }, { symbol: "D", beat: 2.5 }, { symbol: "E", beat: 2.5 }], 4);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.issues.map((i) => i.index)).toEqual([0, 1, 2, 4]);
  });

  it("accepts half beats in compound bars", () => {
    expect(validateBarChords([{ symbol: "C", beat: 6.5 }], 6).ok).toBe(true);
    expect(validateBarChords([{ symbol: "C", beat: 7 }], 6).ok).toBe(false);
  });
});

describe("history", () => {
  it("undoes and redoes", () => {
    const a = sampleSheet();
    const b = { ...a, title: "B" };
    const c = { ...a, title: "C" };
    let h = initHistory(a);
    h = pushHistory(h, b);
    h = pushHistory(h, c);
    h = undo(h);
    expect(h.present.title).toBe("B");
    h = undo(h);
    expect(h.present).toBe(a);
    expect(undo(h)).toBe(h);
    h = redo(h);
    expect(h.present.title).toBe("B");
    h = pushHistory(h, { ...a, title: "D" });
    expect(h.future).toHaveLength(0);
    expect(redo(h)).toBe(h);
  });

  it("coalesces edits with the same key", () => {
    const a = sampleSheet();
    let h = initHistory(a);
    h = pushHistory(h, { ...a, title: "N" }, "title");
    h = pushHistory(h, { ...a, title: "No" }, "title");
    h = pushHistory(h, { ...a, title: "Now" }, "title");
    expect(h.past).toHaveLength(1);
    expect(undo(h).present).toBe(a);
  });
});
