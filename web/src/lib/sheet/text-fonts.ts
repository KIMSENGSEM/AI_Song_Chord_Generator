/**
 * Text font selection for sheet rendering. Pure (no DOM, no font bytes) so layout, renderers, browser and
 * Node export all agree on the same CSS font-family strings.
 *
 * Latin text uses Academico (VexFlow's bundled serif, OFL). Text that contains Khmer gets Battambang
 * (OFL, ./fonts/battambang.ts) as a fallback family: the browser falls back per glyph, and VexFlow's
 * svgWithFontPaths picks the first listed face that has each character, shaping each run with fontkit.
 */
import type { SheetDocument } from "./model";

export const TEXT_FONT = "Academico";
export const KHMER_FONT = "Battambang";
export const MUSIC_FONT = "Bravura";

/** Khmer (U+1780–U+17FF) and Khmer Symbols (U+19E0–U+19FF). */
const KHMER_RE = /[\u1780-\u17FF\u19E0-\u19FF]/;

export function hasKhmer(text: string | undefined | null): boolean {
  return Boolean(text && KHMER_RE.test(text));
}

/** CSS font-family for a piece of text: the base family, plus the Khmer fallback when the text needs it. */
export function textFontFamily(text: string, base: string = TEXT_FONT): string {
  return hasKhmer(text) ? `${base}, ${KHMER_FONT}` : base;
}

/** Every user-visible string of a sheet (for font loading decisions and sanitizing). */
export function sheetStrings(doc: SheetDocument): string[] {
  const out = [doc.title, doc.artist, doc.composer, doc.credit, doc.tempoText, doc.arranger, doc.arrangerLabel, doc.singer, doc.singerLabel, doc.titleLabel, doc.headerNote];
  for (const s of doc.sections) {
    out.push(s.label);
    for (const b of s.bars) {
      out.push(b.lyrics, b.text, b.rehearsal, b.cue);
      for (const n of b.melody ?? []) out.push(n.lyric);
    }
  }
  return out.filter((x): x is string => Boolean(x));
}

/** Does any text on the sheet need the Khmer font? (The browser loads it only then.) */
export function docNeedsKhmerFont(doc: SheetDocument): boolean {
  return sheetStrings(doc).some(hasKhmer);
}
