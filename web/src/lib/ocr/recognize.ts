/**
 * Chord-sheet recognition (Node only — runs in the worker).
 *
 * Text recognition uses tesseract.js 7 (WASM, LSTM engine, English). Language data:
 *   - tesseract.js does not bundle traineddata. On first use the worker downloads
 *     `eng.traineddata.gz` (LSTM "best_int" model, ~2.9 MB) from the jsDelivr CDN
 *     (`https://cdn.jsdelivr.net/npm/@tesseract.js-data/eng/4.0.0_best_int`) and writes it to
 *     `cachePath`. Later runs read the cached file and need no network.
 *   - We cache under `OCR_CACHE_DIR` (default `node_modules/.cache/tesseract`, already gitignored).
 *   - Offline / air-gapped: set `OCR_LANG_PATH` to a local directory (or your own HTTPS mirror)
 *     containing `eng.traineddata.gz`; tesseract.js then reads it from there instead of the CDN.
 *
 * Pipeline per page: detect staves on the binarized image → mask staves out → OCR (or take the
 * PDF text layer) → group words into lines → classify lines (title / artist / section / chords /
 * lyrics / text) → chord tokens with boxes → bar layout (staff bar lines, "|" separators, spacing).
 */
import path from "node:path";
import { createWorker, OEM, PSM, type Worker } from "tesseract.js";
import { classifyLine, parseSectionMarker, parseSheetMeta, type ClassifiedToken } from "./chords";
import { bitmapToPng, cropBitmap, type PreparedPage } from "./input";
import type { Bitmap } from "./staff";
import { detectStaves, maskStaves } from "./staff";
import { annotateBars } from "./to-sheet";
import type { BBox, OcrLine, OcrWord, RecognitionPage, RecognitionResult, RecognizedChord, SheetMeta, Staff } from "./types";

export { recognitionToSheet, layoutPage, annotateBars, countSheetChords } from "./to-sheet";

export const OCR_ENGINE_ID = "tesseract.js@7/eng";

export interface OcrEngine {
  /** "sparse" = whole page (sparse text); "line" = one text line (used to re-read chord lines). */
  recognize(png: Buffer, mode?: "sparse" | "line"): Promise<OcrWord[]>;
  terminate(): Promise<void>;
}

/**
 * The LSTM decoder sometimes emits a phantom second glyph for an isolated letter ("C" → "Cc"),
 * whose box starts where the real glyph starts. Drop symbols that restart inside the previous one.
 */
export function dedupeSymbols(w: { text: string; symbols?: { text: string; bbox: BBox }[] | null }): string {
  const syms = w.symbols ?? [];
  if (syms.length < 2) return w.text;
  const kept: { text: string; bbox: BBox }[] = [];
  for (const s of syms) {
    const prev = kept[kept.length - 1];
    if (prev && s.bbox.x0 <= prev.bbox.x0 + (prev.bbox.x1 - prev.bbox.x0) * 0.35) continue;
    kept.push(s);
  }
  return kept.map((s) => s.text).join("");
}

export function ocrCacheDir(): string {
  return process.env.OCR_CACHE_DIR || path.join(process.cwd(), "node_modules", ".cache", "tesseract");
}

/** Start a tesseract.js worker (one per job; ~1 s to start once the language data is cached). */
export async function createOcrEngine(): Promise<OcrEngine> {
  const cachePath = ocrCacheDir();
  const { mkdir } = await import("node:fs/promises");
  await mkdir(cachePath, { recursive: true });
  const worker: Worker = await createWorker("eng", OEM.LSTM_ONLY, {
    cachePath,
    ...(process.env.OCR_LANG_PATH ? { langPath: process.env.OCR_LANG_PATH } : {}),
  });
  await worker.setParameters({
    // Sparse text finds widely spaced chord symbols that block segmentation would split or drop.
    tessedit_pageseg_mode: PSM.SPARSE_TEXT,
    preserve_interword_spaces: "1",
    user_defined_dpi: "300",
  });
  let currentMode: "sparse" | "line" = "sparse";
  return {
    async recognize(png, mode = "sparse") {
      if (mode !== currentMode) {
        await worker.setParameters({ tessedit_pageseg_mode: mode === "line" ? PSM.SINGLE_LINE : PSM.SPARSE_TEXT });
        currentMode = mode;
      }
      const { data } = await worker.recognize(png, {}, { blocks: true, text: false });
      const words: OcrWord[] = [];
      for (const block of data.blocks ?? []) {
        for (const para of block.paragraphs) {
          for (const line of para.lines) {
            for (const w of line.words) {
              const text = dedupeSymbols(w).trim();
              if (!text) continue;
              words.push({ text, bbox: { ...w.bbox }, confidence: Math.max(0, Math.min(1, w.confidence / 100)) });
            }
          }
        }
      }
      return words;
    },
    async terminate() {
      await worker.terminate();
    },
  };
}

// ───────────────────────────── Layout analysis (pure) ─────────────────────────────

const height = (b: BBox) => b.y1 - b.y0;
const union = (bs: BBox[]): BBox => ({
  x0: Math.min(...bs.map((b) => b.x0)),
  y0: Math.min(...bs.map((b) => b.y0)),
  x1: Math.max(...bs.map((b) => b.x1)),
  y1: Math.max(...bs.map((b) => b.y1)),
});

/**
 * Group words into text lines by vertical overlap (independent of tesseract's block layout, which
 * often splits widely spaced chord lines into several blocks).
 */
export function groupWordsIntoLines(words: OcrWord[]): OcrWord[][] {
  const sorted = [...words].sort((a, b) => (a.bbox.y0 + a.bbox.y1) / 2 - (b.bbox.y0 + b.bbox.y1) / 2);
  const lines: { bbox: BBox; words: OcrWord[] }[] = [];
  for (const w of sorted) {
    const c = (w.bbox.y0 + w.bbox.y1) / 2;
    let target: (typeof lines)[number] | undefined;
    for (let i = lines.length - 1; i >= 0 && i >= lines.length - 3; i--) {
      const l = lines[i];
      const overlap = Math.min(l.bbox.y1, w.bbox.y1) - Math.max(l.bbox.y0, w.bbox.y0);
      const minH = Math.max(1, Math.min(height(l.bbox), height(w.bbox)));
      if (overlap / minH >= 0.5 && c >= l.bbox.y0 - minH * 0.2 && c <= l.bbox.y1 + minH * 0.2) {
        target = l;
        break;
      }
    }
    if (target) {
      target.words.push(w);
      target.bbox = union([target.bbox, w.bbox]);
    } else {
      lines.push({ bbox: { ...w.bbox }, words: [w] });
    }
  }
  return lines.map((l) => l.words.sort((a, b) => a.bbox.x0 - b.bbox.x0));
}

/** Drop OCR noise: tiny specks and garbage tokens made of punctuation only. */
function isNoise(w: OcrWord, medianH: number): boolean {
  if (height(w.bbox) < Math.max(5, medianH * 0.3)) return true;
  if (/^[^A-Za-z0-9%|/#♯♭°ø\-–—]+$/.test(w.text)) return true;
  return w.confidence < 0.2 && w.text.length <= 2 && !/^[A-G]/.test(w.text);
}

let chordSeq = 0;
const nextChordId = (page: number) => `p${page}c${(++chordSeq).toString(36)}`;

export interface PageAnalysis {
  lines: OcrLine[];
  chords: RecognizedChord[];
  meta: SheetMeta;
}

/** Classify lines and extract chords from positioned words. Pure; exported for tests. */
export function analyzeWords(words: OcrWord[], pageNumber: number): PageAnalysis {
  const hs = words.map((w) => height(w.bbox)).sort((a, b) => a - b);
  const medianH = hs.length ? hs[hs.length >> 1] : 0;
  const clean = words.filter((w) => !isNoise(w, medianH));
  const lines: OcrLine[] = [];
  const chords: RecognizedChord[] = [];
  let meta: SheetMeta = {};

  for (const lineWords of groupWordsIntoLines(clean)) {
    let wordsLeft = lineWords;
    const marker = parseSectionMarker(wordsLeft.map((w) => w.text));
    if (marker) {
      const rest = wordsLeft.slice(marker.consumed);
      const restIsChords = rest.length === 0 || classifyLine(rest.map((w) => w.text)).isChordLine;
      if (restIsChords) {
        const markerWords = wordsLeft.slice(0, marker.consumed);
        lines.push({
          text: markerWords.map((w) => w.text).join(" "),
          bbox: union(markerWords.map((w) => w.bbox)),
          kind: "section",
          words: markerWords,
          section: marker.section,
        });
        wordsLeft = rest;
        if (wordsLeft.length === 0) continue;
      }
    }

    const cls = classifyLine(wordsLeft.map((w) => w.text));
    const bbox = union(wordsLeft.map((w) => w.bbox));
    const text = wordsLeft.map((w) => w.text).join(" ");
    if (!cls.isChordLine) {
      lines.push({ text, bbox, kind: "lyrics", words: wordsLeft });
      const m = parseSheetMeta(text);
      meta = { ...m, ...meta };
      continue;
    }

    const separators: number[] = [];
    cls.tokens.forEach((t: ClassifiedToken, i) => {
      const w = wordsLeft[i];
      if (t.role === "separator") separators.push(Math.round((w.bbox.x0 + w.bbox.x1) / 2));
      if (t.role === "chord" || t.role === "repeat") {
        if (t.leadingBar) separators.push(Math.round(w.bbox.x0));
        if (t.trailingBar) separators.push(Math.round(w.bbox.x1));
        chords.push({
          id: nextChordId(pageNumber),
          symbol: t.text,
          normalized: t.role === "repeat" ? "%" : t.chord!.normalized,
          bbox: w.bbox,
          confidence: w.confidence,
        });
      }
    });
    lines.push({ text, bbox, kind: "chords", words: wordsLeft, ...(separators.length ? { barSeparators: separators.sort((a, b) => a - b) } : {}) });
  }
  return { lines: lines.sort((a, b) => a.bbox.y0 - b.bbox.y0), chords, meta };
}

/**
 * Title = the tallest text line in the top third of the first page (ties → top-most); it must be
 * noticeably larger than body text or be the first line on the page. Artist = a "by …" /
 * "Artist: …" line, else the next text line just below the title.
 */
export function detectTitleArtist(page: { height: number; lines: OcrLine[] }): { title?: string; artist?: string; titleIdx?: number; artistIdx?: number } {
  const candidates = page.lines
    .map((l, i) => ({ l, i }))
    .filter(({ l }) => l.kind === "lyrics" && l.bbox.y0 < page.height * 0.35 && /[A-Za-z]{2,}/.test(l.text) && !/^\s*(key|capo|tempo|bpm)\b/i.test(l.text));
  if (candidates.length === 0) return {};
  const bodyH = (() => {
    const hs = page.lines.filter((l) => l.kind !== "section").map((l) => height(l.bbox)).sort((a, b) => a - b);
    return hs[hs.length >> 1] ?? 0;
  })();
  const firstTextIdx = candidates[0].i;
  const best = [...candidates].sort((a, b) => height(b.l.bbox) - height(a.l.bbox) || a.l.bbox.y0 - b.l.bbox.y0)[0];
  const isLarge = height(best.l.bbox) >= bodyH * 1.2;
  const title = isLarge ? best : candidates.find((c) => c.i === firstTextIdx)!;
  const res: { title?: string; artist?: string; titleIdx?: number; artistIdx?: number } = {
    title: title.l.text.replace(/\s+/g, " ").trim(),
    titleIdx: title.i,
  };

  const byLine = candidates.find(({ l, i }) => i !== title.i && /^(by|words\s+and\s+music\s+by|music\s+by|artist\s*:)\s+/i.test(l.text.trim()));
  if (byLine) {
    res.artist = byLine.l.text.trim().replace(/^(by|words\s+and\s+music\s+by|music\s+by|artist\s*:)\s+/i, "");
    res.artistIdx = byLine.i;
  } else {
    const below = candidates.find(
      ({ l, i }) =>
        i !== title.i &&
        l.bbox.y0 > title.l.bbox.y0 &&
        l.bbox.y0 - title.l.bbox.y1 < height(title.l.bbox) * 2.5 &&
        height(l.bbox) <= height(title.l.bbox) &&
        parseSheetMeta(l.text).key === undefined,
    );
    if (below) {
      res.artist = below.l.text.trim();
      res.artistIdx = below.i;
    } else {
      const dash = /^(.+?)\s+[-–—]\s+(.+)$/.exec(res.title!);
      if (dash) {
        res.title = dash[1];
        res.artist = dash[2];
      }
    }
  }
  return res;
}

const chordCount = (ws: OcrWord[]) => {
  const cls = classifyLine(ws.map((w) => w.text));
  return cls.isChordLine ? cls.tokens.filter((t) => t.role === "chord" || t.role === "repeat").length : 0;
};

/**
 * Second pass over chord lines: page-level sparse OCR tends to drop isolated one-letter chords
 * ("C", "F") or merge them with specks. Re-reading the full-width band of each chord line in
 * single-line mode recovers them; the re-read wins when it yields more chords, or as many chords
 * with a mean confidence at least as high.
 */
async function refineChordLines(bm: Bitmap, words: OcrWord[], pageNumber: number, engine: OcrEngine): Promise<OcrWord[]> {
  const pre = analyzeWords(words, pageNumber).lines;
  let current = words;
  for (let i = 0; i < pre.length; i++) {
    const line = pre[i];
    if (line.kind !== "chords") continue;
    const h = line.bbox.y1 - line.bbox.y0;
    const prevY1 = i > 0 ? pre[i - 1].bbox.y1 : 0;
    const nextY0 = i + 1 < pre.length ? pre[i + 1].bbox.y0 : bm.height;
    const y0 = Math.max(prevY1 + 1, line.bbox.y0 - h * 0.35);
    const y1 = Math.min(nextY0 - 1, line.bbox.y1 + h * 0.35);
    if (y1 - y0 < 6) continue;
    const pad = 12;
    const crop = cropBitmap(bm, 0, y0, bm.width, y1, pad);
    const reread = (await engine.recognize(bitmapToPng(crop), "line")).map((w) => ({
      ...w,
      bbox: { x0: w.bbox.x0 - pad, x1: w.bbox.x1 - pad, y0: w.bbox.y0 - pad + Math.floor(y0), y1: w.bbox.y1 - pad + Math.floor(y0) },
    }));
    const inBand = (w: OcrWord) => {
      const c = (w.bbox.y0 + w.bbox.y1) / 2;
      return c >= y0 && c <= y1;
    };
    const old = current.filter(inBand);
    const mean = (ws: OcrWord[]) => (ws.length ? ws.reduce((a, w) => a + w.confidence, 0) / ws.length : 0);
    const gained = chordCount(reread) - chordCount(old);
    if (chordCount(reread) > 0 && (gained > 0 || (gained === 0 && mean(reread) >= mean(old)))) {
      current = [...current.filter((w) => !inBand(w)), ...reread];
    }
  }
  return current;
}

/** Recognize one prepared page. */
export async function recognizePage(page: PreparedPage, engine: OcrEngine | null): Promise<RecognitionPage & { meta: SheetMeta }> {
  const staves: Staff[] = detectStaves(page.binary);
  let words: OcrWord[];
  let source: RecognitionPage["source"];
  if (page.textWords && page.textWords.length > 0) {
    words = page.textWords;
    source = "pdf-text";
  } else {
    if (!engine) throw new Error("OCR engine required for image pages");
    const ocrInput = staves.length ? maskStaves(page.binary, staves) : page.binary;
    words = await engine.recognize(bitmapToPng(ocrInput));
    words = await refineChordLines(ocrInput, words, page.pageNumber, engine);
    source = "ocr";
  }
  const analysis = analyzeWords(words, page.pageNumber);
  const result: RecognitionPage = {
    pageNumber: page.pageNumber,
    width: page.width,
    height: page.height,
    source,
    staves,
    chords: analysis.chords,
    lines: analysis.lines,
  };
  return { ...annotateBars(result), meta: analysis.meta };
}

/** Recognize a whole document (all pages), with progress 0–1. */
export async function recognizeDocument(
  pages: PreparedPage[],
  opts: { engine?: OcrEngine; onProgress?: (fraction: number) => void | Promise<void>; signal?: AbortSignal } = {},
): Promise<RecognitionResult> {
  const needsOcr = pages.some((p) => !p.textWords?.length);
  const engine = opts.engine ?? (needsOcr ? await createOcrEngine() : null);
  const ownsEngine = !opts.engine && engine;
  const warnings: string[] = [];
  const out: RecognitionPage[] = [];
  let meta: SheetMeta = {};
  try {
    for (let i = 0; i < pages.length; i++) {
      if (opts.signal?.aborted) throw new Error("Recognition aborted");
      const { meta: pageMeta, ...page } = await recognizePage(pages[i], engine);
      meta = { ...pageMeta, ...meta };
      out.push(page);
      if (page.chords.length === 0) warnings.push(`No chord symbols were recognized on page ${page.pageNumber}.`);
      await opts.onProgress?.((i + 1) / pages.length);
    }
  } finally {
    if (ownsEngine) await engine.terminate();
  }

  const first = out[0];
  const ta = first ? detectTitleArtist(first) : {};
  if (first) {
    first.lines = first.lines.map((l, i) =>
      i === ta.titleIdx ? { ...l, kind: "title" as const } : i === ta.artistIdx ? { ...l, kind: "artist" as const } : l,
    );
    // Header text above the first chords (Key:, Capo, Tempo) is not lyrics.
    const firstChordY = Math.min(...first.chords.map((c) => c.bbox.y0), ...first.staves.map((s) => s.top));
    first.lines = first.lines.map((l) => (l.kind === "lyrics" && l.bbox.y1 < firstChordY ? { ...l, kind: "text" as const } : l));
  }
  const lowConf = out.reduce((n, p) => n + p.chords.filter((c) => c.confidence < 0.7).length, 0);
  if (lowConf > 0) warnings.push(`${lowConf} chord(s) were read with low confidence — please check them.`);
  return { title: ta.title, artist: ta.artist, meta, pages: out, warnings };
}
