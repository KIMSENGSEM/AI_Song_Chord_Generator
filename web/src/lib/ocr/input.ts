/**
 * Import input handling (Node only — runs in the worker, never in a Next.js route or the browser):
 *   - decode JPG/PNG/WEBP with @napi-rs/canvas (EXIF orientation is applied by the decoder),
 *   - rasterize PDFs page by page with pdfjs-dist (legacy Node build) at ~300 dpi, and read the
 *     PDF text layer so text-based pages skip OCR while image-only (scanned) pages get OCR'd,
 *   - normalize for OCR: scale, grayscale, contrast stretch, adaptive (local-mean) binarization.
 * The untouched original upload is stored separately by the API; nothing here mutates it.
 */
import path from "node:path";
import { createRequire } from "node:module";
import { createCanvas, ImageData, loadImage, type Canvas } from "@napi-rs/canvas";
import type { Bitmap } from "./staff";
import { IMPORT_LIMITS, sniffImportFile } from "./sniff";
import type { OcrWord } from "./types";

/** OCR works best with ~25–40 px capital height; keep pages in this range of longest side. */
const MIN_LONG_SIDE = 1600;
const MAX_LONG_SIDE = 3600;
export const PDF_DPI = 300;

export class InputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InputError";
  }
}

export interface PreparedPage {
  pageNumber: number;
  width: number;
  height: number;
  /** Oriented, scaled colour image for display and review (PNG). */
  displayPng: Buffer;
  /** 1 = ink. Used for staff detection and as OCR input. */
  binary: Bitmap;
  /** Words from a PDF text layer (text-based PDF pages only); OCR is skipped when present. */
  textWords?: OcrWord[];
  /** "image" upload, or PDF page with ("pdf-text") / without ("pdf-scan") a usable text layer. */
  origin: "image" | "pdf-text" | "pdf-scan";
}

/** Grayscale (Rec. 601 luma) from RGBA, compositing transparency onto white. */
export function toGray(rgba: Uint8ClampedArray | Uint8Array, width: number, height: number): Uint8Array {
  const out = new Uint8Array(width * height);
  for (let i = 0, p = 0; p < out.length; i += 4, p++) {
    const a = rgba[i + 3] / 255;
    const l = 0.299 * rgba[i] + 0.587 * rgba[i + 1] + 0.114 * rgba[i + 2];
    out[p] = Math.round(l * a + 255 * (1 - a));
  }
  return out;
}

/** Linear contrast stretch between the 1st and 99th luminance percentiles. */
export function stretchContrast(gray: Uint8Array): Uint8Array {
  const hist = new Uint32Array(256);
  for (const v of gray) hist[v]++;
  const lowCount = gray.length * 0.01;
  const highCount = gray.length * 0.99;
  let acc = 0;
  let lo = 0;
  let hi = 255;
  for (let v = 0; v < 256; v++) {
    acc += hist[v];
    if (acc <= lowCount) lo = v;
    if (acc <= highCount) hi = v;
  }
  if (hi - lo < 16) return gray; // flat page: nothing to stretch
  const out = new Uint8Array(gray.length);
  const scale = 255 / (hi - lo);
  for (let i = 0; i < gray.length; i++) out[i] = Math.max(0, Math.min(255, Math.round((gray[i] - lo) * scale)));
  return out;
}

/**
 * Adaptive binarization (Bradley–Roth local mean via an integral image): a pixel is ink when it
 * is `k` darker than the mean of its neighbourhood. Handles uneven lighting in phone photos.
 */
export function binarize(gray: Uint8Array, width: number, height: number, k = 0.15): Bitmap {
  const integral = new Float64Array((width + 1) * (height + 1));
  for (let y = 0; y < height; y++) {
    let rowSum = 0;
    for (let x = 0; x < width; x++) {
      rowSum += gray[y * width + x];
      integral[(y + 1) * (width + 1) + x + 1] = integral[y * (width + 1) + x + 1] + rowSum;
    }
  }
  const half = Math.max(8, Math.round(Math.max(width, height) / 32));
  const data = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    const y0 = Math.max(0, y - half);
    const y1 = Math.min(height - 1, y + half);
    for (let x = 0; x < width; x++) {
      const x0 = Math.max(0, x - half);
      const x1 = Math.min(width - 1, x + half);
      const count = (x1 - x0 + 1) * (y1 - y0 + 1);
      const sum =
        integral[(y1 + 1) * (width + 1) + x1 + 1] -
        integral[y0 * (width + 1) + x1 + 1] -
        integral[(y1 + 1) * (width + 1) + x0] +
        integral[y0 * (width + 1) + x0];
      const v = gray[y * width + x];
      // Second test keeps light-grey paper noise out on very clean pages.
      data[y * width + x] = v * count < sum * (1 - k) && v < 200 ? 1 : 0;
    }
  }
  return { width, height, data };
}

/** Copy a rectangle of a bitmap, surrounded by `pad` pixels of white margin. */
export function cropBitmap(bm: Bitmap, x0: number, y0: number, x1: number, y1: number, pad = 12): Bitmap {
  const ax = Math.max(0, Math.floor(x0));
  const ay = Math.max(0, Math.floor(y0));
  const bx = Math.min(bm.width, Math.ceil(x1));
  const by = Math.min(bm.height, Math.ceil(y1));
  const w = Math.max(1, bx - ax) + pad * 2;
  const h = Math.max(1, by - ay) + pad * 2;
  const data = new Uint8Array(w * h);
  for (let y = ay; y < by; y++) {
    data.set(bm.data.subarray(y * bm.width + ax, y * bm.width + bx), (y - ay + pad) * w + pad);
  }
  return { width: w, height: h, data };
}

/** Encode a bitmap (1 = ink) as a black-on-white PNG for the OCR engine. */
export function bitmapToPng(bm: Bitmap, scale = 1): Buffer {
  const rgba = new Uint8ClampedArray(bm.width * bm.height * 4);
  for (let p = 0, i = 0; p < bm.data.length; p++, i += 4) {
    const v = bm.data[p] ? 0 : 255;
    rgba[i] = v;
    rgba[i + 1] = v;
    rgba[i + 2] = v;
    rgba[i + 3] = 255;
  }
  const canvas = createCanvas(bm.width, bm.height);
  canvas.getContext("2d").putImageData(new ImageData(rgba, bm.width, bm.height), 0, 0);
  if (scale <= 1) return canvas.toBuffer("image/png");
  // Small handwritten tokens read better upscaled (with smoothing) to ~40 px letter height.
  const w = Math.max(1, Math.round(bm.width * scale));
  const h = Math.max(1, Math.round(bm.height * scale));
  const big = createCanvas(w, h);
  const ctx = big.getContext("2d");
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(canvas, 0, 0, w, h);
  return big.toBuffer("image/png");
}

function targetSize(w: number, h: number): { width: number; height: number } {
  const long = Math.max(w, h);
  let scale = 1;
  if (long > MAX_LONG_SIDE) scale = MAX_LONG_SIDE / long;
  else if (long < MIN_LONG_SIDE) scale = Math.min(3, MIN_LONG_SIDE / long);
  return { width: Math.max(1, Math.round(w * scale)), height: Math.max(1, Math.round(h * scale)) };
}

/** Decode an uploaded image, apply orientation, scale for OCR and produce display + binary images. */
export async function prepareImage(buf: Buffer, pageNumber: number): Promise<PreparedPage> {
  const kind = sniffImportFile(buf);
  if (!kind || kind.kind !== "image") throw new InputError("File is not a JPG, PNG or WEBP image.");
  let img;
  try {
    img = await loadImage(buf);
  } catch {
    throw new InputError("The image could not be decoded (corrupt or unsupported encoding).");
  }
  if (!img.width || !img.height) throw new InputError("The image has no pixels.");
  if (img.width * img.height > IMPORT_LIMITS.maxImagePixels) throw new InputError("The image is too large (over 50 megapixels).");
  const { width, height } = targetSize(img.width, img.height);
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, width, height);
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(img, 0, 0, width, height);
  return finishPage(canvas, width, height, pageNumber, "image");
}

function finishPage(
  canvas: Canvas,
  width: number,
  height: number,
  pageNumber: number,
  origin: PreparedPage["origin"],
  textWords?: OcrWord[],
): PreparedPage {
  const rgba = canvas.getContext("2d").getImageData(0, 0, width, height).data;
  const gray = stretchContrast(toGray(rgba, width, height));
  const binary = binarize(gray, width, height);
  return { pageNumber, width, height, displayPng: canvas.toBuffer("image/png"), binary, textWords, origin };
}

// ───────────────────────────── PDF ─────────────────────────────

type PdfJs = typeof import("pdfjs-dist/legacy/build/pdf.mjs");
let pdfjsPromise: Promise<PdfJs> | undefined;
function pdfjs(): Promise<PdfJs> {
  pdfjsPromise ??= import("pdfjs-dist/legacy/build/pdf.mjs");
  return pdfjsPromise;
}

function pdfjsAssetDir(sub: string): string {
  // Resolve from the app root so this works from ESM (vitest/Next) and CJS (tsx worker) alike.
  const require = createRequire(path.join(process.cwd(), "package.json"));
  // pdfjs wants a "/"-terminated path; on Windows backslashes fail its check.
  return (path.join(path.dirname(require.resolve("pdfjs-dist/package.json")), sub) + "/").replace(/\\/g, "/");
}

interface PdfTextItem {
  str: string;
  transform: number[];
  width: number;
  height: number;
}

/** Split PDF text items into words with pixel bboxes in the rendered page's coordinate space. */
function textItemsToWords(items: PdfTextItem[], toPx: (x: number, y: number) => [number, number]): OcrWord[] {
  const words: OcrWord[] = [];
  for (const it of items) {
    if (!it.str || !it.str.trim()) continue;
    const [, , c, d, e, f] = it.transform;
    const fontH = Math.hypot(c, d) || it.height || 10;
    const charW = it.str.length ? it.width / it.str.length : 0;
    const re = /\S+/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(it.str))) {
      const xa = e + m.index * charW;
      const xb = xa + m[0].length * charW;
      const [px0, py0] = toPx(xa, f + fontH * 0.8);
      const [px1, py1] = toPx(xb, f - fontH * 0.2);
      words.push({
        text: m[0],
        bbox: { x0: Math.min(px0, px1), y0: Math.min(py0, py1), x1: Math.max(px0, px1), y1: Math.max(py0, py1) },
        confidence: 1,
      });
    }
  }
  return words;
}

/**
 * Rasterize every page of a PDF at ~300 dpi. Pages whose text layer has real text keep those words
 * (origin "pdf-text"); image-only pages (scans) are marked "pdf-scan" and must be OCR'd.
 */
export async function preparePdf(
  buf: Buffer,
  opts: { maxPages?: number; dpi?: number; onPage?: (done: number, total: number) => void } = {},
): Promise<PreparedPage[]> {
  const lib = await pdfjs();
  const maxPages = opts.maxPages ?? IMPORT_LIMITS.maxPdfPages;
  let doc;
  let task;
  try {
    task = lib.getDocument({
      data: new Uint8Array(buf),
      standardFontDataUrl: pdfjsAssetDir("standard_fonts"),
      cMapUrl: pdfjsAssetDir("cmaps"),
      cMapPacked: true,
      verbosity: 0,
    });
    doc = await task.promise;
  } catch (err) {
    const name = (err as Error)?.name;
    if (name === "PasswordException") throw new InputError("The PDF is password-protected.");
    throw new InputError("The PDF could not be read (corrupt or unsupported).");
  }
  try {
    if (doc.numPages > maxPages) throw new InputError(`The PDF has ${doc.numPages} pages; the limit is ${maxPages}.`);
    const pages: PreparedPage[] = [];
    for (let n = 1; n <= doc.numPages; n++) {
      const page = await doc.getPage(n);
      const base = page.getViewport({ scale: 1 });
      let scale = (opts.dpi ?? PDF_DPI) / 72;
      const long = Math.max(base.width, base.height) * scale;
      if (long > MAX_LONG_SIDE * 1.4) scale *= (MAX_LONG_SIDE * 1.4) / long;
      const viewport = page.getViewport({ scale });
      const width = Math.ceil(viewport.width);
      const height = Math.ceil(viewport.height);
      const canvas = createCanvas(width, height);
      const ctx = canvas.getContext("2d");
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, width, height);
      await page.render({
        canvas: canvas as unknown as HTMLCanvasElement,
        canvasContext: ctx as unknown as CanvasRenderingContext2D,
        viewport,
      }).promise;

      const text = await page.getTextContent();
      const items = (text.items as unknown[]).filter((i): i is PdfTextItem => typeof (i as PdfTextItem).str === "string");
      const chars = items.reduce((n2, i) => n2 + i.str.replace(/\s/g, "").length, 0);
      const toPx = (x: number, y: number) => viewport.convertToViewportPoint(x, y) as [number, number];
      const hasText = chars >= 3;
      pages.push(finishPage(canvas, width, height, n, hasText ? "pdf-text" : "pdf-scan", hasText ? textItemsToWords(items, toPx) : undefined));
      page.cleanup();
      opts.onPage?.(n, doc.numPages);
    }
    return pages;
  } finally {
    await task.destroy();
  }
}

/** Prepare any accepted upload (image or PDF) into OCR-ready pages, numbered from `firstPage`. */
export async function prepareUpload(
  buf: Buffer,
  firstPage: number,
  opts: { maxPdfPages?: number } = {},
): Promise<PreparedPage[]> {
  const kind = sniffImportFile(buf);
  if (!kind) throw new InputError("Unsupported file type.");
  if (kind.kind === "pdf") {
    const pages = await preparePdf(buf, { maxPages: opts.maxPdfPages });
    return pages.map((p) => ({ ...p, pageNumber: firstPage + p.pageNumber - 1 }));
  }
  return [await prepareImage(buf, firstPage)];
}
