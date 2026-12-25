/**
 * Music symbol catalogue: what each road-map mark prints, and the bilingual symbol guide (English name +
 * Khmer meaning) shown in the editor and optionally printed as the last PDF page. Pure data, isomorphic.
 */
import type { BarMark } from "./model";

/** Text printed for navigation marks at the right end of a bar (segno/coda/fermata are glyphs). */
export const MARK_TEXT: Partial<Record<BarMark, string>> = {
  ds: "D.S.",
  dc: "D.C.",
  dsAlCoda: "D.S. al Coda",
  dcAlCoda: "D.C. al Coda",
  dcAlFine: "D.C. al Fine",
  dsAlFine: "D.S. al Fine",
  fine: "Fine",
};

/** Editor checkbox labels for every mark. */
export const MARK_LABELS: Record<BarMark, string> = {
  segno: "Segno 𝄋",
  coda: "Coda 𝄌",
  toCoda: "To Coda",
  ds: "D.S.",
  dc: "D.C.",
  dsAlCoda: "D.S. al Coda",
  dcAlCoda: "D.C. al Coda",
  dcAlFine: "D.C. al Fine",
  dsAlFine: "D.S. al Fine",
  fine: "Fine",
  fermata: "Fermata 𝄐",
};

/** SMuFL (Bravura) code points used by the renderers and the guide. */
export const SMUFL = {
  repeatLeft: "\uE040",
  repeatRight: "\uE041",
  segno: "\uE047",
  coda: "\uE048",
  repeat1Bar: "\uE500",
  repeat2Bars: "\uE501",
  fermata: "\uE4C0",
  restWhole: "\uE4E3",
  restQuarter: "\uE4E5",
  flat: "\uE260",
  natural: "\uE261",
  sharp: "\uE262",
  staccato: "\uE4A2",
  quarterNote: "\uECA5",
} as const;

/** One piece of a symbol's picture: a music-font glyph, plain/italic text, or a drawn tie arc. */
export type GlyphPart = { music: string } | { text: string; italic?: boolean; bold?: boolean } | { tie: true };

export interface SymbolEntry {
  id: string;
  glyph: GlyphPart[];
  name: string;
  khmer: string;
  /** How to write it in this app (editor hint). */
  howTo: string;
}

export interface SymbolGroup {
  id: string;
  title: string;
  khmerTitle: string;
  entries: SymbolEntry[];
}

export const SYMBOL_GROUPS: SymbolGroup[] = [
  {
    id: "repeats",
    title: "Repeat signs",
    khmerTitle: "សញ្ញាត្រឡប់",
    entries: [
      { id: "repeatStart", glyph: [{ music: SMUFL.repeatLeft }], name: "Start Repeat", khmer: "ចាប់ផ្ដើមផ្នែកដែលត្រូវលេងម្ដងទៀត។", howTo: "Bar: “Repeat starts here”" },
      { id: "repeatEnd", glyph: [{ music: SMUFL.repeatRight }], name: "End Repeat", khmer: "ត្រឡប់ទៅចំណុច Start Repeat។", howTo: "Bar: “Repeat ends here”" },
      {
        id: "repeatSection",
        glyph: [{ music: SMUFL.repeatLeft }, { text: " ... " }, { music: SMUFL.repeatRight }],
        name: "Repeat Section",
        khmer: "លេងផ្នែកនោះម្ដងទៀត។",
        howTo: "Start + end repeat, or section “Play × 2”",
      },
    ],
  },
  {
    id: "roadmap",
    title: "D.S. / D.C. / Coda",
    khmerTitle: "សញ្ញាត្រឡប់ពិសេស",
    entries: [
      { id: "segno", glyph: [{ music: SMUFL.segno }], name: "Segno", khmer: "ចំណុចសម្គាល់សម្រាប់ត្រឡប់", howTo: "Bar mark “Segno”" },
      { id: "coda", glyph: [{ music: SMUFL.coda }], name: "Coda", khmer: "ចំណុចចូលទៅផ្នែកចុងក្រោយ", howTo: "Bar mark “Coda” (and “To Coda”)" },
      { id: "ds", glyph: [{ text: "D.S.", italic: true }], name: "Dal Segno", khmer: "ត្រឡប់ទៅ Segno", howTo: "Bar mark “D.S.”" },
      { id: "dc", glyph: [{ text: "D.C.", italic: true }], name: "Da Capo", khmer: "ត្រឡប់ទៅដើមបទ", howTo: "Bar mark “D.C.”" },
      { id: "dsAlCoda", glyph: [{ text: "D.S. al Coda", italic: true }], name: "Dal Segno al Coda", khmer: "ត្រឡប់ទៅ Segno រួចទៅ Coda", howTo: "Bar mark “D.S. al Coda”" },
      { id: "dcAlFine", glyph: [{ text: "D.C. al Fine", italic: true }], name: "Da Capo al Fine", khmer: "ត្រឡប់ទៅដើម រួចបញ្ចប់នៅ Fine", howTo: "Bar mark “D.C. al Fine”" },
    ],
  },
  {
    id: "measures",
    title: "Repeat bars & endings",
    khmerTitle: "សញ្ញាច្រៀង និងលេងម្ដងទៀត",
    entries: [
      { id: "simile", glyph: [{ music: SMUFL.repeat1Bar }], name: "Repeat Measure (%)", khmer: "លេងតួមុនម្ដងទៀត", howTo: "Bar: “Repeat previous bar (%)”" },
      { id: "simile2", glyph: [{ music: SMUFL.repeat2Bars }], name: "Two-bar Repeat", khmer: "សញ្ញាត្រឡប់ពីរផ្នែក (អាស្រ័យលើការសរសេរ)", howTo: "Bar: “Repeat previous 2 bars”" },
      { id: "fine", glyph: [{ text: "Fine", italic: true, bold: true }], name: "Fine", khmer: "បញ្ចប់បទ", howTo: "Bar mark “Fine”" },
      { id: "volta", glyph: [{ text: "1.  2." }], name: "First / Second Ending", khmer: "ចុងវគ្គទី១ និងទី២", howTo: "Bar: “Ending (volta)” 1 or 2" },
    ],
  },
  {
    id: "other",
    title: "Other signs",
    khmerTitle: "សញ្ញាផ្សេងៗក្នុងភ្លេង",
    entries: [
      { id: "fermata", glyph: [{ music: SMUFL.fermata }], name: "Fermata", khmer: "អូសសំឡេងឱ្យយូរ", howTo: "Bar mark “Fermata” or note !ferm" },
      { id: "rest", glyph: [{ music: SMUFL.restQuarter }], name: "Rest", khmer: "សម្រាក", howTo: "Melody r/4, r/2 …" },
      { id: "sharp", glyph: [{ music: SMUFL.sharp }], name: "Sharp", khmer: "ឡើងកន្លះសូរ", howTo: "Melody F#4" },
      { id: "flat", glyph: [{ music: SMUFL.flat }], name: "Flat", khmer: "ចុះកន្លះសូរ", howTo: "Melody Bb4" },
      { id: "natural", glyph: [{ music: SMUFL.natural }], name: "Natural", khmer: "ត្រឡប់ទៅសូរធម្មតា", howTo: "Automatic: B4 in F major prints B♮" },
      { id: "staccato", glyph: [{ music: SMUFL.staccato }], name: "Staccato", khmer: "លេងខ្លីៗ", howTo: "Melody C5/4!stacc" },
      { id: "tie", glyph: [{ tie: true }], name: "Tie", khmer: "ភ្ជាប់សូរឱ្យជាប់គ្នា", howTo: "Melody D5/2~ D5/4" },
    ],
  },
];

export const KEYBOARD_REMINDERS: { term: string; khmer: string }[] = [
  { term: "Repeat", khmer: "លេងម្ដងទៀត។" },
  { term: "D.S.", khmer: "ត្រឡប់ទៅ Segno។" },
  { term: "D.C.", khmer: "ត្រឡប់ទៅដើមបទ។" },
  { term: "Coda", khmer: "ទៅផ្នែកចុងក្រោយ។" },
  { term: "Fine", khmer: "បញ្ចប់បទ។" },
  { term: "%", khmer: "លេងតួមុនដដែល។" },
];

export const SYMBOL_GUIDE_TITLE = { en: "Symbols", km: "សញ្ញាភ្លេង", reminders: "Keyboard reminders", remindersKm: "សញ្ញាដែលគួរចងចាំពេលលេង Keyboard" } as const;
