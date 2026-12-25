/**
 * Real OCR integration tests (tesseract.js + pdfjs + @napi-rs/canvas, no mocks).
 * First run downloads eng.traineddata (~3 MB) into node_modules/.cache/tesseract unless
 * OCR_LANG_PATH points at a local copy. Set OCR_SKIP_INTEGRATION=1 to skip.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { sheetDocumentSchema } from "@/lib/sheet/model";
import { prepareImage, preparePdf } from "./input";
import { createOcrEngine, recognizeDocument, recognitionToSheet, type OcrEngine } from "./recognize";
import {
  BAND_SHEET_BARS,
  BAND_SHEET_CUES,
  renderBandSheetPng,
  FIXTURE_ARTIST,
  FIXTURE_BARS,
  FIXTURE_CHORDS,
  FIXTURE_TITLE,
  renderFixturePng,
  renderScannedPdf,
  renderTextPdf,
} from "./test-fixtures";
import type { RecognitionResult } from "./types";

const skip = process.env.OCR_SKIP_INTEGRATION === "1";
const T = 180_000;

function chordsInOrder(r: RecognitionResult): string[] {
  return r.pages.flatMap((p) =>
    [...p.chords].sort((a, b) => (a.barIndex ?? 0) - (b.barIndex ?? 0) || a.bbox.x0 - b.bbox.x0).map((c) => c.normalized),
  );
}

/** Fraction of expected chords found in order (longest common subsequence / expected). */
export function orderedRecall(expected: string[], got: string[]): number {
  const dp = Array.from({ length: expected.length + 1 }, () => new Array<number>(got.length + 1).fill(0));
  for (let i = 1; i <= expected.length; i++)
    for (let j = 1; j <= got.length; j++)
      dp[i][j] = expected[i - 1] === got[j - 1] ? dp[i - 1][j - 1] + 1 : Math.max(dp[i - 1][j], dp[i][j - 1]);
  return dp[expected.length][got.length] / expected.length;
}

describe.skipIf(skip)("OCR integration (real tesseract)", () => {
  let engine: OcrEngine;
  beforeAll(async () => {
    engine = await createOcrEngine();
  }, T);
  afterAll(async () => {
    await engine?.terminate();
  });

  it(
    "reads chords, title, artist, staff and bars from a rendered chord-sheet PNG",
    async () => {
      const page = await prepareImage(renderFixturePng(), 1);
      const result = await recognizeDocument([page], { engine });
      const got = chordsInOrder(result);
      console.info("[ocr fixture png] chords:", got.join(" "), "| title:", result.title, "| artist:", result.artist);

      expect(result.title).toBe(FIXTURE_TITLE);
      expect(result.artist).toBe(FIXTURE_ARTIST);
      expect(result.meta.key).toEqual({ tonic: "D", mode: "minor" });
      expect(result.meta.bpm).toBe(96);
      const p = result.pages[0];
      expect(p.source).toBe("ocr");
      expect(p.staves).toHaveLength(1);
      expect(p.staves[0].barLines.length).toBeGreaterThanOrEqual(4);
      expect(got).toEqual(FIXTURE_CHORDS);

      const doc = recognitionToSheet(result);
      expect(() => sheetDocumentSchema.parse(doc)).not.toThrow();
      expect(doc.title).toBe(FIXTURE_TITLE);
      expect(doc.sections.map((s) => s.label)).toEqual(["Verse", "Chorus", "Outro"]);
      const bars = doc.sections.flatMap((s) => s.bars.map((b) => b.chords.map((c) => c.symbol)));
      expect(bars).toEqual(FIXTURE_BARS);
      expect(doc.sections[0].bars[0].lyrics).toMatch(/Walking/);
    },
    T,
  );

  it(
    "reads a band lead sheet: chords on the staves token by token, cues, % and a one-line header",
    async () => {
      const page = await prepareImage(renderBandSheetPng(), 1);
      const t0 = Date.now();
      const result = await recognizeDocument([page], { engine });
      const doc = recognitionToSheet(result, { title: "Band" });
      const bars = doc.sections.flatMap((s) => s.bars);
      console.info("[ocr band sheet]", Date.now() - t0, "ms; bars:", bars.map((b) => b.chords.map((c) => c.symbol).join(" ")).join(" | "));
      expect(result.pages[0].staves).toHaveLength(2);
      expect(result.header?.layout).toBe("line");
      expect(result.meta.bpm).toBe(96);
      expect(doc.layout).toMatchObject({ header: "line", tempoMark: true, barsPerSystem: 4 });
      // "%" in the chord row repeats the previous chord.
      const want = BAND_SHEET_BARS.map((b, i) => (b[0] === "%" ? BAND_SHEET_BARS[i - 1] : b).join(" "));
      expect(bars.map((b) => b.chords.map((c) => c.symbol).join(" "))).toEqual(want);
      expect(bars[2].chords.map((c) => c.beat)).toEqual([1, 3]);
      for (const [bar, cue] of BAND_SHEET_CUES) expect(bars[bar].cue).toBe(cue);
      expect(doc.title).toBe("Band");
    },
    T,
  );

  it(
    "OCRs an image-only (scanned) PDF by rasterizing it",
    async () => {
      const pdf = await renderScannedPdf();
      const pages = await preparePdf(pdf);
      expect(pages).toHaveLength(1);
      expect(pages[0].origin).toBe("pdf-scan");
      expect(pages[0].textWords).toBeUndefined();
      const result = await recognizeDocument(pages, { engine });
      const got = chordsInOrder(result);
      console.info("[ocr fixture scanned pdf] chords:", got.join(" "), "| recall:", orderedRecall(FIXTURE_CHORDS, got));
      expect(result.pages[0].source).toBe("ocr");
      expect(result.title).toBe(FIXTURE_TITLE);
      expect(got).toEqual(FIXTURE_CHORDS);
      expect(result.pages[0].staves).toHaveLength(1);
    },
    T,
  );

  it(
    "uses the text layer of a text-based PDF instead of OCR",
    async () => {
      const pages = await preparePdf(await renderTextPdf());
      expect(pages[0].origin).toBe("pdf-text");
      const result = await recognizeDocument(pages, { engine });
      expect(result.pages[0].source).toBe("pdf-text");
      expect(result.title).toBe("Text Layer Song");
      expect(chordsInOrder(result)).toEqual(["G", "D", "Em", "C"]);
      const doc = recognitionToSheet(result);
      expect(doc.sections[0].label).toBe("Verse 1");
      expect(doc.sections[0].bars).toHaveLength(4);
    },
    T,
  );

  it(
    "applies EXIF orientation when decoding JPEGs",
    async () => {
      const c = createCanvas(300, 100);
      const g = c.getContext("2d");
      g.fillStyle = "#fff";
      g.fillRect(0, 0, 300, 100);
      const jpg = c.toBuffer("image/jpeg");
      // Minimal EXIF APP1 (big-endian TIFF) with Orientation = 6 (rotate 90° CW).
      const tiff = Buffer.from([0x4d, 0x4d, 0, 0x2a, 0, 0, 0, 8, 0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, 6, 0, 0, 0, 0, 0, 0]);
      const payload = Buffer.concat([Buffer.from("Exif\0\0", "binary"), tiff]);
      const app1 = Buffer.concat([Buffer.from([0xff, 0xe1, (payload.length + 2) >> 8, (payload.length + 2) & 255]), payload]);
      const rotated = Buffer.concat([jpg.subarray(0, 2), app1, jpg.subarray(2)]);
      const page = await prepareImage(rotated, 1);
      expect(page.height).toBeGreaterThan(page.width);
      const img = await loadImage(page.displayPng);
      expect(img.height).toBeGreaterThan(img.width);
    },
    T,
  );
});
