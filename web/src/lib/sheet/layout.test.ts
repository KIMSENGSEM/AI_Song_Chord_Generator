import { describe, expect, it } from "vitest";
import { A4, beatX, layoutSheet, pageSize } from "./layout";
import { emptySheet, type SheetDocument } from "./model";
import { sampleSheet } from "./sample";

function allBars(doc: SheetDocument, kind: "NOTATION" | "CHORD_ONLY" = "NOTATION") {
  return layoutSheet(doc, { kind }).pages.flatMap((p) => p.systems.flatMap((s) => s.bars));
}

describe("layoutSheet", () => {
  it("is deterministic", () => {
    const a = layoutSheet(sampleSheet(), { kind: "NOTATION" });
    const b = layoutSheet(sampleSheet(), { kind: "NOTATION" });
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
  });

  it("numbers every bar once, in order", () => {
    const bars = allBars(sampleSheet());
    expect(bars).toHaveLength(32);
    expect(bars.map((b) => b.measure)).toEqual(Array.from({ length: 32 }, (_, i) => i + 1));
  });

  it("modern style starts each section on a new system and labels its first bar", () => {
    const doc = sampleSheet();
    doc.layout.style = "modern";
    doc.layout.barsPerSystem = 3;
    const layout = layoutSheet(doc, { kind: "NOTATION" });
    const systems = layout.pages.flatMap((p) => p.systems);
    const starts = systems.filter((s) => s.startsSection).map((s) => s.bars[0].sectionLabel);
    expect(starts).toEqual(["Intro", "Verse", "Chorus", "Bridge", "Outro"]);
    for (const s of systems) expect(s.bars.length).toBeLessThanOrEqual(3);
  });

  it("marks repeats, section ends and the final bar", () => {
    const bars = allBars(sampleSheet());
    const verse = bars.filter((b) => b.sectionIndex === 1);
    expect(verse[0].repeatBegin).toBe(true);
    expect(verse[7].endBarline).toBe("repeat-end");
    expect(verse[7].repeatTimes).toBe(2);
    expect(bars[3].endBarline).toBe("double"); // end of intro
    expect(bars[31].endBarline).toBe("end");
    expect(bars.filter((b) => b.repeatBegin)).toHaveLength(1);
  });

  it("only the first system carries the time signature; every system has clef and key", () => {
    const systems = layoutSheet(sampleSheet(), { kind: "NOTATION" }).pages.flatMap((p) => p.systems);
    expect(systems[0].showTime).toBe(true);
    expect(systems.slice(1).every((s) => !s.showTime)).toBe(true);
    expect(systems.every((s) => s.showClef && s.showKey)).toBe(true);
    expect(systems[0].prefixWidth).toBeGreaterThan(systems[1].prefixWidth);
  });

  it("keeps bars inside the margins and aligned to a grid", () => {
    const layout = layoutSheet(sampleSheet(), { kind: "CHORD_ONLY" });
    for (const page of layout.pages)
      for (const sys of page.systems) {
        const last = sys.bars[sys.bars.length - 1];
        expect(sys.bars[0].x).toBeCloseTo(layout.page.margin);
        expect(last.x + last.width).toBeLessThanOrEqual(layout.page.width - layout.page.margin + 0.01);
        expect(sys.y + sys.height).toBeLessThanOrEqual(layout.page.height - layout.page.margin - layout.footerHeight + 0.01);
      }
  });

  it("paginates long sheets without splitting systems, header only on page 1", () => {
    const doc = sampleSheet();
    doc.sections = [...doc.sections, ...doc.sections, ...doc.sections].map((s, i) => ({ ...s, id: `${s.id}-${i}` }));
    const layout = layoutSheet(doc, { kind: "NOTATION" });
    expect(layout.pages.length).toBeGreaterThan(1);
    expect(layout.pages[0].hasHeader).toBe(true);
    expect(layout.pages.slice(1).every((p) => !p.hasHeader)).toBe(true);
    expect(layout.pages.map((p) => p.number)).toEqual(layout.pages.map((_, i) => i + 1));
    const count = layout.pages.reduce((n, p) => n + p.systems.reduce((m, s) => m + s.bars.length, 0), 0);
    expect(count).toBe(96);
    // Page 2 starts at the top margin.
    expect(layout.pages[1].systems[0].y).toBe(layout.page.margin);
  });

  it("honours orientation, bars per system and font scale", () => {
    const doc = sampleSheet();
    const land = layoutSheet(doc, { kind: "CHORD_ONLY", orientation: "LANDSCAPE", barsPerSystem: 8 });
    expect(land.page.width).toBeCloseTo(A4.height);
    expect(land.pages[0].systems[0].bars).toHaveLength(4); // intro has only 4 bars
    expect(land.pages[0].systems[1].bars).toHaveLength(8);
    const big = layoutSheet(doc, { kind: "NOTATION", fontScale: 1.5 });
    const small = layoutSheet(doc, { kind: "NOTATION", fontScale: 0.8 });
    expect(big.pages.length).toBeGreaterThanOrEqual(small.pages.length);
    expect(big.scale).toBeGreaterThan(small.scale);
  });

  it("reserves lyric room only where lyrics exist", () => {
    const systems = layoutSheet(sampleSheet(), { kind: "CHORD_ONLY" }).pages.flatMap((p) => p.systems);
    expect(systems.filter((s) => s.hasLyrics)).toHaveLength(1);
  });

  it("handles an empty sheet with a single header page", () => {
    const layout = layoutSheet(emptySheet("Blank"), { kind: "NOTATION" });
    expect(layout.pages).toHaveLength(1);
    expect(layout.pages[0].systems).toHaveLength(0);
    expect(layout.totalBars).toBe(0);
  });

  it("places beats proportionally", () => {
    const bar = { x: 100, width: 112 };
    expect(beatX(bar, 1, 4, 6)).toBe(106);
    expect(beatX(bar, 3, 4, 6)).toBe(156);
    expect(beatX(bar, 99, 4, 6)).toBe(206);
  });

  it("uses A4 page sizes", () => {
    expect(pageSize("PORTRAIT")).toEqual({ width: 595.28, height: 841.89 });
    expect(pageSize("LANDSCAPE")).toEqual({ width: 841.89, height: 595.28 });
  });
});
