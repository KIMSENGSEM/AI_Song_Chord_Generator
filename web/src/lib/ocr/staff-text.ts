/**
 * Token-by-token reading of the text around staves (Node only — runs in the worker).
 *
 * Page-level OCR cannot segment handwritten chord symbols that sit right on top of a stave (they
 * touch note stems, ledger notes and the top line). For pages with staves this pass:
 *   1. removes the staff lines (glyphs crossing them are kept),
 *   2. takes the connected components in the band above each stave, drops stems / beams /
 *      brackets / ties / dots, and groups the rest into tokens,
 *   3. OCRs every token on its own, upscaled, restricted to chord characters, and repairs
 *      handwriting confusions (repairHandwrittenChord),
 *   4. does the same below each stave for cue words (OR+VIO, BASS, VIO),
 *   5. looks inside each bar for a lone "%" (simile).
 * Every token that does not read as a chord / cue is dropped — nothing is guessed.
 */
import { CHORD_CHAR_WHITELIST, parseCue, repairHandwrittenChord } from "./chords";
import { belowBandTokens, chordBandTokens, connectedComponents, eraseThinStrokes, removeStaffLines, staffBands, type GlyphCluster } from "./glyphs";
import { bitmapToPng, cropBitmap } from "./input";
import type { OcrEngine } from "./recognize";
import type { Bitmap } from "./staff";
import type { Annotation, BBox, RecognizedChord, Staff } from "./types";

const CUE_WHITELIST = "ABCDEFGHIJKLMNOPQRSTUVWXYZ+";
const SIMILE_WHITELIST = "%/o0";
/** Capitals-only re-read for tokens whose root came out lower-case or empty. */
const ROOT_WHITELIST = "ABCDEFG7m%";
/** A token that is only a chord suffix (the root was read as a separate token). */
const SUFFIX_ONLY = /^(m|m7|7|9|6|maj7|sus4|[tTzZ1lI])$/;
/** Letter height the token crops are scaled to before OCR. */
const TARGET_LETTER_PX = 44;

export interface StaffTextResult {
  /** Chords read above each stave (staffIndex set). */
  chords: RecognizedChord[];
  annotations: Annotation[];
  /** Tokens looked at / OCR calls made (for logs and timing). */
  stats: { tokens: number; ocrCalls: number; chordTokens: number; rejected: string[] };
  /** Per-token readings, only when `trace` is requested (diagnostics; never logged in production). */
  trace?: { band: "chords" | "below" | "simile"; staffIndex: number; box: BBox; text: string; result: string | null }[];
}

let seq = 0;
const nextId = (page: number, prefix: string) => `p${page}${prefix}${(++seq).toString(36)}`;

function cropToken(bm: Bitmap, k: BBox, letterH: number): { png: Buffer } {
  const pad = Math.max(6, Math.round(letterH * 0.45));
  const crop = cropBitmap(bm, k.x0, k.y0, k.x1, k.y1, pad);
  const scale = Math.min(4, Math.max(1, TARGET_LETTER_PX / Math.max(1, letterH)));
  return { png: bitmapToPng(crop, scale) };
}

async function readToken(engine: Required<Pick<OcrEngine, "recognizeRestricted">>, bm: Bitmap, k: BBox, letterH: number, whitelist: string, mode: "word" | "line" | "char" = "word") {
  const { png } = cropToken(bm, k, letterH);
  const words = await engine.recognizeRestricted(png, whitelist, mode);
  const text = words.map((w) => w.text).join("");
  const confidence = words.length ? words.reduce((a, w) => a + w.confidence, 0) / words.length : 0;
  return { text, confidence };
}

/** Split a token at its widest internal gap (e.g. a coda sign glued to the chord after it). */
function splitAtWidestGap(k: GlyphCluster): GlyphCluster[] | null {
  const parts = [...k.parts].sort((a, b) => a.x0 - b.x0);
  let best = -1;
  let bestGap = 0;
  let reach = parts[0].x1;
  for (let i = 1; i < parts.length; i++) {
    const gap = parts[i].x0 - reach;
    if (gap > bestGap) {
      bestGap = gap;
      best = i;
    }
    reach = Math.max(reach, parts[i].x1);
  }
  if (best < 0 || bestGap < 1) return null;
  const mk = (ps: typeof parts): GlyphCluster => ({
    x0: Math.min(...ps.map((p) => p.x0)),
    y0: Math.min(...ps.map((p) => p.y0)),
    x1: Math.max(...ps.map((p) => p.x1)),
    y1: Math.max(...ps.map((p) => p.y1)),
    parts: ps,
  });
  return [mk(parts.slice(0, best)), mk(parts.slice(best))];
}

/** Read chords above, cues below and simile signs inside every stave of a page. */
export async function readStaffText(
  binary: Bitmap,
  staves: Staff[],
  pageNumber: number,
  engine: OcrEngine,
  opts: { trace?: boolean } = {},
): Promise<StaffTextResult> {
  const trace: NonNullable<StaffTextResult["trace"]> | undefined = opts.trace ? [] : undefined;
  const stats = { tokens: 0, ocrCalls: 0, chordTokens: 0, rejected: [] as string[] };
  const chords: RecognizedChord[] = [];
  const annotations: Annotation[] = [];
  if (!engine.recognizeRestricted || staves.length === 0) return { chords, annotations, stats };
  const eng = { recognizeRestricted: engine.recognizeRestricted.bind(engine) };
  const clean = removeStaffLines(binary, staves);
  const bands = staffBands(staves, binary);

  for (const band of bands) {
    const staff = staves[band.staffIndex];

    // 1. Chords above the stave. Ties / slurs glued to letters are thinned away first.
    const bandComps = connectedComponents(clean, band.chords);
    const thinned = eraseThinStrokes(clean, bandComps, staff);
    const comps = thinned === clean ? bandComps : connectedComponents(thinned, band.chords);
    const first = chordBandTokens(comps, staff, thinned);
    const { letterH, brackets } = first;
    // Letters sitting right on the top line merge with note heads / stems below them and are
    // dropped above; cut the band at the top line and take letter-sized pieces that are new.
    const cut = connectedComponents(thinned, { ...band.chords, y1: staff.top - staff.spacing * 0.2 }).filter(
      (c) =>
        c.touchesBottom &&
        c.y1 - c.y0 >= letterH * 0.75 &&
        c.x1 - c.x0 >= staff.spacing * 0.8 &&
        c.x1 - c.x0 <= letterH * 1.6 &&
        !first.tokens.some((t) => Math.min(t.x1, c.x1) - Math.max(t.x0, c.x0) > 0),
    );
    const tokens = [...first.tokens, ...cut.map((c) => ({ x0: c.x0, y0: c.y0, x1: c.x1, y1: c.y1, parts: [c], cut: true }))].sort((a, b) => a.x0 - b.x0);
    type Reading = { box: BBox; text: string; confidence: number; normalized: string | null };
    const readings: Reading[] = [];
    const readChord = async (k: BBox): Promise<Omit<Reading, "box">> => {
      stats.ocrCalls++;
      let r = await readToken(eng, thinned, k, letterH, CHORD_CHAR_WHITELIST);
      let normalized = repairHandwrittenChord(r.text);
      // Lower-case or missing root ("a" for a handwritten G, "b" for D, nothing at all): re-read
      // with capitals only. Empty readings are retried only for letter-sized tokens (not rests).
      const rootless = r.text ? !/^[A-G%068]/.test(r.text) : k.y1 - k.y0 >= letterH * 0.8;
      if (rootless) {
        stats.ocrCalls++;
        const r2 = await readToken(eng, thinned, k, letterH, ROOT_WHITELIST);
        const n2 = repairHandwrittenChord(r2.text);
        if (n2 && /^[A-G%]/.test(r2.text)) {
          r = r2;
          normalized = n2;
        } else if (k.x1 - k.x0 <= letterH * 1.2) {
          // Still nothing: a lone letter-sized glyph, read as one capital.
          stats.ocrCalls++;
          const r3 = await readToken(eng, thinned, k, letterH, "ABCDEFG", "char");
          const n3 = repairHandwrittenChord(r3.text);
          if (n3) {
            r = r3;
            normalized = n3;
          }
        }
      }
      return { text: r.text, confidence: r.confidence, normalized };
    };
    /**
     * Read a token; when the reading is missing, suffix-only ("7" for a "B7"), or a single letter
     * for a token far wider than one chord (a tie end or second chord glued on), split it at its
     * widest gap and read the halves (two levels deep at most).
     */
    const readSplit = async (k: GlyphCluster, depth: number): Promise<Reading[]> => {
      const r = await readChord(k);
      const w = k.x1 - k.x0;
      const splittable = k.parts.length > 1 && w > letterH * 1.3 && depth < 2;
      const wholeOk = Boolean(r.normalized) && !SUFFIX_ONLY.test(r.text);
      const suspicious = !wholeOk || (w > letterH * 2.2 && /^[A-G][#b]?$/.test(r.normalized!));
      const whole: Reading[] = [{ box: k, ...r }];
      if (!splittable || !suspicious) return whole;
      const halves = splitAtWidestGap(k);
      if (!halves) return whole;
      const parts: Reading[] = [];
      for (const h of halves) if (h.y1 - h.y0 >= letterH * 0.55) parts.push(...(await readSplit(h, depth + 1)));
      const roots = parts.filter((p) => p.normalized && !SUFFIX_ONLY.test(p.text));
      // A valid whole reading is replaced only when the halves give two chords.
      if (wholeOk) return roots.length >= 2 ? parts : whole;
      return parts;
    };
    for (const k of tokens) {
      stats.tokens++;
      for (const r of await readSplit(k, 0)) {
        trace?.push({ band: "chords", staffIndex: band.staffIndex, box: r.box, text: r.text, result: r.normalized });
        readings.push(r);
      }
    }
    // "D" + "7" written with a gap read as two tokens: glue a suffix-only token ("7", "m", "m7")
    // to the chord just before it.
    const merged: Reading[] = [];
    for (const r of readings) {
      const prev = merged[merged.length - 1];
      if (SUFFIX_ONLY.test(r.text)) {
        const narrow = r.box.x1 - r.box.x0 <= letterH * (/^m/.test(r.text) ? 1.5 : 0.9);
        if (narrow && prev?.normalized && prev.normalized !== "%" && r.box.x0 - prev.box.x1 < letterH * 1.1) {
          const n = repairHandwrittenChord(prev.normalized + r.text.replace(/^[tTzZ1lI]$/, "7"));
          if (n) {
            prev.normalized = n;
            prev.text = prev.text + r.text;
            prev.box = { x0: prev.box.x0, y0: Math.min(prev.box.y0, r.box.y0), x1: r.box.x1, y1: Math.max(prev.box.y1, r.box.y1) };
            prev.confidence = Math.min(prev.confidence, r.confidence, 0.69);
          }
        }
        continue;
      }
      if (!r.normalized) {
        if (r.text) stats.rejected.push(r.text);
        continue;
      }
      merged.push({ ...r });
    }
    for (const r of merged) {
      stats.chordTokens++;
      chords.push({
        id: nextId(pageNumber, "h"),
        symbol: r.text.slice(0, 32) || r.normalized!,
        normalized: r.normalized!,
        bbox: { x0: r.box.x0, y0: r.box.y0, x1: r.box.x1, y1: r.box.y1 },
        // Repaired readings are flagged for review by capping their confidence.
        confidence: Math.round(Math.min(r.confidence, r.normalized === r.text ? 1 : 0.69) * 100) / 100,
        staffIndex: band.staffIndex,
      });
    }

    // Volta brackets: long flat lines above the stave with a hook at the left end. Numbered later.
    for (const b of brackets) {
      if (b.y1 > staff.top) continue;
      annotations.push({ id: nextId(pageNumber, "v"), kind: "volta", bbox: b, confidence: 0.6 });
    }

    // 2. Cue words below the stave.
    const below = belowBandTokens(connectedComponents(clean, band.below), staff);
    for (const k of below.tokens) {
      stats.ocrCalls++;
      let { text, confidence } = await readToken(eng, clean, k, below.letterH, CUE_WHITELIST, "line");
      let cue = parseCue(text);
      if (!cue) {
        stats.ocrCalls++;
        const r2 = await readToken(eng, clean, k, below.letterH, CUE_WHITELIST, "word");
        const c2 = parseCue(r2.text);
        if (c2) ({ text, confidence, cue } = { ...r2, cue: c2 });
      }
      trace?.push({ band: "below", staffIndex: band.staffIndex, box: k, text, result: cue });
      if (!cue) continue;
      annotations.push({ id: nextId(pageNumber, "q"), kind: "cue", text: cue, bbox: { x0: k.x0, y0: k.y0, x1: k.x1, y1: k.y1 }, confidence: Math.round(confidence * 100) / 100 });
    }

    // 3. A lone "%" in the middle of a bar = simile (repeat the previous bar).
    const bounds = [staff.left, ...staff.barLines.filter((x) => x > staff.left + staff.spacing && x < staff.right - staff.spacing), staff.right];
    const inStaff = connectedComponents(clean, { x0: staff.left, x1: staff.right, y0: staff.top + staff.spacing * 0.3, y1: staff.bottom - staff.spacing * 0.3 });
    for (let i = 0; i + 1 < bounds.length; i++) {
      const a = bounds[i] + staff.spacing * 0.6;
      const b = bounds[i + 1] - staff.spacing * 0.6;
      if (b - a < staff.spacing * 3) continue;
      const parts = inStaff.filter((c) => c.x0 >= a && c.x1 <= b && c.area > 4);
      if (parts.length === 0 || parts.length > 4) continue;
      const box = { x0: Math.min(...parts.map((p) => p.x0)), y0: Math.min(...parts.map((p) => p.y0)), x1: Math.max(...parts.map((p) => p.x1)), y1: Math.max(...parts.map((p) => p.y1)) };
      const w = box.x1 - box.x0;
      const h = box.y1 - box.y0;
      const mid = (box.x0 + box.x1) / 2;
      // Centred, about two spaces tall, nothing else in the bar (no note heads or stems).
      if (h < staff.spacing * 1.5 || h > staff.spacing * 3.6 || w < staff.spacing * 1 || w > staff.spacing * 3.5) continue;
      if (Math.abs(mid - (a + b) / 2) > (b - a) * 0.3) continue;
      stats.ocrCalls++;
      const { text, confidence } = await readToken(eng, clean, box, h, SIMILE_WHITELIST);
      trace?.push({ band: "simile", staffIndex: band.staffIndex, box, text, result: repairHandwrittenChord(text) });
      if (repairHandwrittenChord(text) !== "%") continue;
      annotations.push({ id: nextId(pageNumber, "s"), kind: "simile", bbox: box, confidence: Math.round(confidence * 100) / 100 });
    }
  }
  return { chords, annotations, stats, ...(trace ? { trace } : {}) };
}
