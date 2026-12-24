/**
 * Draws the PWA / app icons as real PNG files with @napi-rs/canvas (no fonts, pure vector paths):
 *   public/icons/icon-192.png, icon-512.png        rounded violet tile, beamed eighth notes
 *   public/icons/icon-maskable-512.png             full-bleed tile, glyph inside the 80% safe zone
 *   public/icons/apple-touch-icon.png (180)        full-bleed (iOS applies its own mask)
 *   public/icons/shortcut-upload-96.png, shortcut-songs-96.png
 * Run: npm run icons:generate
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createCanvas, type SKRSContext2D } from "@napi-rs/canvas";

const OUT = join(process.cwd(), "public", "icons");
const VIOLET_TOP = "#8b5cf6"; // violet-500
const VIOLET_BOTTOM = "#6d28d9"; // violet-700
const WHITE = "#ffffff";

function roundRect(ctx: SKRSContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function background(ctx: SKRSContext2D, size: number, radius: number) {
  const g = ctx.createLinearGradient(0, 0, size, size);
  g.addColorStop(0, VIOLET_TOP);
  g.addColorStop(1, VIOLET_BOTTOM);
  ctx.fillStyle = g;
  if (radius > 0) {
    roundRect(ctx, 0, 0, size, size, radius);
    ctx.fill();
  } else {
    ctx.fillRect(0, 0, size, size);
  }
}

/** Two beamed eighth notes centred in a box of `box` px at (cx, cy). */
function notes(ctx: SKRSContext2D, cx: number, cy: number, box: number) {
  const u = box / 100;
  ctx.save();
  ctx.translate(cx - 54 * u, cy - 47 * u);
  ctx.fillStyle = WHITE;
  const head = (x: number, y: number) => {
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(-0.4);
    ctx.beginPath();
    ctx.ellipse(0, 0, 13 * u, 9.5 * u, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  };
  head(30 * u, 78 * u);
  head(76 * u, 70 * u);
  const stemW = 5.5 * u;
  ctx.fillRect(30 * u + 7.5 * u, 24 * u, stemW, 54 * u);
  ctx.fillRect(76 * u + 7.5 * u, 16 * u, stemW, 54 * u);
  // Beam (slanted parallelogram) joining the stem tops.
  ctx.beginPath();
  ctx.moveTo(30 * u + 7.5 * u, 24 * u);
  ctx.lineTo(76 * u + 7.5 * u + stemW, 16 * u);
  ctx.lineTo(76 * u + 7.5 * u + stemW, 30 * u);
  ctx.lineTo(30 * u + 7.5 * u, 38 * u);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

function upArrow(ctx: SKRSContext2D, size: number) {
  const u = size / 100;
  ctx.strokeStyle = WHITE;
  ctx.lineWidth = 9 * u;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.beginPath();
  ctx.moveTo(50 * u, 72 * u);
  ctx.lineTo(50 * u, 28 * u);
  ctx.moveTo(30 * u, 46 * u);
  ctx.lineTo(50 * u, 26 * u);
  ctx.lineTo(70 * u, 46 * u);
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(28 * u, 80 * u);
  ctx.lineTo(72 * u, 80 * u);
  ctx.stroke();
}

function png(size: number, draw: (ctx: SKRSContext2D) => void, file: string) {
  const canvas = createCanvas(size, size);
  const ctx = canvas.getContext("2d");
  draw(ctx);
  const buf = canvas.toBuffer("image/png");
  writeFileSync(join(OUT, file), buf);
  console.log(`wrote public/icons/${file} (${size}x${size}, ${buf.length} bytes)`);
}

mkdirSync(OUT, { recursive: true });

for (const size of [192, 512]) {
  png(
    size,
    (ctx) => {
      background(ctx, size, size * 0.22);
      notes(ctx, size / 2, size / 2, size * 0.62);
    },
    `icon-${size}.png`,
  );
}
// Maskable: launchers crop to a circle/squircle; keep the glyph inside the central 80% (safe zone r = 40%).
png(
  512,
  (ctx) => {
    background(ctx, 512, 0);
    notes(ctx, 256, 256, 512 * 0.5);
  },
  "icon-maskable-512.png",
);
png(
  180,
  (ctx) => {
    background(ctx, 180, 0);
    notes(ctx, 90, 90, 180 * 0.6);
  },
  "apple-touch-icon.png",
);
png(
  96,
  (ctx) => {
    background(ctx, 96, 96 * 0.22);
    upArrow(ctx, 96);
  },
  "shortcut-upload-96.png",
);
png(
  96,
  (ctx) => {
    background(ctx, 96, 96 * 0.22);
    notes(ctx, 48, 48, 96 * 0.62);
  },
  "shortcut-songs-96.png",
);
