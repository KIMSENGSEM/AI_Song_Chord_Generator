/**
 * Staff (5-line stave) and bar-line detection on a binarized page.
 * Pure module: works on a `Uint8Array` where 1 = ink, 0 = paper, row-major `width × height`.
 *
 * Method: horizontal projection with long-run detection finds candidate staff lines; groups of
 * five evenly spaced lines become staves; inside each stave, columns that are inked over the full
 * stave height (and clear just above and below it, which rejects note stems) are bar lines.
 */
import type { Staff } from "./types";

export interface Bitmap {
  width: number;
  height: number;
  /** 1 = ink. */
  data: Uint8Array;
}

interface HLine {
  y: number;
  thickness: number;
  x0: number;
  x1: number;
}

/** Longest horizontal ink run in a row, tolerating gaps of up to `maxGap` pixels. */
function longestRun(bm: Bitmap, y: number, maxGap: number): { len: number; x0: number; x1: number } {
  const { width, data } = bm;
  const row = y * width;
  let best = { len: 0, x0: 0, x1: 0 };
  let start = -1;
  let lastInk = -1;
  for (let x = 0; x < width; x++) {
    if (data[row + x]) {
      if (start < 0 || x - lastInk - 1 > maxGap) start = x;
      lastInk = x;
      const len = lastInk - start + 1;
      if (len > best.len) best = { len, x0: start, x1: lastInk };
    }
  }
  return best;
}

function findHorizontalLines(bm: Bitmap, minRunFrac: number): HLine[] {
  const minRun = Math.max(40, Math.round(bm.width * minRunFrac));
  const maxGap = Math.max(2, Math.round(bm.width / 400));
  const lines: HLine[] = [];
  let cur: { y0: number; y1: number; x0: number; x1: number } | null = null;
  const maxThickness = Math.max(3, Math.round(bm.height / 250));
  for (let y = 0; y < bm.height; y++) {
    const run = longestRun(bm, y, maxGap);
    if (run.len >= minRun) {
      if (cur && y === cur.y1 + 1) {
        cur.y1 = y;
        cur.x0 = Math.min(cur.x0, run.x0);
        cur.x1 = Math.max(cur.x1, run.x1);
      } else {
        if (cur) pushLine(cur);
        cur = { y0: y, y1: y, x0: run.x0, x1: run.x1 };
      }
    }
  }
  if (cur) pushLine(cur);
  return lines;

  function pushLine(c: { y0: number; y1: number; x0: number; x1: number }) {
    const thickness = c.y1 - c.y0 + 1;
    // Thick horizontal bands are filled boxes/underlines, not staff lines.
    if (thickness <= maxThickness) lines.push({ y: (c.y0 + c.y1) / 2, thickness, x0: c.x0, x1: c.x1 });
  }
}

/** Find staves; returns them top to bottom with bar lines filled in. */
export function detectStaves(bm: Bitmap, opts: { minRunFrac?: number } = {}): Staff[] {
  const lines = findHorizontalLines(bm, opts.minRunFrac ?? 0.3);
  const staves: Staff[] = [];
  const maxSpacing = bm.height * 0.05;
  let i = 0;
  while (i + 4 < lines.length) {
    const group = lines.slice(i, i + 5);
    const gaps = group.slice(1).map((l, k) => l.y - group[k].y);
    const mean = gaps.reduce((a, b) => a + b, 0) / gaps.length;
    const even = gaps.every((g) => Math.abs(g - mean) <= Math.max(1.5, mean * 0.2));
    const left = Math.max(...group.map((l) => l.x0));
    const right = Math.min(...group.map((l) => l.x1));
    const overlap = right - left;
    const minLen = Math.min(...group.map((l) => l.x1 - l.x0));
    if (even && mean >= 4 && mean <= maxSpacing && overlap >= minLen * 0.8) {
      const staff: Staff = {
        top: group[0].y,
        bottom: group[4].y,
        left,
        right,
        lineYs: group.map((l) => l.y),
        spacing: mean,
        barLines: [],
      };
      staff.barLines = detectBarLines(bm, staff);
      staves.push(staff);
      i += 5;
    } else {
      i += 1;
    }
  }
  return staves;
}

/** Columns inked across the whole stave and clear just outside it. */
export function detectBarLines(bm: Bitmap, staff: Staff): number[] {
  const { width, height, data } = bm;
  const top = Math.max(0, Math.round(staff.top));
  const bottom = Math.min(height - 1, Math.round(staff.bottom));
  const span = bottom - top + 1;
  const clearance = Math.max(2, Math.round(staff.spacing * 0.9));
  const aboveY0 = Math.max(0, top - clearance - Math.round(staff.spacing * 0.6));
  const aboveY1 = Math.max(0, top - Math.round(staff.spacing * 0.4));
  const belowY0 = Math.min(height - 1, bottom + Math.round(staff.spacing * 0.4));
  const belowY1 = Math.min(height - 1, bottom + clearance + Math.round(staff.spacing * 0.6));

  const isBar: boolean[] = [];
  const x0 = Math.max(0, Math.floor(staff.left) - 3);
  const x1 = Math.min(width - 1, Math.ceil(staff.right) + 3);
  // Pass 1: columns inked over the full stave height (allow ±1 px wobble for slight rotation).
  const full = new Uint8Array(width);
  for (let x = x0; x <= x1; x++) {
    let inked = 0;
    for (let y = top; y <= bottom; y++) {
      const r = y * width;
      if (data[r + x] || (x > 0 && data[r + x - 1]) || (x < width - 1 && data[r + x + 1])) inked++;
    }
    full[x] = inked >= span * 0.92 ? 1 : 0;
  }
  const outsideInk = (x: number, ya: number, yb: number) => {
    let n = 0;
    for (let y = ya; y <= yb; y++) if (data[y * width + x]) n++;
    return yb >= ya ? n / (yb - ya + 1) : 0;
  };
  /** A stem spanning the whole stave has a note head next to it; a bar line has clear space. */
  const hasNoteheadBeside = (x: number): boolean => {
    const reach = Math.max(4, Math.round(staff.spacing * 1.2));
    let ink = 0;
    let total = 0;
    for (let y = top; y <= bottom; y++) {
      if (staff.lineYs.some((ly) => Math.abs(ly - y) <= 2)) continue; // skip staff-line rows
      const r = y * width;
      for (let dx = 3; dx <= reach; dx++) {
        for (const xx of [x - dx, x + dx]) {
          if (xx < 0 || xx >= width || full[xx]) continue; // other bar lines (double bars) don't count
          total++;
          if (data[r + xx]) ink++;
        }
      }
    }
    return total > 0 && ink / total > 0.06;
  };
  // Pass 2: stems extend past one edge of the stave; bar lines stop at both edges.
  for (let x = x0; x <= x1; x++) {
    isBar[x - x0] =
      full[x] === 1 &&
      outsideInk(x, aboveY0, aboveY1) < 0.5 &&
      outsideInk(x, belowY0, belowY1) < 0.5 &&
      !hasNoteheadBeside(x);
  }

  // Merge adjacent bar columns; double bar lines (close pairs) collapse into one.
  const xs: number[] = [];
  const mergeDist = Math.max(3, staff.spacing * 0.8);
  let runStart = -1;
  for (let k = 0; k <= isBar.length; k++) {
    if (k < isBar.length && isBar[k]) {
      if (runStart < 0) runStart = k;
    } else if (runStart >= 0) {
      const runEnd = k - 1;
      // Too wide = a filled block (beam, text), not a bar line.
      if (runEnd - runStart + 1 <= Math.max(6, staff.spacing * 0.6)) {
        const cx = x0 + (runStart + runEnd) / 2;
        const prev = xs[xs.length - 1];
        if (prev !== undefined && cx - prev <= mergeDist) xs[xs.length - 1] = cx;
        else xs.push(cx);
      }
      runStart = -1;
    }
  }
  return xs.map((x) => Math.round(x));
}

/**
 * Paint every stave (lines, bar lines and anything between them, e.g. note heads) white so the
 * text recognizer only sees chord symbols and words above/below the staves.
 */
export function maskStaves(bm: Bitmap, staves: Staff[]): Bitmap {
  const out = new Uint8Array(bm.data);
  for (const s of staves) {
    const pad = Math.max(2, Math.round(s.spacing * 0.5));
    const y0 = Math.max(0, Math.floor(s.top - pad));
    const y1 = Math.min(bm.height - 1, Math.ceil(s.bottom + pad));
    const x0 = Math.max(0, Math.floor(s.left - pad));
    const x1 = Math.min(bm.width - 1, Math.ceil(s.right + pad));
    for (let y = y0; y <= y1; y++) out.fill(0, y * bm.width + x0, y * bm.width + x1 + 1);
  }
  return { width: bm.width, height: bm.height, data: out };
}
