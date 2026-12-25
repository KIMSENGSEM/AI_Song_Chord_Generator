import { describe, expect, it, beforeAll, afterAll } from "vitest";
import { renderChartPage } from "./chart";
import { updateBar } from "./edit";
import { nodeRenderEnv, renderSheetPdf, renderSheetSvgs } from "./export";
import { renderSymbolGuidePage } from "./guide";
import { emptyBarStyle, layoutSheet, simile2Roles, type LayoutBar } from "./layout";
import { parseMelodyText } from "./melody";
import { BAR_MARKS, parseSheetDocument, type Bar, type BarMark, type SheetDocument } from "./model";
import { renderNotationPage } from "./notation";
import { handwrittenStyleSample, symbolsSample } from "./sample";
import { KEYBOARD_REMINDERS, MARK_LABELS, MARK_TEXT, SMUFL, SYMBOL_GROUPS } from "./symbols";

// The page renderers draw through VexFlow, which needs a global document; production code installs one only
// for the duration of renderSheetSvgs (see withGlobalDocument), so these direct calls install it themselves.
beforeAll(() => {
  (globalThis as { document?: Document }).document = nodeRenderEnv().document;
});
afterAll(() => {
  delete (globalThis as { document?: Document }).document;
});

function melody(text: string) {
  const r = parseMelodyText(text);
  if (!r.ok) throw new Error(r.issues[0].message);
  return r.melody;
}

function doc(bars: Partial<Bar>[], opts: { key?: SheetDocument["key"]; layout?: Partial<SheetDocument["layout"]> } = {}): SheetDocument {
  return parseSheetDocument({
    schemaVersion: 1,
    title: "T",
    key: opts.key,
    timeSignature: { beats: 4, beatUnit: 4 },
    layout: { orientation: "PORTRAIT", barsPerSystem: 4, accidentals: "auto", fontScale: 1, style: "leadsheet", ...opts.layout },
    sections: [{ id: "s", kind: "OTHER", label: "Song", repeat: 1, bars: bars.map((b, i) => ({ id: `b${i}`, chords: [], ...b })) }],
  });
}

const count = (s: string, needle: string) => s.split(needle).length - 1;
const env = () => nodeRenderEnv();
const notationSvg = (d: SheetDocument) => renderNotationPage(env().document, d, layoutSheet(d, { kind: "NOTATION" }), 0).outerHTML;
const chartSvg = (d: SheetDocument) => renderChartPage(env().document, d, layoutSheet(d, { kind: "CHORD_ONLY" }), 0).outerHTML;
const bars = (d: SheetDocument, kind: "NOTATION" | "CHORD_ONLY" = "NOTATION"): LayoutBar[] =>
  layoutSheet(d, { kind }).pages.flatMap((p) => p.systems.flatMap((s) => s.bars));

/** What each bar mark prints: text (D.S. …) or a Bravura glyph. */
const EXPECT: Record<BarMark, string> = {
  segno: SMUFL.segno,
  coda: SMUFL.coda,
  toCoda: "To Coda",
  ds: "D.S.",
  dc: "D.C.",
  dsAlCoda: "D.S. al Coda",
  dcAlCoda: "D.C. al Coda",
  dcAlFine: "D.C. al Fine",
  dsAlFine: "D.S. al Fine",
  fine: "Fine",
  fermata: SMUFL.fermata,
};

describe("road-map marks", () => {
  it("every bar mark has an editor label and prints in notation and in the chord chart", () => {
    for (const mark of BAR_MARKS) {
      expect(MARK_LABELS[mark]).toBeTruthy();
      const d = doc([{ chords: [{ symbol: "C", beat: 1 }], marks: [mark] }, { chords: [{ symbol: "G", beat: 1 }] }]);
      expect(notationSvg(d), `notation ${mark}`).toContain(`>${EXPECT[mark]}<`);
      expect(chartSvg(d), `chart ${mark}`).toContain(`>${EXPECT[mark]}<`);
    }
    expect(MARK_TEXT.ds).toBe("D.S.");
    expect(MARK_TEXT.dc).toBe("D.C.");
  });

  it("chord charts reserve a row for marks and voltas only when needed and draw 1./2. brackets", () => {
    const plain = layoutSheet(doc([{ chords: [{ symbol: "C", beat: 1 }] }]), { kind: "CHORD_ONLY" }).pages[0].systems[0];
    expect(plain.hasMarkRow).toBeUndefined();
    const d = doc([
      { chords: [{ symbol: "C", beat: 1 }], repeatStart: true },
      { chords: [{ symbol: "F", beat: 1 }], volta: [1], repeatEnd: 2 },
      { chords: [{ symbol: "G", beat: 1 }], volta: [2] },
    ]);
    const sys = layoutSheet(d, { kind: "CHORD_ONLY" }).pages[0].systems[0];
    expect(sys.hasMarkRow).toBe(true);
    expect(sys.voltaY).toBeLessThan(sys.markY!);
    expect(sys.height).toBeGreaterThan(plain.height);
    const svg = chartSvg(d);
    expect(svg).toContain(">1.<");
    expect(svg).toContain(">2.<");
  });

  it("repeat start/end barlines print in notation (𝄆 … 𝄇) and charts", () => {
    const d = doc([{ chords: [{ symbol: "C", beat: 1 }], repeatStart: true }, { chords: [{ symbol: "G", beat: 1 }], repeatEnd: 2 }, { chords: [{ symbol: "C", beat: 1 }] }]);
    const lb = bars(d);
    expect(lb[0].repeatBegin).toBe(true);
    expect(lb[1].endBarline).toBe("repeat-end");
    // VexFlow draws each repeat dot as an arc path inside a barline group: 2 for 𝄆 + 2 for 𝄇.
    const barlines = notationSvg(d).match(/<g class="vf-stavebarline"[^]*?<\/g>/g) ?? [];
    expect(barlines.reduce((n, g) => n + count(g, " A2 2 0 0 0"), 0)).toBe(8); // two arcs per dot
    expect(bars(d, "CHORD_ONLY").map((b) => [b.repeatBegin, b.endBarline])).toEqual([
      [true, "single"],
      [false, "repeat-end"],
      [false, "end"],
    ]);
  });
});

describe("double barline and empty bars", () => {
  it("doubleBarEnd gives a double barline but never replaces a repeat or the final barline", () => {
    const d = doc([{ doubleBarEnd: true }, { repeatEnd: 2, doubleBarEnd: true }, { doubleBarEnd: true }]);
    expect(bars(d).map((b) => b.endBarline)).toEqual(["double", "repeat-end", "end"]);
    expect(bars(handwrittenStyleSample())[22].endBarline).toBe("double");
  });

  it("layout.emptyBars overrides the header-based default", () => {
    expect(emptyBarStyle(doc([], { layout: { header: "line" } }))).toBe("blank");
    expect(emptyBarStyle(doc([], { layout: { header: "line", emptyBars: "rest" } }))).toBe("rest");
    expect(emptyBarStyle(doc([], { layout: { emptyBars: "blank" } }))).toBe("blank");
    expect(emptyBarStyle(doc([], { layout: { emptyBars: "auto" } }))).toBe("rest");
    const withRest = doc([{ melody: melody("C5/1") }, {}], { layout: { header: "line", emptyBars: "rest" } });
    expect(notationSvg(withRest)).toContain(`>${SMUFL.restWhole}<`);
  });
});

describe("two-bar repeat (𝄎)", () => {
  it("marks the bar and the next one, keeps the pair on one system and draws one sign over the barline", () => {
    expect(simile2Roles([{ id: "a", chords: [] }, { id: "b", chords: [], simile2: true }, { id: "c", chords: [] }, { id: "d", chords: [] }])).toEqual([
      undefined,
      "first",
      "second",
      undefined,
    ]);
    const d = doc([
      { melody: melody("C5/1") },
      { melody: melody("D5/1") },
      { melody: melody("E5/1") },
      { chords: [{ symbol: "C", beat: 1 }], simile2: true, melody: melody("F5/1") },
      { melody: melody("G5/1") },
    ]);
    const layout = layoutSheet(d, { kind: "NOTATION" });
    const systems = layout.pages[0].systems;
    expect(systems[0].bars).toHaveLength(3); // bar 4 moved down to stay with bar 5
    const [first, second] = systems[1].bars;
    expect([first.simile2, second.simile2]).toEqual(["first", "second"]);
    const svg = renderNotationPage(env().document, d, layout, 0).outerHTML;
    expect(count(svg, `>${SMUFL.repeat2Bars}<`)).toBe(1);
    expect(count(svg, 'class="vf-stavenote"')).toBe(3); // the repeated pair draws no notes
    const x = Number(new RegExp(`x="([\\d.]+)"[^>]*>${SMUFL.repeat2Bars}<`).exec(svg)![1]) * layout.scale;
    expect(x).toBeLessThan(second.x);
    expect(x).toBeGreaterThan(first.x);
    expect(chartSvg(d)).toContain(`>${SMUFL.repeat2Bars}<`);
  });

  it("is editable (set / clear) like other bar flags", () => {
    const d = doc([{}, {}]);
    const on = updateBar(d, 0, 0, { simile2: true, doubleBarEnd: true });
    expect(on.sections[0].bars[0]).toMatchObject({ simile2: true, doubleBarEnd: true });
    const off = updateBar(on, 0, 0, { simile2: false, doubleBarEnd: null });
    expect(off.sections[0].bars[0].simile2).toBeUndefined();
    expect(off.sections[0].bars[0].doubleBarEnd).toBeUndefined();
  });
});

describe("accidentals, rests, staccato, tie, fermata", () => {
  const F = { tonic: "F", mode: "major" } as const;
  it("prints a natural when a pitch cancels the key signature (B4 in F major) and a flat when it returns", () => {
    const svg = notationSvg(doc([{ melody: melody("B4/4 Bb4/4 C5/2") }], { key: F }));
    expect(count(svg, `>${SMUFL.natural}<`)).toBe(1);
    expect(count(svg, `>${SMUFL.flat}<`)).toBe(2); // key signature + the Bb after the natural
  });

  it("prints a natural when a pitch cancels an earlier accidental in the same bar, not in the next bar", () => {
    const svg = notationSvg(doc([{ melody: melody("F#4/4 F4/4 r/2") }, { melody: melody("F4/1") }], { key: { tonic: "C", mode: "major" } }));
    expect(count(svg, `>${SMUFL.sharp}<`)).toBe(1);
    expect(count(svg, `>${SMUFL.natural}<`)).toBe(1);
  });

  it("no accidental for pitches in the key (Bb4 in F major)", () => {
    const svg = notationSvg(doc([{ melody: melody("Bb4/4 A4/4 G4/2") }], { key: F }));
    expect(count(svg, `>${SMUFL.flat}<`)).toBe(1); // only the key signature
    expect(svg).not.toContain(`>${SMUFL.natural}<`);
  });

  it("draws rests, staccato dots, ties and fermatas", () => {
    const svg = notationSvg(doc([{ melody: melody("C5/4!stacc D5/4!stacc E5/2~") }, { melody: melody("E5/2 r/4 r/4") }, { melody: melody("r/1") }, { melody: melody("C5/1!ferm") }]));
    // Staccato: VexFlow draws "a." with the staccato dot glyph (no dotted notes here, so this is the articulation).
    expect(svg).toMatch(/>[\uE4A2\uE4A3\uE1E7]</);
    expect(svg).toContain("vf-stavetie");
    expect(svg).toContain(`>${SMUFL.restWhole}<`);
    expect(svg).toContain(">\uE4E5<"); // quarter rest
    expect(svg).toMatch(/>[\uE4C0\uE4C1]</);
  });
});

describe("symbols sample and guide", () => {
  it("symbolsSample uses every symbol at least once", () => {
    const d = symbolsSample();
    const all = d.sections[0].bars;
    const marks = new Set(all.flatMap((b) => b.marks ?? []));
    for (const m of ["segno", "coda", "toCoda", "dsAlCoda", "ds", "dc", "dcAlFine", "fine", "fermata"] as const) expect(marks.has(m), m).toBe(true);
    expect(all.some((b) => b.repeatStart) && all.some((b) => b.repeatEnd)).toBe(true);
    expect(all.some((b) => b.volta?.[0] === 1) && all.some((b) => b.volta?.[0] === 2)).toBe(true);
    expect(all.some((b) => b.simile) && all.some((b) => b.simile2) && all.some((b) => b.doubleBarEnd)).toBe(true);
    const notes = all.flatMap((b) => b.melody ?? []);
    expect(notes.some((n) => n.pitch === null)).toBe(true);
    expect(notes.some((n) => n.tie)).toBe(true);
    expect(notes.some((n) => n.articulation === "staccato")).toBe(true);
    expect(notes.some((n) => n.articulation === "fermata")).toBe(true);
    const svg = notationSvg(d);
    for (const g of [SMUFL.segno, SMUFL.coda, SMUFL.repeat1Bar, SMUFL.repeat2Bars, SMUFL.sharp, SMUFL.flat, SMUFL.natural, SMUFL.restWhole]) expect(svg).toContain(`>${g}<`);
    for (const t of ["To Coda", "D.S. al Coda", "D.S.", "D.C.", "D.C. al Fine", "Fine", "1.", "2."]) expect(svg).toContain(`>${t}<`);
  });

  it("the guide covers the user's list with Khmer meanings and keyboard reminders", () => {
    const names = SYMBOL_GROUPS.flatMap((g) => g.entries.map((e) => e.name));
    for (const n of ["Start Repeat", "End Repeat", "Repeat Section", "Segno", "Coda", "Dal Segno", "Da Capo", "Dal Segno al Coda", "Da Capo al Fine", "Repeat Measure (%)", "Two-bar Repeat", "Fine", "First / Second Ending", "Fermata", "Rest", "Sharp", "Flat", "Natural", "Staccato", "Tie"]) {
      expect(names).toContain(n);
    }
    expect(SYMBOL_GROUPS.flatMap((g) => g.entries).every((e) => /[\u1780-\u17FF]/.test(e.khmer))).toBe(true);
    expect(KEYBOARD_REMINDERS.map((r) => r.term)).toEqual(["Repeat", "D.S.", "D.C.", "Coda", "Fine", "%"]);
  });

  it("renders the guide page with glyphs and Khmer text, and appends it to exports on request", async () => {
    const d = symbolsSample();
    const layout = layoutSheet(d, { kind: "NOTATION" });
    const page = renderSymbolGuidePage(env().document, layout).outerHTML;
    expect(page).toContain(">ត្រឡប់ទៅ Segno<");
    expect(page).toContain(`>${SMUFL.repeat2Bars}<`);
    expect(page).toMatch(/font-family="Academico, Battambang"[^>]*>លេងតួមុនម្ដងទៀត</);
    const plain = renderSheetSvgs(d, { kind: "NOTATION" }).svgs.length;
    const { svgs } = renderSheetSvgs(d, { kind: "NOTATION", symbolGuide: true });
    expect(svgs).toHaveLength(plain + 1);
    expect(svgs[svgs.length - 1]).not.toContain("<text"); // all text exported as paths (Khmer shaped)
    const pdf = await renderSheetPdf(d, { kind: "CHORD_ONLY", symbolGuide: true });
    expect(pdf.pageCount).toBe(layoutSheet(d, { kind: "CHORD_ONLY" }).pages.length + 1);
  });
});
