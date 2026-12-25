"use client";

/**
 * Browser rendering of sheet pages (preview + print). Loads VexFlow and its bundled fonts lazily,
 * then uses the same layout/renderers as the PDF export, so the preview paginates like the PDF.
 */
import type { RenderKind, Orientation } from "@/lib/sheet/layout";
import type { SheetDocument } from "@/lib/sheet/model";
import { docNeedsKhmerFont, KHMER_FONT } from "@/lib/sheet/text-fonts";

let fontsReady: Promise<void> | null = null;

const FACES = [
  { family: "Bravura", weight: "normal" },
  { family: "Academico", weight: "normal" },
  { family: "Academico", weight: "bold" },
];

function faceLoaded(family: string, weight: string) {
  for (const f of document.fonts) {
    const w = f.weight === "700" ? "bold" : f.weight === "400" ? "normal" : f.weight;
    if (f.family.replace(/["']/g, "") === family && w === weight && f.status === "loaded") return true;
  }
  return false;
}

async function ensureFonts() {
  // Importing the Bravura entry starts loading Bravura + Academico (bundled data URIs). VexFlow adds each
  // FontFace to document.fonts only once it has loaded, so document.fonts.load() alone can resolve too
  // early; wait until every face is actually registered and loaded before measuring anything.
  fontsReady ??= (async () => {
    const { Element } = await import("vexflow/bravura");
    const deadline = Date.now() + 10_000;
    while (!FACES.every((f) => faceLoaded(f.family, f.weight))) {
      if (Date.now() > deadline) throw new Error("Music fonts did not load. Reload the page to try again.");
      await new Promise((r) => setTimeout(r, 50));
    }
    await document.fonts.ready;
    // Anything measured before the fonts arrived used fallback metrics.
    Element.clearTextMeasurementCache();
  })();
  try {
    await fontsReady;
  } catch (err) {
    fontsReady = null;
    throw err;
  }
}

let khmerReady: Promise<void> | null = null;

function base64ToBytes(b64: string): Uint8Array<ArrayBuffer> {
  const bin = atob(b64);
  const out = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/**
 * Khmer text uses the same Battambang bytes as the PDF/PNG export (lazy chunk, only when the sheet has Khmer),
 * so the preview shapes and measures Khmer exactly like the export.
 */
async function ensureKhmerFont() {
  khmerReady ??= (async () => {
    const [{ BATTAMBANG_REGULAR_BASE64, BATTAMBANG_BOLD_BASE64 }, { Element }] = await Promise.all([
      import("@/lib/sheet/fonts/battambang"),
      import("vexflow/bravura"),
    ]);
    const faces = [
      new FontFace(KHMER_FONT, base64ToBytes(BATTAMBANG_REGULAR_BASE64), { weight: "400" }),
      new FontFace(KHMER_FONT, base64ToBytes(BATTAMBANG_BOLD_BASE64), { weight: "700" }),
    ];
    await Promise.all(faces.map((f) => f.load()));
    for (const f of faces) document.fonts.add(f);
    Element.clearTextMeasurementCache();
  })();
  try {
    await khmerReady;
  } catch (err) {
    khmerReady = null;
    throw err;
  }
}

export async function renderSheetPagesInBrowser(
  doc: SheetDocument,
  kind: RenderKind,
  orientation?: Orientation,
  opts: { symbolGuide?: boolean } = {},
): Promise<{ svgs: SVGSVGElement[]; pageCount: number }> {
  await ensureFonts();
  if (docNeedsKhmerFont(doc) || opts.symbolGuide) await ensureKhmerFont();
  const [{ layoutSheet }, { renderNotationPage }, { renderChartPage }, { renderSymbolGuidePage }] = await Promise.all([
    import("@/lib/sheet/layout"),
    import("@/lib/sheet/notation"),
    import("@/lib/sheet/chart"),
    import("@/lib/sheet/guide"),
  ]);
  const layout = layoutSheet(doc, { kind, orientation });
  const svgs = layout.pages.map((_, i) => {
    const svg = kind === "NOTATION" ? renderNotationPage(document, doc, layout, i) : renderChartPage(document, doc, layout, i);
    svg.setAttribute("role", "img");
    svg.setAttribute("aria-label", `${doc.title}, page ${i + 1} of ${layout.pages.length}`);
    return svg;
  });
  if (opts.symbolGuide) {
    const guide = renderSymbolGuidePage(document, layout);
    guide.setAttribute("role", "img");
    guide.setAttribute("aria-label", "Symbol guide");
    svgs.push(guide);
  }
  return { svgs, pageCount: svgs.length };
}

/** Load Bravura (music glyphs) and Battambang (Khmer) for HTML that shows symbols, e.g. the symbol guide. */
export async function ensureGuideFonts(): Promise<void> {
  await Promise.all([ensureFonts(), ensureKhmerFont()]);
}
