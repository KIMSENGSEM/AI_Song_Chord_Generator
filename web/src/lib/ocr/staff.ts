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

/**
 * Horizontal extent of a stave: columns where at least 3 of the 5 lines have ink within ±0.35 spacing
 * (tolerates slight skew and wobble), joined across gaps of up to 2 line spacings; the longest
 * such stretch wins.
 */
export function staffExtent(bm: Bitmap, lineYs: number[], spacing: number): { left: number; right: number } | null {
  const { width, height, data } = bm;
  const band = Math.max(2, Math.round(spacing * 0.35));
  const rows = lineYs.map((y) => {
    const ys: number[] = [];
    for (let yy = Math.round(y) - band; yy <= Math.round(y) + band; yy++) if (yy >= 0 && yy < height) ys.push(yy);
    return ys;
  });
  const maxGap = Math.max(4, Math.round(spacing * 2));
  let best: { left: number; right: number } | null = null;
  let start = -1;
  let last = -1;
  for (let x = 0; x < width; x++) {
    let lines = 0;
    for (const ys of rows) if (ys.some((yy) => data[yy * width + x])) lines++;
    if (lines >= 3) {
      if (start < 0 || x - last - 1 > maxGap) start = x;
      last = x;
      if (!best || last - start > best.right - best.left) best = { left: start, right: last };
    }
  }
  return best;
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
      // Hand-drawn or faded lines break into pieces, so the longest run under-measures the stave:
      // re-measure it across all five lines with a gap tolerance scaled to the line spacing.
      const ext = staffExtent(bm, group.map((l) => l.y), mean) ?? { left, right };
      const staff: Staff = {
        top: group[0].y,
        bottom: group[4].y,
        left: Math.min(left, ext.left),
        right: Math.max(right, ext.right),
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
  const hasNoteheadBeside = (x: number, threshold = 0.06): boolean => {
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
    return total > 0 && ink / total > threshold;
  };
  const lineHalf = Math.max(2, staff.spacing * 0.2);
  /** Width of the ink segment through [xa, xb] on row y, bridging 1 px gaps. */
  const segmentWidth = (y: number, xa: number, xb: number): number => {
    const r = y * width;
    let l = xa;
    while (l - 1 >= 0 && (data[r + l - 1] || (l - 2 >= 0 && data[r + l - 2]))) l--;
    let rr = xb;
    while (rr + 1 < width && (data[r + rr + 1] || (rr + 2 < width && data[r + rr + 2]))) rr++;
    return rr - l + 1;
  };
  /**
   * A stem has its note head (or a beam) attached at one end; a bar line does not. Counts rows near
   * the top or bottom of the stave (staff-line rows skipped) where the ink through the stroke is
   * at least ~0.4 spacing wider than the stroke itself — heads drawn over the stem count too.
   */
  const attachedHead = (xa: number, xb: number): boolean => {
    const endH = Math.round(staff.spacing * 1.3);
    const need = Math.max(3, Math.round(staff.spacing * 0.35));
    const minW = xb - xa + 1 + Math.max(4, Math.round(staff.spacing * 0.4));
    for (const [ya, yb] of [
      [top, top + endH],
      [bottom - endH, bottom],
    ]) {
      let rows = 0;
      for (let y = ya; y <= yb; y++) {
        if (staff.lineYs.some((ly) => Math.abs(ly - y) <= lineHalf)) continue;
        if (segmentWidth(y, xa, xb) >= minW) rows++;
      }
      if (rows >= need) return true;
    }
    return false;
  };

  /** Dense ink right next to one end of the stroke (hollow or detached heads). */
  const headBesideEnd = (xa: number, xb: number): boolean => {
    const endH = Math.round(staff.spacing * 1.2);
    const reach = Math.max(4, Math.round(staff.spacing * 1.1));
    for (const [ya, yb] of [
      [top, top + endH],
      [bottom - endH, bottom],
    ]) {
      for (const [ca, cb] of [
        [xa - reach, xa - 2],
        [xb + 2, xb + reach],
      ]) {
        let ink = 0;
        let total = 0;
        for (let y = ya; y <= yb; y++) {
          if (staff.lineYs.some((ly) => Math.abs(ly - y) <= lineHalf)) continue;
          for (let x = Math.max(0, ca); x <= Math.min(width - 1, cb); x++) {
            total++;
            if (data[y * width + x]) ink++;
          }
        }
        if (total > 0 && ink / total > 0.3) return true;
      }
    }
    return false;
  };

  // Pass 2: group full-height columns into strokes and decide per stroke.
  const runs: { a: number; b: number }[] = [];
  for (let x = x0, start = -1; x <= x1 + 1; x++) {
    const on = x <= x1 && full[x] === 1;
    if (on && start < 0) start = x;
    if (!on && start >= 0) {
      runs.push({ a: start, b: x - 1 });
      start = -1;
    }
  }
  const maxW = Math.max(6, staff.spacing * 1.5);
  const singleW = Math.max(6, staff.spacing * 0.55);
  const pairDist = Math.max(4, staff.spacing * 1.1);
  const accepted: number[] = [];
  runs.forEach((r, i) => {
    const w = r.b - r.a + 1;
    if (w > maxW) return; // filled block (beam, text), not a bar line
    const cxr = (r.a + r.b) / 2;
    const neighbour = [runs[i - 1], runs[i + 1]].find((o) => o && Math.abs((o.a + o.b) / 2 - cxr) <= pairDist && o.b - o.a + 1 <= maxW);
    // Thick+thin pairs (double / repeat / final bar lines) are bar lines even when a segno or coda
    // sign is drawn right on top of them; stems never come in such tight pairs.
    const isDouble = w > singleW || neighbour;
    const mid = Math.round(cxr);
    if (isDouble) {
      // Reject only when both strokes carry their own head (two stems); a sign drawn over one
      // stroke of a double bar must not hide it.
      const ua = Math.min(r.a, neighbour?.a ?? r.a);
      const ub = Math.max(r.b, neighbour?.b ?? r.b);
      const headed = attachedHead(ua, ub) && attachedHead(r.a, r.b) && (!neighbour || attachedHead(neighbour.a, neighbour.b));
      if (!headed) accepted.push(cxr);
      return;
    }
    if (outsideInk(mid, aboveY0, aboveY1) >= 0.5 || outsideInk(mid, belowY0, belowY1) >= 0.5) return;
    if (attachedHead(r.a, r.b) || headBesideEnd(r.a, r.b) || hasNoteheadBeside(mid, 0.2)) return;
    accepted.push(cxr);
  });

  // Close strokes (double bar lines) collapse into one bar line.
  const xs: number[] = [];
  const mergeDist = Math.max(3, staff.spacing * 1.2);
  for (const cx of accepted) {
    const prev = xs[xs.length - 1];
    if (prev !== undefined && cx - prev <= mergeDist) xs[xs.length - 1] = (prev + cx) / 2;
    else xs.push(cx);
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
