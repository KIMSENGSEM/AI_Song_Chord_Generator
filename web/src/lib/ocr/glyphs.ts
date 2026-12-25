/**
 * Glyph geometry around detected staves (pure; no Node APIs): staff-line removal, connected
 * components, the chord band above / cue band below each stave, and grouping glyphs into tokens.
 * Used to read handwritten chord sheets token by token instead of relying on page-level OCR,
 * which cannot segment handwriting that sits right on top of a stave.
 */
import type { Bitmap } from "./staff";
import type { BBox, Staff } from "./types";

export interface Component extends BBox {
  /** Ink pixel count. */
  area: number;
  /** Component reaches the bottom / top edge of the region it was extracted from (it continues outside). */
  touchesBottom: boolean;
  touchesTop: boolean;
}

export interface GlyphCluster extends BBox {
  parts: Component[];
}

/**
 * Remove staff lines but keep glyphs that cross them: within each line's band, ink is cleared
 * only where the vertical ink run through that pixel is no taller than a staff line.
 */
export function removeStaffLines(bm: Bitmap, staves: Staff[]): Bitmap {
  const { width, height } = bm;
  const out = new Uint8Array(bm.data);
  for (const s of staves) {
    // ±0.35 spacing: hand-ruled or bowed lines drift a few pixels from the fitted height.
    const half = Math.max(2, Math.round(s.spacing * 0.2));
    const maxRun = Math.max(3, Math.round(s.spacing * 0.45));
    const x0 = Math.max(0, Math.floor(s.left - s.spacing));
    const x1 = Math.min(width - 1, Math.ceil(s.right + s.spacing));
    for (const ly of s.lineYs) {
      const ya = Math.max(0, Math.round(ly) - half);
      const yb = Math.min(height - 1, Math.round(ly) + half);
      for (let x = x0; x <= x1; x++) {
        let any = false;
        for (let y = ya; y <= yb; y++) if (bm.data[y * width + x]) any = true;
        if (!any) continue;
        let up = ya;
        while (up - 1 >= 0 && bm.data[(up - 1) * width + x]) up--;
        let down = yb;
        while (down + 1 < height && bm.data[(down + 1) * width + x]) down++;
        // Trim the run to inked rows of the band (blank band rows above/below don't count).
        let first = ya;
        while (first <= yb && !bm.data[first * width + x]) first++;
        let last = yb;
        while (last >= ya && !bm.data[last * width + x]) last--;
        const top = first === ya ? up : first;
        const bottom = last === yb ? down : last;
        if (bottom - top + 1 <= maxRun) for (let y = Math.max(ya, top); y <= Math.min(yb, bottom); y++) out[y * width + x] = 0;
      }
    }
  }
  return { width, height, data: out };
}

/** 8-connected components of the ink inside `rect` (clipped to the bitmap). */
export function connectedComponents(bm: Bitmap, rect: BBox): Component[] {
  const { width, height, data } = bm;
  const rx0 = Math.max(0, Math.floor(rect.x0));
  const ry0 = Math.max(0, Math.floor(rect.y0));
  const rx1 = Math.min(width - 1, Math.ceil(rect.x1));
  const ry1 = Math.min(height - 1, Math.ceil(rect.y1));
  if (rx1 < rx0 || ry1 < ry0) return [];
  const w = rx1 - rx0 + 1;
  const h = ry1 - ry0 + 1;
  const seen = new Uint8Array(w * h);
  const out: Component[] = [];
  const stack: number[] = [];
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (seen[i] || !data[(y + ry0) * width + x + rx0]) continue;
      seen[i] = 1;
      stack.push(i);
      let cx0 = x,
        cx1 = x,
        cy0 = y,
        cy1 = y,
        area = 0;
      while (stack.length) {
        const j = stack.pop()!;
        const jx = j % w;
        const jy = (j - jx) / w;
        area++;
        if (jx < cx0) cx0 = jx;
        if (jx > cx1) cx1 = jx;
        if (jy < cy0) cy0 = jy;
        if (jy > cy1) cy1 = jy;
        for (let dy = -1; dy <= 1; dy++) {
          const ny = jy + dy;
          if (ny < 0 || ny >= h) continue;
          for (let dx = -1; dx <= 1; dx++) {
            const nx = jx + dx;
            if (nx < 0 || nx >= w || (dx === 0 && dy === 0)) continue;
            const k = ny * w + nx;
            if (!seen[k] && data[(ny + ry0) * width + nx + rx0]) {
              seen[k] = 1;
              stack.push(k);
            }
          }
        }
      }
      out.push({
        x0: cx0 + rx0,
        y0: cy0 + ry0,
        x1: cx1 + rx0 + 1,
        y1: cy1 + ry0 + 1,
        area,
        touchesTop: cy0 === 0 && ry0 > 0,
        touchesBottom: cy1 === h - 1 && ry1 < height - 1,
      });
    }
  }
  return out;
}

export interface StaffBands {
  staffIndex: number;
  /** Where chord symbols are written: above the stave, dipping a little into it. */
  chords: BBox;
  /** Where cue words (OR+VIO, BASS) are written: below the stave. */
  below: BBox;
}

/**
 * Chord and cue bands for every stave. The gap between two staves is split so that glyphs in its
 * upper ~45% belong under the upper stave (cues) and the rest above the lower stave (chords).
 */
export function staffBands(staves: Staff[], page: { width: number; height: number }): StaffBands[] {
  return staves.map((s, i) => {
    const prev = staves[i - 1];
    const next = staves[i + 1];
    const sp = s.spacing;
    const x0 = Math.max(0, s.left - sp * 2.5);
    const x1 = Math.min(page.width, s.right + sp);
    const chordTop = Math.max(prev ? prev.bottom + (s.top - prev.bottom) * 0.45 : 0, s.top - sp * 6);
    const belowBottom = Math.min(next ? s.bottom + (next.top - s.bottom) * 0.45 : page.height, s.bottom + sp * 5);
    return {
      staffIndex: i,
      chords: { x0, x1, y0: chordTop, y1: s.top + sp * 1.1 },
      below: { x0, x1, y0: s.bottom + sp * 0.35, y1: belowBottom },
    };
  });
}

const median = (xs: number[], fallback: number) => {
  if (!xs.length) return fallback;
  const s = [...xs].sort((a, b) => a - b);
  return s[s.length >> 1];
};

/**
 * Typical letter height in a band: median height of components that are plausibly letters
 * (between 1.2 and 4.5 staff spacings tall); defaults to 2 spacings.
 */
export function letterHeight(comps: Component[], spacing: number): number {
  return median(
    comps.map((c) => c.y1 - c.y0).filter((h) => h >= spacing * 1.2 && h <= spacing * 4.5),
    spacing * 2,
  );
}

/**
 * Group components into word-like tokens. Components whose horizontal gap is below
 * `gapFactor × letter height` (and that overlap vertically) join the same token.
 */
export function clusterGlyphs(comps: Component[], letterH: number, gapFactor = 0.3): GlyphCluster[] {
  const sorted = [...comps].sort((a, b) => a.x0 - b.x0);
  const clusters: GlyphCluster[] = [];
  const gap = Math.max(2, letterH * gapFactor);
  for (const c of sorted) {
    const near = clusters.filter((k) => {
      const dx = c.x0 - k.x1;
      const vOverlap = Math.min(k.y1, c.y1) - Math.max(k.y0, c.y0);
      return dx <= gap && c.x1 >= k.x0 - gap && vOverlap > -letterH * 0.35;
    });
    if (near.length === 0) {
      clusters.push({ x0: c.x0, y0: c.y0, x1: c.x1, y1: c.y1, parts: [c] });
      continue;
    }
    const target = near[0];
    for (const other of near.slice(1)) {
      target.parts.push(...other.parts);
      Object.assign(target, unionBox(target, other));
      clusters.splice(clusters.indexOf(other), 1);
    }
    target.parts.push(c);
    Object.assign(target, unionBox(target, c));
  }
  return clusters.sort((a, b) => a.x0 - b.x0);
}

function unionBox(a: BBox, b: BBox): BBox {
  return { x0: Math.min(a.x0, b.x0), y0: Math.min(a.y0, b.y0), x1: Math.max(a.x1, b.x1), y1: Math.max(a.y1, b.y1) };
}

/**
 * Chord-band candidates for one stave: drops what is not text before tokens are formed —
 * note stems/heads reaching into the stave (touch the band bottom), volta brackets, ties and
 * long dashes (wide and flat), and specks. Returns tokens plus the volta-like brackets found.
 */
export function chordBandTokens(
  comps: Component[],
  staff: Staff,
  bm?: Bitmap,
): { tokens: GlyphCluster[]; letterH: number; brackets: BBox[] } {
  const sp = staff.spacing;
  const brackets: BBox[] = [];
  const keep: Component[] = [];
  for (const c of comps) {
    const w = c.x1 - c.x0;
    const h = c.y1 - c.y0;
    if (c.touchesBottom) continue; // continues into the stave: stem, beam, note head, bar line
    if (c.y1 > staff.top + sp * 0.9) continue;
    if (w > sp * 8 && h < sp * 3) {
      if (!bm || isStraightBracket(bm, c, sp)) brackets.push({ x0: c.x0, y0: c.y0, x1: c.x1, y1: c.y1 });
      continue;
    }
    if (w > sp * 5 && h < sp * 1.6) continue; // tie / slur / long dash
    if (w < 2 && h < 2) continue;
    keep.push(c);
  }
  const letterH = letterHeight(keep, sp);
  const tokens = clusterGlyphs(keep, letterH).filter((k) => {
    const w = k.x1 - k.x0;
    const h = k.y1 - k.y0;
    if (h < letterH * 0.55) return false; // dots, dashes ("G •–" hold marks), small note heads
    if (w > letterH * 4.5) return false; // too wide for a chord symbol
    return true;
  });
  return { tokens, letterH, brackets };
}

/** Cue-band candidates: words below the stave (stems hanging from the stave are dropped). */
export function belowBandTokens(comps: Component[], staff: Staff): { tokens: GlyphCluster[]; letterH: number } {
  const sp = staff.spacing;
  const keep = comps.filter((c) => !c.touchesTop && c.x1 - c.x0 < sp * 6 && c.y1 - c.y0 >= 2);
  const letterH = median(
    keep.map((c) => c.y1 - c.y0).filter((h) => h >= sp * 0.9 && h <= sp * 3.5),
    sp * 1.6,
  );
  const tokens = clusterGlyphs(keep, letterH, 0.6).filter((k) => {
    const h = k.y1 - k.y0;
    const w = k.x1 - k.x0;
    // Cue words are several letters wide; single marks ("7"-like accents, dots) are skipped.
    return h >= letterH * 0.6 && h <= letterH * 1.8 && w >= letterH * 1.2;
  });
  return { tokens, letterH };
}

/**
 * A volta bracket is a straight horizontal line (with short hooks): in most of its columns the
 * top-most ink sits at the same height. Ties and slurs curve.
 */
export function isStraightBracket(bm: Bitmap, c: BBox, spacing: number): boolean {
  const tops: number[] = [];
  for (let x = Math.ceil(c.x0); x < c.x1; x++) {
    for (let y = Math.ceil(c.y0); y < c.y1; y++) {
      if (bm.data[y * bm.width + x]) {
        tops.push(y);
        break;
      }
    }
  }
  if (tops.length < 10) return false;
  const m = median(tops, 0);
  const near = tops.filter((t) => Math.abs(t - m) <= Math.max(2, spacing * 0.35)).length;
  return near / tops.length >= 0.75;
}

/**
 * Ties and slurs are often drawn touching the chord letters, which glues "G ⌒ C ⌒ G" into one
 * wide component. For every component wider than 5 staff spacings that is not a straight
 * bracket, columns holding a single thin stroke (one ink run no thicker than ~0.4 spacing) are
 * erased; letters have several strokes or tall runs per column and survive. Returns the input
 * bitmap unchanged when nothing needed erasing.
 */
export function eraseThinStrokes(bm: Bitmap, comps: Component[], staff: Staff): Bitmap {
  const sp = staff.spacing;
  const wide = comps.filter((c) => c.x1 - c.x0 > sp * 5 && !c.touchesBottom && !isStraightBracket(bm, c, sp));
  if (wide.length === 0) return bm;
  const out = new Uint8Array(bm.data);
  const maxRun = Math.max(3, Math.round(sp * 0.4));
  for (const c of wide) {
    for (let x = Math.ceil(c.x0); x < c.x1; x++) {
      let runs = 0;
      let ink = 0;
      let inRun = false;
      for (let y = Math.ceil(c.y0); y < c.y1; y++) {
        const on = bm.data[y * bm.width + x] === 1;
        if (on) ink++;
        if (on && !inRun) runs++;
        inRun = on;
      }
      if (runs === 1 && ink <= maxRun) for (let y = Math.ceil(c.y0); y < c.y1; y++) out[y * bm.width + x] = 0;
    }
  }
  return { width: bm.width, height: bm.height, data: out };
}
