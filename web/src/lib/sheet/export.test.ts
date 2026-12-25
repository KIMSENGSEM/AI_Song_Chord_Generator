import { describe, expect, it, beforeAll, afterAll } from "vitest";
import { layoutSheet } from "./layout";
import { emptySheet, type SheetDocument } from "./model";
import { renderChartPage } from "./chart";
import { measurementFont, nodeRenderEnv, renderOriginalImagesPdf, renderSheetPdf, renderSheetPng, renderSheetSvgs, withRootSize } from "./export";
import { renderNotationPage } from "./notation";
import { leadSheetSample, sampleSheet } from "./sample";

// The page renderers draw through VexFlow, which needs a global document; production code installs one only
// for the duration of renderSheetSvgs (see withGlobalDocument), so these direct calls install it themselves.
beforeAll(() => {
  (globalThis as { document?: Document }).document = nodeRenderEnv().document;
});
afterAll(() => {
  delete (globalThis as { document?: Document }).document;
});

function longSheet(): SheetDocument {
  const doc = sampleSheet();
  doc.sections = [...doc.sections, ...doc.sections, ...doc.sections].map((s, i) => ({ ...s, id: `${s.id}-${i}` }));
  return doc;
}

const pdfPageCount = (buf: Buffer) => (buf.toString("latin1").match(/\/Type \/Page\b/g) ?? []).length;

describe("notation SVG", () => {
  it("draws staff lines, clef, key/time signature, chord symbols and measure numbers with VexFlow", () => {
    const env = nodeRenderEnv();
    const doc = sampleSheet();
    doc.layout.style = "modern";
    const layout = layoutSheet(doc, { kind: "NOTATION" });
    const svg = renderNotationPage(env.document, doc, layout, 0).outerHTML;
    expect(svg).toContain('class="vf-stave"');
    expect(svg).toContain('class="vf-clef"');
    expect(svg).toContain('class="vf-keysignature"');
    expect(svg).toContain('class="vf-timesignature"');
    expect(svg).toMatch(/>Dm</);
    expect(svg).toMatch(/>F</);
    expect(svg).toContain("Northern Lights");
    expect(svg).toContain("Page 1 of 1");
    // Five staff lines per stave.
    const firstStave = /<g class="vf-stave"[^>]*>([\s\S]*?)<\/g>/.exec(svg)![1];
    expect(firstStave.match(/<path/g)).toHaveLength(5);
  });

  it("renders whole-bar rests for empty bars and no invented pitches", () => {
    const env = nodeRenderEnv();
    const doc = sampleSheet();
    const layout = layoutSheet(doc, { kind: "NOTATION" });
    const svg = renderNotationPage(env.document, doc, layout, 0).outerHTML;
    expect(svg).toContain("vf-stavenote");
    expect(svg).not.toContain("vf-accidental"); // slashes carry no pitch accidentals
    expect(svg).not.toContain("vf-beam");
  });

  it("draws the lead-sheet sample: melody, beams, ties, accidentals, voltas, marks, Khmer text, credit, cream paper", () => {
    const env = nodeRenderEnv();
    const doc = leadSheetSample();
    const layout = layoutSheet(doc, { kind: "NOTATION" });
    expect(layout.pages).toHaveLength(1);
    const svg = renderNotationPage(env.document, doc, layout, 0).outerHTML;
    expect(svg).toContain("vf-beam");
    expect(svg).toContain("vf-stavetie");
    expect(svg).toContain("\uE262"); // sharp: C#5 against the 1-flat key
    expect(svg).toContain("\uE261"); // natural: B4 against the key's Bb
    expect(svg).toMatch(/[\uE4A0\uE4A1]/); // accent
    expect(svg).toContain('fill="#f6f1e4"');
    expect(svg).toContain(">Slow<");
    expect(svg).toContain(">Sok Vannak .10.10.2025<");
    expect(svg).toContain(">1.<");
    expect(svg).toContain(">2.<");
    expect(svg).toContain(">Ch<");
    expect(svg).not.toContain("Page 1 of 1"); // lead sheets number pages only when there are several
    // Khmer strings get the Khmer fallback font; Latin ones do not.
    expect(svg).toMatch(/font-family="Academico, Battambang"[^>]*>កន្សែងអូនប៉ាក់ជូនបងយោធា</);
    expect(svg).toMatch(/font-family="Academico, Battambang"[^>]*>ខ្ញុំ</);
    expect(svg).toMatch(/font-family="Academico"[^>]*>Slow</);
  });

  it("exports Khmer text as shaped vector paths (no MissingFont, no replacement)", () => {
    const { svgs } = renderSheetSvgs(leadSheetSample(), { kind: "NOTATION" });
    expect(svgs).toHaveLength(1);
    expect(svgs[0]).not.toContain("<text");
  });

  it("chord chart page contains section labels, chords and lyrics", () => {
    const env = nodeRenderEnv();
    const doc = sampleSheet();
    const layout = layoutSheet(doc, { kind: "CHORD_ONLY" });
    const svg = renderChartPage(env.document, doc, layout, 0).outerHTML;
    expect(svg).toContain(">VERSE<");
    expect(svg).toContain(">Walking out<");
    expect(svg).toContain(">Dm<");
  });

  it("exports portable SVGs with every glyph converted to paths", () => {
    const { svgs } = renderSheetSvgs(sampleSheet(), { kind: "NOTATION" });
    expect(svgs).toHaveLength(1);
    expect(svgs[0]).not.toContain("<text");
    expect(svgs[0].length).toBeGreaterThan(10_000);
  });

  it("replaces characters the bundled font cannot draw instead of failing", () => {
    const doc = sampleSheet();
    doc.title = "សួស្តី\u200B Song ✓ \u{1F600}";
    const { svgs } = renderSheetSvgs(doc, { kind: "CHORD_ONLY" });
    expect(svgs[0]).not.toContain("<text");
    const notation = renderSheetSvgs(doc, { kind: "NOTATION" });
    expect(notation.svgs[0]).not.toContain("<text");
  });
});

describe("PDF export", () => {
  it("renders a real multi-page A4 notation PDF", async () => {
    const { buffer, pageCount } = await renderSheetPdf(longSheet(), { kind: "NOTATION" });
    expect(buffer.subarray(0, 5).toString()).toBe("%PDF-");
    expect(pageCount).toBeGreaterThan(1);
    expect(pdfPageCount(buffer)).toBe(pageCount);
    expect(buffer.toString("latin1")).toContain("Northern Lights");
    expect(buffer.toString("latin1")).toContain("/MediaBox [0 0 595.28 841.89]");
  }, 60_000);

  it("renders a landscape chord-only PDF", async () => {
    const { buffer, pageCount } = await renderSheetPdf(longSheet(), { kind: "CHORD_ONLY", orientation: "LANDSCAPE" });
    expect(buffer.subarray(0, 5).toString()).toBe("%PDF-");
    expect(pdfPageCount(buffer)).toBe(pageCount);
    expect(buffer.toString("latin1")).toContain("/MediaBox [0 0 841.89 595.28]");
  }, 60_000);

  it("renders the lead-sheet sample to a landscape PDF and PNG", async () => {
    const { buffer, pageCount } = await renderSheetPdf(leadSheetSample(), { kind: "NOTATION" });
    expect(pageCount).toBe(1);
    expect(buffer.toString("latin1")).toContain("/MediaBox [0 0 841.89 595.28]");
    const pngs = await renderSheetPng(leadSheetSample(), { kind: "NOTATION", dpi: 72 });
    expect(pngs).toHaveLength(1);
    expect(pngs[0].readUInt32BE(16)).toBe(842);
  }, 60_000);

  it("renders an empty sheet as one page", async () => {
    const { pageCount } = await renderSheetPdf(emptySheet("Blank"), { kind: "NOTATION" });
    expect(pageCount).toBe(1);
  });

  it("assembles original images one per page", async () => {
    const { createCanvas } = await import("@napi-rs/canvas");
    const c = createCanvas(300, 400);
    const ctx = c.getContext("2d");
    ctx.fillStyle = "#336";
    ctx.fillRect(0, 0, 300, 400);
    const png = await c.encode("png");
    const jpeg = await c.encode("jpeg");
    const webp = await c.encode("webp");
    const { buffer, pageCount } = await renderOriginalImagesPdf(
      [
        { buffer: png, mimeType: "image/png" },
        { buffer: jpeg, mimeType: "image/jpeg" },
        { buffer: webp, mimeType: "image/webp" },
      ],
      "PORTRAIT",
      "Scan",
    );
    expect(pageCount).toBe(3);
    expect(pdfPageCount(buffer)).toBe(3);
    // The JPEG is embedded untouched (DCT stream contains the original bytes).
    expect(buffer.includes(jpeg)).toBe(true);
    await expect(renderOriginalImagesPdf([], "PORTRAIT", "x")).rejects.toThrow();
  });
});

describe("PNG export", () => {
  it("renders one PNG per page at the requested DPI", async () => {
    const pngs = await renderSheetPng(sampleSheet(), { kind: "CHORD_ONLY", dpi: 150 });
    expect(pngs).toHaveLength(1);
    expect(pngs[0].subarray(1, 4).toString()).toBe("PNG");
    // IHDR width/height
    expect(pngs[0].readUInt32BE(16)).toBe(Math.round((595.28 / 72) * 150));
    expect(pngs[0].readUInt32BE(20)).toBe(Math.round((841.89 / 72) * 150));
  }, 60_000);
});

describe("helpers", () => {
  it("maps bold Academico to the bold face for measurement", () => {
    expect(measurementFont("bold 19px Academico, Bravura")).toBe("19px Academico Bold Face, Bravura");
    expect(measurementFont("19px Academico")).toBe("19px Academico");
    expect(measurementFont("bold 19px Arial")).toBe("bold 19px Arial");
    expect(measurementFont("bold 19px Academico, Battambang")).toBe("19px Academico Bold Face, Battambang Bold Face");
  });

  it("rewrites only the root svg size", () => {
    const out = withRootSize('<svg width="10pt" height="20pt" viewBox="0 0 1 1"><rect width="5" height="5"/></svg>', 100, 200);
    expect(out).toBe('<svg width="100" height="200" viewBox="0 0 1 1"><rect width="5" height="5"/></svg>');
  });
});

