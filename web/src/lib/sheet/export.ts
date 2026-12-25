/**
 * Node-only export: SheetDocument → portable SVG pages → PDF (pdfkit + svg-to-pdfkit, vector) / PNG (@napi-rs/canvas).
 *
 * Pipeline: layoutSheet → renderNotationPage / renderChartPage (VexFlow SVG backend over jsdom) →
 * svgWithFontPaths (every glyph becomes a vector path, so the PDF/PNG need no fonts) → PDF / PNG.
 * Text measurement during layout uses @napi-rs/canvas with the same Bravura/Academico faces VexFlow ships.
 *
 * Do not import from client components or Next.js routes: this module touches globalThis.document and native canvas.
 */
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { createCanvas, GlobalFonts, Image, loadImage } from "@napi-rs/canvas";
import { create as createFont, type Font as FontkitFont } from "fontkit";
import { JSDOM } from "jsdom";
import PDFDocument from "pdfkit";
import SVGtoPDF from "svg-to-pdfkit";
import { Element as VFElement, SVGContext, type SVGFont, type SVGOutlineFont } from "vexflow/bravura";
import { renderChartPage } from "./chart";
import { renderSymbolGuidePage } from "./guide";
import { BATTAMBANG_BOLD_BASE64, BATTAMBANG_REGULAR_BASE64 } from "./fonts/battambang";
import { layoutSheet, pageSize, type Orientation, type RenderKind, type SheetLayout } from "./layout";
import type { SheetDocument } from "./model";
import { renderNotationPage } from "./notation";
import { KHMER_FONT, TEXT_FONT } from "./text-fonts";

export interface RenderOptions {
  kind: RenderKind;
  orientation?: Orientation;
  /** Append the symbol guide (legend) as a final page. */
  symbolGuide?: boolean;
}

export interface RenderedPdf {
  buffer: Buffer;
  pageCount: number;
}

// ───────────────────────────── Environment ─────────────────────────────

interface NodeEnv {
  document: Document;
  fonts: SVGFont[];
}

let env: NodeEnv | undefined;

/**
 * VexFlow's font files (base64 data-URL modules) are not in its package exports, so they are read from disk.
 * In a bundled server (Next.js on Vercel) `require.resolve` returns a numeric module id, not a path, so look
 * under the project's node_modules first; next.config.ts traces these files into every server function.
 */
export function vexflowFontDir(): string {
  const candidates = [path.join(process.cwd(), "node_modules", "vexflow", "build", "esm", "src", "fonts")];
  try {
    const resolved: unknown = createRequire(path.join(process.cwd(), "package.json")).resolve("vexflow");
    if (typeof resolved === "string") candidates.push(path.join(path.dirname(resolved), "..", "esm", "src", "fonts"));
  } catch {
    // fall through to the cwd candidate
  }
  const dir = candidates.find((d) => fs.existsSync(path.join(d, "bravura.js")));
  if (!dir) throw new Error(`VexFlow fonts not found (looked in: ${candidates.join(", ")})`);
  return dir;
}

function vexflowFontBytes(file: string): Buffer {
  const src = fs.readFileSync(path.join(vexflowFontDir(), file), "utf8");
  const start = src.indexOf("base64,");
  const end = src.lastIndexOf("'");
  if (start < 0 || end <= start) throw new Error(`Cannot read VexFlow font ${file}`);
  return Buffer.from(src.slice(start + 7, end), "base64");
}

/** Horizontal shear for synthesized italics (no italic face ships for Academico/Battambang); browsers synthesize similarly. */
const ITALIC_SLANT = 0.21;

/** fontkit → the outline interface VexFlow's svgWithFontPaths expects. fontkit's layout() shapes complex scripts (Khmer). */
function outlineFont(font: FontkitFont, slant = 0): SVGOutlineFont {
  const unitsPerEm = font.unitsPerEm;
  return {
    charToGlyphIndex(ch: string) {
      const cp = ch.codePointAt(0);
      return cp !== undefined && font.hasGlyphForCodePoint(cp) ? font.glyphForCodePoint(cp).id : 0;
    },
    getAdvanceWidth(text: string, size: number) {
      return (font.layout(text).advanceWidth * size) / unitsPerEm;
    },
    getPath(text: string, x: number, y: number, size: number) {
      const run = font.layout(text);
      const k = size / unitsPerEm;
      const parts: string[] = [];
      let penX = 0;
      run.glyphs.forEach((glyph, i) => {
        const pos = run.positions[i];
        const ox = x + (penX + pos.xOffset) * k;
        const oy = y - pos.yOffset * k;
        parts.push(pathData(glyph.path.commands, ox, oy, k, slant));
        penX += pos.xAdvance;
      });
      return { toPathData: (decimals: number) => roundPath(parts.join(""), decimals) };
    },
  };
}

function pathData(commands: { command: string; args: number[] }[], ox: number, oy: number, k: number, slant = 0): string {
  const p = (ax: number, ay: number) => `${ox + (ax + ay * slant) * k} ${oy - ay * k}`;
  let d = "";
  for (const { command, args } of commands) {
    if (command === "moveTo") d += `M${p(args[0], args[1])}`;
    else if (command === "lineTo") d += `L${p(args[0], args[1])}`;
    else if (command === "quadraticCurveTo") d += `Q${p(args[0], args[1])} ${p(args[2], args[3])}`;
    else if (command === "bezierCurveTo") d += `C${p(args[0], args[1])} ${p(args[2], args[3])} ${p(args[4], args[5])}`;
    else if (command === "closePath") d += "Z";
  }
  return d;
}

function roundPath(d: string, decimals: number): string {
  const f = 10 ** Math.max(0, Math.min(4, decimals));
  return d.replace(/-?\d+\.\d+(e-?\d+)?/g, (n) => String(Math.round(Number(n) * f) / f));
}

const BOLD_ALIAS = "Academico Bold Face";
const KHMER_BOLD_ALIAS = "Battambang Bold Face";

/** Map a CSS font shorthand that asks for bold Academico/Battambang onto the separately registered bold faces. */
export function measurementFont(css: string): string {
  if (!/Academico|Battambang/.test(css) || !/(^|\s)(bold|[6-9]00)(\s|$)/.test(css)) return css;
  return css
    .replace(/(^|\s)(bold|[6-9]00)(?=\s)/, "$1")
    .replace("Academico", BOLD_ALIAS)
    .replace(KHMER_FONT, KHMER_BOLD_ALIAS)
    .trim();
}

/** A canvas whose 2D context measures bold text with the bold face (see measurementFont). */
function measurementCanvas() {
  const canvas = createCanvas(16, 16);
  const ctx = canvas.getContext("2d");
  const proxy = new Proxy(ctx, {
    get(target, prop) {
      const v = Reflect.get(target, prop, target);
      return typeof v === "function" ? v.bind(target) : v;
    },
    set(target, prop, value) {
      return Reflect.set(target, prop, prop === "font" ? measurementFont(String(value)) : value, target);
    },
  });
  return { width: 16, height: 16, getContext: () => proxy };
}

/** Lazily prepare jsdom + fonts once per process. */
export function nodeRenderEnv(): NodeEnv {
  if (env) return env;
  const bravura = vexflowFontBytes("bravura.js");
  const academico = vexflowFontBytes("academico.js");
  const academicoBold = vexflowFontBytes("academicobold.js");
  GlobalFonts.register(bravura, "Bravura");
  GlobalFonts.register(academico, "Academico");
  // @napi-rs/canvas resolves one face per alias regardless of weight, so bold gets its own family name.
  GlobalFonts.register(academicoBold, BOLD_ALIAS);
  const khmer = Buffer.from(BATTAMBANG_REGULAR_BASE64, "base64");
  const khmerBold = Buffer.from(BATTAMBANG_BOLD_BASE64, "base64");
  GlobalFonts.register(khmer, KHMER_FONT);
  GlobalFonts.register(khmerBold, KHMER_BOLD_ALIAS);

  const dom = new JSDOM("<!DOCTYPE html><html><body></body></html>");
  // VexFlow's SVGContext creates elements through the global document; it is installed only while
  // rendering (withGlobalDocument), never left behind for other jobs in this process.
  VFElement.setTextMeasurementCanvas(measurementCanvas() as unknown as HTMLCanvasElement);

  const regular = createFont(academico) as FontkitFont;
  const bold = createFont(academicoBold) as FontkitFont;
  const music = createFont(bravura) as FontkitFont;
  const kh = createFont(khmer) as FontkitFont;
  const khBold = createFont(khmerBold) as FontkitFont;
  // svgWithFontPaths takes the first family in a text's font-family list that has each character, so
  // "Academico, Battambang" draws Latin with Academico and Khmer with Battambang (each run shaped by fontkit).
  const faces = (family: string, regularFace: FontkitFont, boldFace: FontkitFont): SVGFont[] => [
    { family, font: outlineFont(regularFace) },
    { family, font: outlineFont(regularFace, ITALIC_SLANT), style: "italic" },
    { family, font: outlineFont(boldFace), weight: "bold" },
    { family, font: outlineFont(boldFace, ITALIC_SLANT), weight: "bold", style: "italic" },
  ];
  env = {
    document: dom.window.document,
    fonts: [{ family: "Bravura", font: outlineFont(music) }, ...faces(TEXT_FONT, regular, bold), ...faces(KHMER_FONT, kh, khBold)],
  };
  return env;
}

// ───────────────────────────── SVG ─────────────────────────────

/** Zero-width characters common in Khmer text; dropped when no font draws them (they only hint line breaks). */
const ZERO_WIDTH = /[\u200B\u2060\uFEFF]/;

/**
 * Characters neither text font can draw are replaced so export never fails on a title or lyric.
 * Academico covers Latin; Battambang covers Khmer (and basic Latin).
 */
function sanitizeForFonts(doc: SheetDocument, e: NodeEnv): SheetDocument {
  const latin = e.fonts.find((f) => f.family === TEXT_FONT)!.font;
  const khmer = e.fonts.find((f) => f.family === KHMER_FONT)!.font;
  const drawable = (ch: string) => ch === " " || latin.charToGlyphIndex(ch) > 0 || khmer.charToGlyphIndex(ch) > 0;
  const clean = (s: string | undefined) =>
    s === undefined
      ? s
      : Array.from(s)
          .filter((ch) => drawable(ch) || !ZERO_WIDTH.test(ch))
          .map((ch) => (drawable(ch) ? ch : "?"))
          .join("");
  return {
    ...doc,
    title: clean(doc.title) ?? "",
    artist: clean(doc.artist),
    composer: clean(doc.composer),
    credit: clean(doc.credit),
    tempoText: clean(doc.tempoText),
    arranger: clean(doc.arranger),
    arrangerLabel: clean(doc.arrangerLabel),
    singer: clean(doc.singer),
    singerLabel: clean(doc.singerLabel),
    titleLabel: clean(doc.titleLabel),
    headerNote: clean(doc.headerNote),
    sections: doc.sections.map((s) => ({
      ...s,
      label: clean(s.label) ?? "",
      bars: s.bars.map((b) => ({
        ...b,
        lyrics: clean(b.lyrics),
        text: clean(b.text),
        rehearsal: clean(b.rehearsal),
        cue: clean(b.cue),
        chords: b.chords.map((c) => ({ ...c, symbol: clean(c.symbol) ?? "" })),
        ...(b.melody ? { melody: b.melody.map((n) => (n.lyric ? { ...n, lyric: clean(n.lyric) } : n)) } : {}),
      })),
    })),
  };
}

export function renderPageElement(document: Document, doc: SheetDocument, layout: SheetLayout, pageIndex: number): SVGSVGElement {
  return layout.kind === "NOTATION" ? renderNotationPage(document, doc, layout, pageIndex) : renderChartPage(document, doc, layout, pageIndex);
}

/**
 * Run `fn` with `globalThis.document` set to the jsdom document, restoring the previous value after.
 * A leftover global `document` makes other libraries in the same server process (e.g. tesseract.js for
 * image import) believe they run in a browser, so it must never outlive a render. `fn` must be synchronous.
 */
export function withGlobalDocument<T>(document: Document, fn: () => T): T {
  const g = globalThis as { document?: Document };
  const had = Object.prototype.hasOwnProperty.call(g, "document");
  const previous = g.document;
  g.document = document;
  try {
    return fn();
  } finally {
    if (had) g.document = previous;
    else delete g.document;
  }
}

/** Render every page to a self-contained SVG string (all text converted to paths). */
export function renderSheetSvgs(input: SheetDocument, opts: RenderOptions): { svgs: string[]; layout: SheetLayout } {
  const e = nodeRenderEnv();
  const doc = sanitizeForFonts(input, e);
  const layout = layoutSheet(doc, { kind: opts.kind, orientation: opts.orientation });
  return withGlobalDocument(e.document, () => {
    const svgs = layout.pages.map((_, i) => {
      const svg = renderPageElement(e.document, doc, layout, i);
      return SVGContext.toSVG(svg, e.fonts);
    });
    if (opts.symbolGuide) svgs.push(SVGContext.toSVG(renderSymbolGuidePage(e.document, layout), e.fonts));
    return { svgs, layout };
  });
}

/** Replace the root <svg> width/height (unitless), keeping the viewBox so the drawing scales to fit. */
export function withRootSize(svg: string, width: number, height: number): string {
  const open = /^[\s\S]*?<svg\b[^>]*>/.exec(svg);
  if (!open) throw new Error("Not an SVG document");
  const tag = open[0]
    .replace(/\swidth="[^"]*"/, ` width="${width}"`)
    .replace(/\sheight="[^"]*"/, ` height="${height}"`);
  return tag + svg.slice(open[0].length);
}

// ───────────────────────────── PDF ─────────────────────────────

function collect(pdf: PDFKit.PDFDocument): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    pdf.on("data", (c: Buffer) => chunks.push(c));
    pdf.on("end", () => resolve(Buffer.concat(chunks)));
    pdf.on("error", reject);
  });
}

function newPdf(orientation: Orientation, title: string, author?: string) {
  const { width, height } = pageSize(orientation);
  return new PDFDocument({
    size: [width, height],
    margin: 0,
    autoFirstPage: false,
    info: { Title: title, Author: author ?? "", Creator: "AI Song Chord Generator", Producer: "AI Song Chord Generator" },
  });
}

/** Vector, A4, multi-page PDF with header and "Page n of N" footers. */
export async function renderSheetPdf(doc: SheetDocument, opts: RenderOptions): Promise<RenderedPdf> {
  const { svgs, layout } = renderSheetSvgs(doc, opts);
  const pdf = newPdf(layout.orientation, doc.title, doc.artist);
  const done = collect(pdf);
  for (const svg of svgs) {
    pdf.addPage({ size: [layout.page.width, layout.page.height], margin: 0 });
    SVGtoPDF(pdf, withRootSize(svg, layout.page.width, layout.page.height), 0, 0, {
      width: layout.page.width,
      height: layout.page.height,
      assumePt: true,
    });
  }
  pdf.end();
  return { buffer: await done, pageCount: svgs.length };
}

// ───────────────────────────── PNG ─────────────────────────────

/** One PNG per page at `dpi` (default 300 → 2480×3508 px for portrait A4). */
export async function renderSheetPng(doc: SheetDocument, opts: RenderOptions & { dpi?: number }): Promise<Buffer[]> {
  const dpi = Math.min(600, Math.max(72, opts.dpi ?? 300));
  const { svgs, layout } = renderSheetSvgs(doc, opts);
  const w = Math.round((layout.page.width / 72) * dpi);
  const h = Math.round((layout.page.height / 72) * dpi);
  const out: Buffer[] = [];
  for (const svg of svgs) {
    // Rasterize at the target size by rewriting the root width/height (viewBox keeps the drawing scale).
    const sized = withRootSize(svg, w, h);
    const img = new Image();
    img.src = Buffer.from(sized);
    const canvas = createCanvas(w, h);
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(img, 0, 0, w, h);
    out.push(await canvas.encode("png"));
  }
  return out;
}

// ───────────────────────────── Original images ─────────────────────────────

export interface OriginalImage {
  buffer: Buffer;
  mimeType: string;
}

/**
 * One stored original image per A4 page, scaled to fit and centred. JPEG and PNG bytes are embedded as-is
 * (pdfkit keeps JPEG DCT data untouched); other formats (WebP, GIF…) are converted losslessly to PNG first.
 */
export async function renderOriginalImagesPdf(images: OriginalImage[], orientation: Orientation, title: string): Promise<RenderedPdf> {
  if (images.length === 0) throw new Error("No original images to export");
  const { width, height } = pageSize(orientation);
  const pdf = newPdf(orientation, title);
  const done = collect(pdf);
  const margin = 18;
  for (const image of images) {
    let bytes = image.buffer;
    if (!/^image\/(jpe?g|png)$/i.test(image.mimeType)) {
      const decoded = await loadImage(image.buffer);
      const c = createCanvas(decoded.width, decoded.height);
      c.getContext("2d").drawImage(decoded, 0, 0);
      bytes = await c.encode("png");
    }
    pdf.addPage({ size: [width, height], margin: 0 });
    pdf.image(bytes, margin, margin, { fit: [width - margin * 2, height - margin * 2], align: "center", valign: "center" });
  }
  pdf.end();
  return { buffer: await done, pageCount: images.length };
}
