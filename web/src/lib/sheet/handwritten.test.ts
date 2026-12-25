import { describe, expect, it, beforeAll, afterAll } from "vitest";
import { renderChartPage } from "./chart";
import { splitHoldSuffix, transposeChord, transposeSheet } from "./chords";
import { updateBar, validateBarChords } from "./edit";
import { nodeRenderEnv, renderSheetPdf, renderSheetPng, renderSheetSvgs } from "./export";
import { emptyBarStyle, HEADER_DEFAULT_LABELS, labelled, layoutSheet, lineHeader, lineHeaderText, metronomeMark, NOTATION_ROWS } from "./layout";
import { parseMelodyText } from "./melody";
import { parseSheetDocument, type Bar, type SheetDocument } from "./model";
import { renderNotationPage } from "./notation";
import { handwrittenStyleSample, leadSheetSample } from "./sample";
import { docNeedsKhmerFont } from "./text-fonts";

// The page renderers draw through VexFlow, which needs a global document; production code installs one only
// for the duration of renderSheetSvgs (see withGlobalDocument), so these direct calls install it themselves.
beforeAll(() => {
  (globalThis as { document?: Document }).document = nodeRenderEnv().document;
});
afterAll(() => {
  delete (globalThis as { document?: Document }).document;
});

function doc(over: Partial<SheetDocument> = {}, layout: Partial<SheetDocument["layout"]> = {}, bars: Partial<Bar>[] = [{ chords: [{ symbol: "G", beat: 1 }] }]): SheetDocument {
  return parseSheetDocument({
    schemaVersion: 1,
    title: "Song",
    timeSignature: { beats: 4, beatUnit: 4 },
    layout: { orientation: "PORTRAIT", barsPerSystem: 4, accidentals: "auto", fontScale: 1, style: "leadsheet", ...layout },
    sections: [{ id: "s", kind: "OTHER", label: "Song", repeat: 1, bars: bars.map((b, i) => ({ id: `b${i}`, chords: [], ...b })) }],
    ...over,
  });
}

function melody(text: string) {
  const r = parseMelodyText(text);
  if (!r.ok) throw new Error(r.issues[0].message);
  return r.melody;
}

const count = (s: string, needle: string) => s.split(needle).length - 1;

describe("one-line header composition", () => {
  it("prints labels, arranger, note, metronome mark, title and singer in order", () => {
    const h = lineHeader(handwrittenStyleSample());
    expect(h.left).toEqual([{ label: "សម្រួលតន្ត្រី", value: "Arranger name" }, { value: "Tel: 000 000 000" }]);
    expect(h.tempo).toEqual({ text: undefined, bpm: 103 });
    expect(h.title).toEqual({ label: "បទ", value: "ចម្រៀងគំរូ" });
    expect(h.right).toEqual({ label: "ច្រៀង", value: "BOL.BEGAIN" });
    expect(lineHeaderText(h)).toBe("សម្រួលតន្ត្រី: Arranger name  Tel: 000 000 000  (\u2669 = 103)  បទ: ចម្រៀងគំរូ  ច្រៀង: BOL.BEGAIN");
  });

  it("uses default labels when none are set, and no title label by default", () => {
    const h = lineHeader(doc({ arranger: "A. Person", singer: "Sok" }, { header: "line" }));
    expect(h.left[0].label).toBe(HEADER_DEFAULT_LABELS.arranger);
    expect(h.right?.label).toBe(HEADER_DEFAULT_LABELS.singer);
    expect(h.title.label).toBeUndefined();
    expect(lineHeaderText(h)).toBe("Arr.: A. Person  Song  Singer: Sok");
  });

  it("leaves out missing fields with their labels, and an empty label means no label", () => {
    const h = lineHeader(doc({ arrangerLabel: "សម្រួលតន្ត្រី", singerLabel: "ច្រៀង", headerNote: "   " }, { header: "line" }));
    expect(h.left).toEqual([]);
    expect(h.right).toBeUndefined();
    expect(h.tempo).toBeUndefined();
    expect(lineHeaderText(h)).toBe("Song");
    const bare = lineHeader(doc({ singer: "Sok", singerLabel: "" }));
    expect(bare.right).toEqual({ label: undefined, value: "Sok" });
  });

  it("falls back to the artist for the singer and does not double a typed colon", () => {
    const h = lineHeader(doc({ artist: "Band", titleLabel: "បទ:", arranger: "X", arrangerLabel: "Arranged by：" }));
    expect(h.right?.value).toBe("Band");
    expect(h.title.label).toBe("បទ");
    expect(h.left[0].label).toBe("Arranged by");
    expect(labelled("បទ:", "T")).toBe("បទ: T");
    expect(labelled(undefined, "T")).toBe("T");
  });

  it("lays out one header line normally and two when the header is too long", () => {
    const short = layoutSheet(handwrittenStyleSample(), { kind: "NOTATION" });
    expect(short.header).toBe("line");
    expect(short.headerLines).toBe(1);
    const long = handwrittenStyleSample();
    long.title = "ចម្រៀងគំរូ ".repeat(12).trim();
    long.headerNote = "Tel: 000 000 000 / 000 000 000 / 000 000 000";
    const ll = layoutSheet(long, { kind: "NOTATION" });
    expect(ll.headerLines).toBe(2);
    expect(ll.headerHeight).toBeGreaterThan(short.headerHeight);
    expect(ll.pages[0].systems[0].y).toBeGreaterThan(short.pages[0].systems[0].y);
    // The centred header is unchanged by the new fields.
    expect(layoutSheet(leadSheetSample(), { kind: "NOTATION" }).headerLines).toBe(0);
  });

  it("draws every header item and the singer right of the title, also when shrunk", () => {
    const env = nodeRenderEnv();
    for (const title of ["ចម្រៀងគំរូ", "A really long title that keeps going and going ".repeat(3).trim()]) {
      const d = handwrittenStyleSample();
      d.title = title;
      d.layout.orientation = "PORTRAIT";
      const layout = layoutSheet(d, { kind: "NOTATION" });
      const svg = renderNotationPage(env.document, d, layout, 0).outerHTML;
      for (const s of ["សម្រួលតន្ត្រី:", "Arranger name", "Tel: 000 000 000", "បទ:", title, "ច្រៀង:", "BOL.BEGAIN", " = 103)"]) expect(svg).toContain(`>${s}<`);
      const x = (text: string) => Number(new RegExp(`<text[^>]*x="([\\d.]+)"[^>]*>${text}<`).exec(svg)![1]);
      const y = (text: string) => Number(new RegExp(`<text[^>]*y="([\\d.]+)"[^>]*>${text}<`).exec(svg)![1]);
      if (layout.headerLines === 1) expect(x("BOL.BEGAIN")).toBeGreaterThan(x(title));
      else expect(y(title)).toBeGreaterThan(y("BOL.BEGAIN"));
    }
  });
});

describe("metronome mark", () => {
  it("is printed only when switched on and a tempo is set", () => {
    expect(metronomeMark(doc({ bpm: 103 }))).toBeUndefined();
    expect(metronomeMark(doc({}, { tempoMark: true }))).toBeUndefined();
    expect(metronomeMark(doc({ bpm: 102.6 }, { tempoMark: true }))).toEqual({ bpm: 103, text: "\u2669 = 103" });
  });

  it("follows the tempo text in the centred header and sits in parentheses in the line header", () => {
    const env = nodeRenderEnv();
    const centred = doc({ bpm: 96, tempoText: "Slow" }, { tempoMark: true });
    const svg = renderNotationPage(env.document, centred, layoutSheet(centred, { kind: "NOTATION" }), 0).outerHTML;
    expect(svg).toContain(">Slow<");
    expect(svg).toContain(">\uECA5<"); // Bravura quarter note
    expect(svg).toContain("> = 96)<");
    const off = doc({ bpm: 96, tempoText: "Slow" });
    expect(renderNotationPage(env.document, off, layoutSheet(off, { kind: "NOTATION" }), 0).outerHTML).not.toContain("\uECA5");
    const line = doc({ bpm: 96 }, { tempoMark: true, header: "line" });
    const lsvg = renderNotationPage(env.document, line, layoutSheet(line, { kind: "NOTATION" }), 0).outerHTML;
    expect(lsvg).toContain(">(<");
    expect(lsvg).toContain("> = 96)<");
  });
});

describe("simile bars", () => {
  const bars: Partial<Bar>[] = [
    { chords: [{ symbol: "G", beat: 1 }], melody: melody("G4/4 A4/4 B4/4 C5/4") },
    { chords: [{ symbol: "Em", beat: 1 }], simile: true, melody: melody("E5/1") },
  ];

  it("draws the one-bar repeat sign instead of notes, keeping the chords", () => {
    const env = nodeRenderEnv();
    const d = doc({}, {}, bars);
    const svg = renderNotationPage(env.document, d, layoutSheet(d, { kind: "NOTATION" }), 0).outerHTML;
    expect(count(svg, ">\uE500<")).toBe(1);
    expect(count(svg, 'class="vf-stavenote"')).toBe(4); // only bar 1's notes; the simile bar's melody is not drawn
    expect(svg).toMatch(/>Em</);
  });

  it("shows % in chord charts and survives editing", () => {
    const env = nodeRenderEnv();
    const d = doc({}, {}, [{ chords: [{ symbol: "G", beat: 1 }] }, { simile: true }, { chords: [{ symbol: "%", beat: 1 }] }]);
    const svg = renderChartPage(env.document, d, layoutSheet(d, { kind: "CHORD_ONLY" }), 0).outerHTML;
    expect(count(svg, ">%<")).toBe(2);
    const edited = updateBar(d, 0, 1, { simile: null, cue: "BASS" });
    expect(edited.sections[0].bars[1].simile).toBeUndefined();
    expect(edited.sections[0].bars[1].cue).toBe("BASS");
    expect(updateBar(edited, 0, 1, { cue: " " }).sections[0].bars[1].cue).toBeUndefined();
  });
});

describe("cues below the staff", () => {
  it("reserves a cue row below the notes and above lyrics, only when a bar has a cue", () => {
    const plain = layoutSheet(doc(), { kind: "NOTATION" }).pages[0].systems[0];
    expect(plain.cueY).toBeUndefined();
    expect(plain.hasCues).toBe(false);
    const d = doc({}, {}, [
      { chords: [{ symbol: "G", beat: 1 }], cue: "OR+VIO", melody: melody("D4/1") },
      { chords: [{ symbol: "C", beat: 1 }], lyrics: "words" },
    ]);
    const layout = layoutSheet(d, { kind: "NOTATION" });
    const sys = layout.pages[0].systems[0];
    const staffBottom = sys.staffY + NOTATION_ROWS.staff * layout.scale;
    expect(sys.cueY).toBeGreaterThan(staffBottom + 8 * layout.scale); // clear of the low D4 below the staff
    expect(sys.lyricY).toBeGreaterThan(sys.cueY!);
    expect(sys.y + sys.height).toBeGreaterThan(sys.lyricY);
    const env = nodeRenderEnv();
    const svg = renderNotationPage(env.document, d, layout, 0).outerHTML;
    const m = /<text[^>]*x="([\d.]+)"[^>]*y="([\d.]+)"[^>]*>OR\+VIO</.exec(svg)!;
    expect(Number(m[2]) * layout.scale).toBeCloseTo(sys.cueY!, 0);
    expect(Number(m[1]) * layout.scale).toBeGreaterThan(sys.bars[0].x + sys.prefixWidth); // after clef/key/time
  });

  it("prints cues under the bar in chord charts", () => {
    const d = doc({}, {}, [{ chords: [{ symbol: "G", beat: 1 }], cue: "BASS" }]);
    const layout = layoutSheet(d, { kind: "CHORD_ONLY" });
    const sys = layout.pages[0].systems[0];
    expect(sys.cueY).toBeGreaterThan(sys.y);
    expect(sys.cueY).toBeLessThan(sys.y + sys.height);
    const svg = renderChartPage(nodeRenderEnv().document, d, layout, 0).outerHTML;
    expect(svg).toContain(">BASS<");
  });
});

describe("handwritten look", () => {
  it("leaves bars without melody empty (no whole rests) when the one-line header is used", () => {
    const bars: Partial<Bar>[] = [{ chords: [{ symbol: "G", beat: 1 }], melody: melody("G4/1") }, { chords: [{ symbol: "C", beat: 1 }] }];
    const env = nodeRenderEnv();
    const centred = doc({}, {}, bars);
    const line = doc({}, { header: "line" }, bars);
    expect(emptyBarStyle(centred)).toBe("rest");
    expect(emptyBarStyle(line)).toBe("blank");
    const a = renderNotationPage(env.document, centred, layoutSheet(centred, { kind: "NOTATION" }), 0).outerHTML;
    const b = renderNotationPage(env.document, line, layoutSheet(line, { kind: "NOTATION" }), 0).outerHTML;
    expect(count(a, 'class="vf-stavenote"')).toBe(2); // note + whole rest
    expect(count(b, 'class="vf-stavenote"')).toBe(1); // note only
    // Numeric 4/4 (two digit glyphs) rather than the single common-time sign.
    const timeSig = /<g class="vf-timesignature"[^>]*>([\s\S]*?)<\/g>/;
    expect(count(timeSig.exec(b)![1], "<text")).toBe(2);
    expect(count(timeSig.exec(a)![1], "<text")).toBe(1);
  });

  it("supports held chords 'G •–': parse, transpose, validate", () => {
    expect(splitHoldSuffix("G •–")).toEqual({ chord: "G", suffix: "•–" });
    expect(splitHoldSuffix("D7.-")).toEqual({ chord: "D7", suffix: ".-" });
    expect(splitHoldSuffix("G")).toBeNull();
    expect(splitHoldSuffix("N.C.")).toBeNull();
    expect(transposeChord("G •–", 2)).toBe("A •–");
    const res = validateBarChords(
      [
        { symbol: "g.-", beat: 1 },
        { symbol: "%", beat: 3 },
      ],
      4,
    );
    expect(res).toEqual({ ok: true, chords: [{ symbol: "G •–", beat: 1 }, { symbol: "%", beat: 3 }] });
    const t = transposeSheet(handwrittenStyleSample(), 2);
    expect(t.sections[0].bars[4].chords[0].symbol).toBe("A •–");
    expect(t.sections[0].bars[18].chords[0].symbol).toBe("%");
  });

  it("sample: G major, ♩ = 103, two-chord bars, %, cues, voltas, segno, coda, Khmer labels, no real names", () => {
    const d = handwrittenStyleSample();
    const bars = d.sections[0].bars;
    expect(d.key).toEqual({ tonic: "G", mode: "major" });
    expect(d.bpm).toBe(103);
    expect(d.layout).toMatchObject({ header: "line", tempoMark: true });
    expect(bars.filter((b) => b.chords.length === 2).length).toBeGreaterThanOrEqual(5);
    expect(bars.some((b) => b.simile)).toBe(true);
    expect(bars.some((b) => b.chords.some((c) => c.symbol === "%"))).toBe(true);
    expect(bars.map((b) => b.cue).filter(Boolean)).toEqual(["OR+VIO", "BASS", "VIO"]);
    expect(bars.some((b) => b.volta?.[0] === 1) && bars.some((b) => b.volta?.[0] === 2)).toBe(true);
    expect(bars.some((b) => b.marks?.includes("segno")) && bars.some((b) => b.marks?.includes("coda"))).toBe(true);
    expect(d.headerNote).toBe("Tel: 000 000 000");
    expect(d.arranger).toBe("Arranger name");
    expect(docNeedsKhmerFont(d)).toBe(true);
    const all = layoutSheet(d, { kind: "NOTATION" }).pages.flatMap((p) => p.systems.flatMap((s) => s.bars));
    expect(all.find((b) => b.bar.marks?.includes("segno"))).toBeDefined();
    // Double barlines before the segno and the coda bars (new passages).
    const i = all.findIndex((b) => b.bar.marks?.includes("coda"));
    expect(all[i - 1].endBarline).toBe("double");
  });

  it("exports the sample to PDF and PNG with all text as paths", async () => {
    const d = handwrittenStyleSample();
    const { svgs } = renderSheetSvgs(d, { kind: "NOTATION" });
    expect(svgs[0]).not.toContain("<text");
    const pdf = await renderSheetPdf(d, { kind: "NOTATION" });
    expect(pdf.pageCount).toBe(1);
    expect(pdf.buffer.subarray(0, 5).toString()).toBe("%PDF-");
    const pngs = await renderSheetPng(d, { kind: "CHORD_ONLY", dpi: 72 });
    expect(pngs[0].subarray(1, 4).toString()).toBe("PNG");
  });
});
