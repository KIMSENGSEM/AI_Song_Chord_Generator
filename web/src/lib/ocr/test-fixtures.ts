/**
 * Synthetic chord-sheet fixtures for OCR tests and manual end-to-end runs (Node only).
 * Renders a page with a title, artist, section markers, a chord-over-lyrics line, a chord line
 * with "|" bar separators and a 5-line staff with bar lines, note heads and chords above it.
 */
import { createCanvas } from "@napi-rs/canvas";
import PDFDocument from "pdfkit";

export const FIXTURE_TITLE = "Morning Light";
export const FIXTURE_ARTIST = "The Example Band";
/** Chords in reading order, as normalized symbols. */
export const FIXTURE_CHORDS = ["Dm", "Bb", "F", "C", "Gm7", "C7", "Fmaj7", "Bbmaj7", "A7", "Am", "E7", "F", "G", "C"];
/** Expected bars: verse line (spacing), chorus line ("|" separators), outro staff (bar lines). */
export const FIXTURE_BARS = [
  ["Dm"], ["Bb"], ["F"], ["C"],
  ["Gm7", "C7"], ["Fmaj7"], ["Bbmaj7"], ["A7"],
  ["Am"], ["E7"], ["F", "G"], ["C"],
];

export const FIXTURE_SIZE = { width: 2000, height: 1500 };

export function renderFixturePng(): Buffer {
  const { width, height } = FIXTURE_SIZE;
  const c = createCanvas(width, height);
  const g = c.getContext("2d");
  g.fillStyle = "#ffffff";
  g.fillRect(0, 0, width, height);
  g.fillStyle = "#111111";
  g.textBaseline = "alphabetic";

  g.font = "bold 76px sans-serif";
  g.textAlign = "center";
  g.fillText(FIXTURE_TITLE, width / 2, 120);
  g.font = "40px sans-serif";
  g.fillText(FIXTURE_ARTIST, width / 2, 185);
  g.textAlign = "left";
  g.font = "32px sans-serif";
  g.fillText("Key: Dm    Tempo 96", 150, 260);

  // Verse: chords over lyrics, bars by spacing.
  g.font = "bold 36px sans-serif";
  g.fillText("[Verse]", 150, 350);
  g.font = "bold 44px sans-serif";
  const verse: [string, number][] = [["Dm", 150], ["Bb", 560], ["F", 970], ["C", 1380]];
  for (const [s, x] of verse) g.fillText(s, x, 430);
  g.font = "36px sans-serif";
  g.fillText("Walking down the empty road    before the morning sun", 150, 485);

  // Chorus: chord line with bar separators.
  g.font = "bold 36px sans-serif";
  g.fillText("Chorus", 150, 600);
  g.font = "bold 44px sans-serif";
  g.fillText("|  Gm7    C7  |  Fmaj7  |  Bbmaj7  |  A7  |", 150, 680);

  // Outro: staff with bar lines and chords above.
  g.font = "bold 36px sans-serif";
  g.fillText("Outro", 150, 840);
  const top = 1020;
  const sp = 22;
  const left = 150;
  const right = 1850;
  g.strokeStyle = "#111111";
  g.lineWidth = 2;
  for (let i = 0; i < 5; i++) {
    g.beginPath();
    g.moveTo(left, top + i * sp);
    g.lineTo(right, top + i * sp);
    g.stroke();
  }
  const bars = [left, 575, 1000, 1425, right];
  g.lineWidth = 3;
  for (const x of bars) {
    g.beginPath();
    g.moveTo(x, top);
    g.lineTo(x, top + 4 * sp);
    g.stroke();
  }
  // Note heads with stems (stems extend above the stave, like real notation).
  g.lineWidth = 2;
  for (const [x, line] of [[260, 3], [420, 2], [690, 1], [850, 2.5], [1120, 3], [1300, 1.5], [1540, 2], [1720, 3.5]] as [number, number][]) {
    const y = top + line * sp;
    g.beginPath();
    g.ellipse(x, y, sp * 0.65, sp * 0.45, -0.35, 0, Math.PI * 2);
    g.fill();
    g.beginPath();
    g.moveTo(x + sp * 0.6, y);
    g.lineTo(x + sp * 0.6, y - sp * 3.5);
    g.stroke();
  }
  g.font = "bold 44px sans-serif";
  const staffChords: [string, number][] = [["Am", 200], ["E7", 625], ["F", 1050], ["G", 1240], ["C", 1475]];
  for (const [s, x] of staffChords) g.fillText(s, x, top - sp * 4);

  return c.toBuffer("image/png");
}

function collect(doc: PDFKit.PDFDocument): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    doc.on("data", (d: Buffer) => chunks.push(d));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);
  });
}

/** An image-only ("scanned") PDF: one page with the fixture PNG embedded and no text layer. */
export async function renderScannedPdf(png: Buffer = renderFixturePng()): Promise<Buffer> {
  // Page size in points so the PNG maps to ~240 dpi (2000 px over 8.33 in).
  const w = (FIXTURE_SIZE.width / 240) * 72;
  const h = (FIXTURE_SIZE.height / 240) * 72;
  const doc = new PDFDocument({ size: [w, h], margin: 0, autoFirstPage: true });
  const done = collect(doc);
  doc.image(png, 0, 0, { width: w, height: h });
  doc.end();
  return done;
}

/** A text-based PDF (real text layer) with a short chord chart. */
export async function renderTextPdf(): Promise<Buffer> {
  const doc = new PDFDocument({ size: "A4", margin: 50 });
  const done = collect(doc);
  doc.font("Helvetica-Bold").fontSize(26).text("Text Layer Song", 50, 60);
  doc.font("Helvetica").fontSize(14).text("Verse 1", 50, 140);
  doc.font("Helvetica-Bold").fontSize(16).text("G          D          Em          C", 50, 170);
  doc.font("Helvetica").fontSize(14).text("Here is a line of words for the song", 50, 192);
  doc.end();
  return done;
}
