import { describe, expect, it } from "vitest";
import { detectStaves, maskStaves, type Bitmap } from "./staff";

function blank(width: number, height: number): Bitmap {
  return { width, height, data: new Uint8Array(width * height) };
}
function hline(bm: Bitmap, y: number, x0: number, x1: number, t = 2) {
  for (let yy = y; yy < y + t; yy++) bm.data.fill(1, yy * bm.width + x0, yy * bm.width + x1);
}
function vline(bm: Bitmap, x: number, y0: number, y1: number, t = 2) {
  for (let y = y0; y <= y1; y++) for (let xx = x; xx < x + t; xx++) bm.data[y * bm.width + xx] = 1;
}
function blob(bm: Bitmap, cx: number, cy: number, rx: number, ry: number) {
  for (let y = cy - ry; y <= cy + ry; y++)
    for (let x = cx - rx; x <= cx + rx; x++) if (((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2 <= 1) bm.data[y * bm.width + x] = 1;
}
function drawStaff(bm: Bitmap, top: number, sp: number, left: number, right: number, bars: number[]) {
  for (let i = 0; i < 5; i++) hline(bm, top + i * sp, left, right);
  for (const x of bars) vline(bm, x, top, top + 4 * sp + 1);
}

describe("detectStaves", () => {
  it("finds staves and their bar lines", () => {
    const bm = blank(1200, 800);
    drawStaff(bm, 100, 20, 50, 1150, [50, 400, 750, 1148]);
    drawStaff(bm, 400, 20, 50, 1150, [50, 600, 1148]);
    const staves = detectStaves(bm);
    expect(staves).toHaveLength(2);
    expect(staves[0].spacing).toBeCloseTo(20, 0);
    expect(staves[0].barLines.map((x) => Math.round(x / 10) * 10)).toEqual([50, 400, 750, 1150]);
    expect(staves[1].barLines).toHaveLength(3);
  });

  it("does not take a note stem that spans the stave, or one that sticks out, for a bar line", () => {
    const bm = blank(1200, 400);
    drawStaff(bm, 100, 20, 50, 1150, [50, 1148]);
    // stem from a note head inside the stave up through the top line
    blob(bm, 300, 170, 12, 8);
    vline(bm, 311, 100, 170);
    // stem sticking out above the stave
    blob(bm, 600, 150, 12, 8);
    vline(bm, 611, 40, 150);
    // a plain bar line
    vline(bm, 900, 100, 181);
    const [staff] = detectStaves(bm);
    expect(staff.barLines.map((x) => Math.round(x))).toEqual([51, 901, 1149]);
  });

  it("ignores unrelated horizontal rules and uneven line groups", () => {
    const bm = blank(1000, 600);
    hline(bm, 50, 0, 1000);
    for (const y of [200, 215, 240, 300, 310]) hline(bm, y, 100, 900);
    expect(detectStaves(bm)).toEqual([]);
  });
});

describe("maskStaves", () => {
  it("clears the stave area and leaves text above it", () => {
    const bm = blank(400, 300);
    drawStaff(bm, 150, 10, 20, 380, [20, 378]);
    bm.data[100 * 400 + 50] = 1; // a "chord" pixel above
    const staves = detectStaves(bm, { minRunFrac: 0.3 });
    expect(staves).toHaveLength(1);
    const masked = maskStaves(bm, staves);
    expect(masked.data[100 * 400 + 50]).toBe(1);
    expect(masked.data[150 * 400 + 100]).toBe(0);
    expect(bm.data[150 * 400 + 100]).toBe(1); // original untouched
  });
});
