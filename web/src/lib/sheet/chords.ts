/**
 * Chord symbols: parsing, normalization, key-aware spelling and transposition.
 * Pure and isomorphic (browser editor, Node export, tests).
 *
 * Canonical form: Root[#|b] + quality + optional "/Bass", e.g. "Bbmaj7", "F#m7b5", "C/E", "D7sus4", "C6/9".
 */
import type { SheetDocument } from "./model";

export type Letter = "C" | "D" | "E" | "F" | "G" | "A" | "B";
export type Accidental = "" | "#" | "b";
export type AccidentalPreference = "auto" | "sharps" | "flats";
export type SheetKey = NonNullable<SheetDocument["key"]>;

export interface NoteName {
  letter: Letter;
  accidental: Accidental;
}

export type ChordFamily =
  | "MAJOR"
  | "MINOR"
  | "DOMINANT_7"
  | "MAJOR_7"
  | "MINOR_7"
  | "DIMINISHED"
  | "AUGMENTED"
  | "SUS2"
  | "SUS4"
  | "OTHER";

export interface ParsedChord {
  root: NoteName;
  /** Canonical quality suffix, "" for a major triad (e.g. "m", "7", "maj7", "m7b5", "sus4", "add9", "6/9"). */
  quality: string;
  bass?: NoteName;
  family: ChordFamily;
}

const LETTER_PC: Record<Letter, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
const SHARP_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"] as const;
const FLAT_NAMES = ["C", "Db", "D", "Eb", "E", "F", "Gb", "G", "Ab", "A", "Bb", "B"] as const;
/** Spelling used when nothing else decides: the names musicians write most often. */
const COMMON_NAMES = ["C", "C#", "D", "Eb", "E", "F", "F#", "G", "Ab", "A", "Bb", "B"] as const;

export const mod12 = (n: number) => ((n % 12) + 12) % 12;

export function pitchClass(note: NoteName): number {
  return mod12(LETTER_PC[note.letter] + (note.accidental === "#" ? 1 : note.accidental === "b" ? -1 : 0));
}

export function noteToString(note: NoteName): string {
  return note.letter + note.accidental;
}

function nameToNote(name: string): NoteName {
  return { letter: name[0] as Letter, accidental: (name[1] ?? "") as Accidental };
}

/** Parse "C", "f#", "Bb", "E♭" into a note name; null when invalid. */
export function parseNote(text: string): NoteName | null {
  const m = /^([A-Ga-g])([#b♯♭]?)$/.exec(text.trim());
  if (!m) return null;
  const accidental = m[2] === "♯" ? "#" : m[2] === "♭" ? "b" : (m[2] as Accidental);
  return { letter: m[1].toUpperCase() as Letter, accidental };
}

/** Spell pitch class `pc` with a fixed preference. */
export function spellPitchClass(pc: number, prefer: "sharps" | "flats" | "common"): NoteName {
  const table = prefer === "sharps" ? SHARP_NAMES : prefer === "flats" ? FLAT_NAMES : COMMON_NAMES;
  return nameToNote(table[mod12(pc)]);
}

// ───────────────────────────── Keys ─────────────────────────────

/** Position on the circle of fifths of a major key's pitch class (sharps > 0, flats < 0), conventional spelling. */
const MAJOR_FIFTHS_BY_PC = [0, -5, 2, -3, 4, -1, 6, 1, -4, 3, -2, 5];

/**
 * Number of sharps (positive) or flats (negative) in the key signature as spelled.
 * Enharmonic spellings are respected: F# major = 6, Gb major = -6, D#m = 6, Ebm = -6.
 */
export function keyFifths(key: SheetKey): number {
  const tonic = parseNote(key.tonic);
  if (!tonic) return 0;
  const majorPc = key.mode === "minor" ? mod12(pitchClass(tonic) + 3) : pitchClass(tonic);
  let fifths = MAJOR_FIFTHS_BY_PC[majorPc];
  // Respect the written spelling for the enharmonic pairs.
  const relLetterIdx = "CDEFGAB".indexOf(tonic.letter);
  const majorLetter = key.mode === "minor" ? "CDEFGAB"[(relLetterIdx + 2) % 7] : tonic.letter;
  const conventional = spellFromFifths(fifths);
  if (conventional[0] !== majorLetter) fifths = fifths > 0 ? fifths - 12 : fifths + 12;
  return fifths;
}

function spellFromFifths(fifths: number): string {
  const order = ["Cb", "Gb", "Db", "Ab", "Eb", "Bb", "F", "C", "G", "D", "A", "E", "B", "F#", "C#"];
  return order[fifths + 7] ?? "C";
}

/** Accidental style a key implies for chromatic spelling. */
export function keyPreference(key: SheetKey | undefined): "sharps" | "flats" | "common" {
  if (!key) return "common";
  const f = keyFifths(key);
  return f > 0 ? "sharps" : f < 0 ? "flats" : "common";
}

/**
 * The conventional name of a key with tonic pitch class `pc`. Ambiguous keys (F#/Gb major, D#/Eb minor)
 * are resolved with `tieBreak`.
 */
export function conventionalKey(pc: number, mode: "major" | "minor", tieBreak: "sharps" | "flats" = "flats"): SheetKey {
  const p = mod12(pc);
  const majorNames = ["C", "Db", "D", "Eb", "E", "F", tieBreak === "sharps" ? "F#" : "Gb", "G", "Ab", "A", "Bb", "B"];
  const minorNames = ["C", "C#", "D", tieBreak === "sharps" ? "D#" : "Eb", "E", "F", "F#", "G", "G#", "A", "Bb", "B"];
  return { tonic: (mode === "major" ? majorNames : minorNames)[p], mode };
}

/** VexFlow key-signature spec ("F", "Dm", "F#m", "Bb"). Uses a standard enharmonic when the spelling has > 7 accidentals. */
export function keySignatureSpec(key: SheetKey | undefined): string {
  if (!key) return "C";
  const tonic = parseNote(key.tonic);
  if (!tonic) return "C";
  const f = keyFifths(key);
  const k = Math.abs(f) > 7 ? conventionalKey(pitchClass(tonic), key.mode, f > 0 ? "sharps" : "flats") : key;
  return k.tonic + (k.mode === "minor" ? "m" : "");
}

export function formatKey(key: SheetKey | undefined): string {
  if (!key) return "";
  return `${key.tonic}${key.mode === "minor" ? "m" : ""}`;
}

/** Parse "Dm", "F# minor", "Bb", "Ebmaj" into a key; null when invalid. */
export function parseKey(text: string): SheetKey | null {
  const m = /^\s*([A-Ga-g][#b♯♭]?)\s*(m|min|minor|-)?\s*(maj|major)?\s*$/i.exec(text);
  if (!m) return null;
  const tonic = parseNote(m[1]);
  if (!tonic) return null;
  // "M" alone is ambiguous; only lowercase m / min / minor mean minor.
  const minor = Boolean(m[2]) && m[2] !== "M";
  return { tonic: noteToString(tonic), mode: minor ? "minor" : "major" };
}

export function transposeKey(key: SheetKey, semitones: number, accidentals: AccidentalPreference = "auto"): SheetKey {
  const tonic = parseNote(key.tonic);
  if (!tonic) return key;
  const tieBreak: "sharps" | "flats" =
    accidentals === "sharps" ? "sharps" : accidentals === "flats" ? "flats" : keyFifths(key) > 0 ? "sharps" : "flats";
  return conventionalKey(pitchClass(tonic) + semitones, key.mode, tieBreak);
}

// ───────────────────────────── Chords ─────────────────────────────

const QUALITY_RE =
  /^(m|mMaj|maj|dim|aug)?(6\/9|6|7|9|11|13|5|2)?(sus2|sus4)?((?:add(?:2|4|9|11|13)|[b#](?:5|9|11|13)|alt|no3|no5))*$/;

/** Rewrite the many ways people write a quality into the canonical spelling; validity is checked afterwards. */
function normalizeQuality(raw: string): string {
  let q = raw.replace(/\s+/g, "").replace(/♯/g, "#").replace(/♭/g, "b");
  q = q.replace(/[(),]/g, "");
  // "CM", "Cmaj", "Cmajor" are plain major triads.
  if (/^(M|Ma|MA|maj|Maj|major)$/.test(q)) return "";
  // Half-diminished / diminished / augmented symbols.
  q = q.replace(/^ø7?/, "m7b5").replace(/^°7/, "dim7").replace(/^°/, "dim").replace(/^o7/, "dim7").replace(/^o$/, "dim");
  q = q.replace(/^Δ7?/, "maj7").replace(/Δ/g, "maj");
  // Minor-major seventh before generic minor/major handling.
  q = q.replace(/^(m|min|mi|-)(M|Maj|maj|MA|Δ)(7|9|11|13)/, "mMaj$3");
  // Minor.
  q = q.replace(/^(min|mi|-)(?=$|[0-9sadb#])/, "m");
  // Major seventh written M7 / Ma7 / MA7 / Maj7 / maj.
  q = q.replace(/^(M|Ma|MA|Maj|major)(?=7|9|11|13|$)/, "maj");
  // Augmented / diminished words.
  q = q.replace(/^(\+)(?=$|7|9)/, "aug").replace(/^augmented/, "aug").replace(/^diminished/, "dim");
  // + / - as alterations: 7+5 → 7#5, 7-9 → 7b9.
  q = q.replace(/\+(5|9|11|13)/g, "#$1").replace(/-(5|9|11|13)/g, "b$1");
  // m7(b5) after paren removal is already m7b5. "69" → "6/9".
  q = q.replace(/^(m?)69/, "$16/9");
  // Bare sus means sus4; "sus" after an extension too (7sus → 7sus4).
  q = q.replace(/sus(?!2|4)/, "sus4");
  return q;
}

function familyOf(q: string): ChordFamily {
  if (q === "" || q === "5" || /^(6|6\/9|add\d+)$/.test(q)) return "MAJOR";
  if (/^m(6|6\/9|add\d+)?$/.test(q) || q.startsWith("mMaj")) return "MINOR";
  if (/^m7b5/.test(q)) return "DIMINISHED";
  if (/^m(7|9|11|13)/.test(q)) return "MINOR_7";
  if (/^maj/.test(q)) return "MAJOR_7";
  if (/^dim/.test(q)) return "DIMINISHED";
  if (/^aug/.test(q)) return "AUGMENTED";
  if (/^(7|9|11|13)(sus|$|[b#]|alt|add)/.test(q)) return q.includes("sus") ? "SUS4" : "DOMINANT_7";
  if (/^(sus2|2)$/.test(q)) return "SUS2";
  if (/^sus4$/.test(q)) return "SUS4";
  return "OTHER";
}

/** Parse a chord symbol. Returns null for anything that is not a recognizable chord ("N.C.", "x", "%"…). */
export function parseChord(symbol: string): ParsedChord | null {
  const text = symbol.trim();
  if (!text || text.length > 32) return null;
  let main = text;
  let bass: NoteName | undefined;
  const slash = text.lastIndexOf("/");
  if (slash > 0) {
    const maybeBass = parseNote(text.slice(slash + 1));
    if (maybeBass) {
      bass = maybeBass;
      main = text.slice(0, slash);
    }
  }
  const m = /^([A-Ga-g])([#b♯♭]?)(.*)$/.exec(main);
  if (!m) return null;
  // "Bb" vs "B" + quality starting with "b…" (e.g. "Bb5"): an accidental directly after the root is always an accidental.
  const root = parseNote(m[1] + m[2]);
  if (!root) return null;
  const quality = normalizeQuality(m[3]);
  if (!QUALITY_RE.test(quality)) return null;
  return { root, quality, bass, family: familyOf(quality) };
}

export function isValidChord(symbol: string): boolean {
  return parseChord(symbol) !== null;
}

export function formatChord(chord: Pick<ParsedChord, "root" | "quality" | "bass">): string {
  return noteToString(chord.root) + chord.quality + (chord.bass ? `/${noteToString(chord.bass)}` : "");
}

/** Canonical spelling of a chord symbol, or null when it cannot be parsed. */
export function normalizeChord(symbol: string): string | null {
  const c = parseChord(symbol);
  return c ? formatChord(c) : null;
}

/** Split a chord for typesetting: root, accidental, quality (superscript-able) and bass. */
export function chordParts(symbol: string): { root: string; accidental: Accidental; quality: string; bass?: string } | null {
  const c = parseChord(symbol);
  if (!c) return null;
  return { root: c.root.letter, accidental: c.root.accidental, quality: c.quality, bass: c.bass && noteToString(c.bass) };
}

function resolvePreference(accidentals: AccidentalPreference, key: SheetKey | undefined, original: NoteName) {
  if (accidentals === "sharps" || accidentals === "flats") return accidentals;
  const fromKey = keyPreference(key);
  if (fromKey !== "common") return fromKey;
  // No key context: keep the writer's own accidental style, else the common names.
  if (!key && original.accidental === "#") return "sharps";
  if (!key && original.accidental === "b") return "flats";
  return "common";
}

/**
 * A held-chord suffix as handwritten sheets write it: "G •–", "G .-", "D7 •—". Returns the chord and the
 * suffix ("•–"), or null when the symbol has no such suffix (or the part before it is not a chord).
 */
export function splitHoldSuffix(symbol: string): { chord: string; suffix: string } | null {
  const m = /^(\S+?)\s*([•·.]\s*[-–—]+)$/.exec(symbol.trim());
  if (!m || !parseChord(m[1])) return null;
  return { chord: m[1], suffix: m[2].replace(/\s+/g, "") };
}

/**
 * Transpose a chord symbol by `semitones`, spelling the result with `accidentals`
 * ("auto" follows `key` — the key the result is written in — then the original's style).
 * Unparseable symbols ("N.C.") are returned unchanged.
 */
export function transposeChord(
  symbol: string,
  semitones: number,
  accidentals: AccidentalPreference = "auto",
  key?: SheetKey,
): string {
  const hold = splitHoldSuffix(symbol);
  if (hold) return `${transposeChord(hold.chord, semitones, accidentals, key)} ${hold.suffix}`;
  const c = parseChord(symbol);
  if (!c) return symbol;
  const pref = resolvePreference(accidentals, key, c.root);
  const root = spellPitchClass(pitchClass(c.root) + semitones, pref);
  const bass = c.bass ? spellPitchClass(pitchClass(c.bass) + semitones, pref) : undefined;
  return formatChord({ root, quality: c.quality, bass });
}

/** Wrap a transpose amount into the stored range (-11..11). */
function wrapTranspose(n: number): number {
  return n % 12;
}

const MAX_SYMBOL = 16;

/**
 * Transpose a whole sheet: every chord, the key (when set) and the `transpose` counter.
 * Chords are spelled for the new key using `doc.layout.accidentals`. Returns a new document.
 */
/**
 * Transpose a melody pitch ("Bb4", "F#5") by semitones, spelled with `accidentals` relative to `key`
 * (the key the result is written in). Results outside the C2–B6 range move by octaves to stay inside.
 */
export function transposePitch(pitch: string, semitones: number, accidentals: AccidentalPreference = "auto", key?: SheetKey): string {
  const m = /^([A-G])(#|b)?([2-6])$/.exec(pitch);
  if (!m) return pitch;
  const original: NoteName = { letter: m[1] as Letter, accidental: (m[2] ?? "") as Accidental };
  const octave = Number(m[3]);
  // MIDI-style number from the natural letter plus accidental (Cb4 is B3, B#4 is C5).
  const midi = (octave + 1) * 12 + LETTER_PC[original.letter] + (original.accidental === "#" ? 1 : original.accidental === "b" ? -1 : 0);
  let next = midi + Math.trunc(semitones);
  while (next < 36) next += 12; // C2
  while (next > 95) next -= 12; // B6
  const spelled = spellPitchClass(mod12(next), resolvePreference(accidentals, key, original));
  return `${noteToString(spelled)}${Math.floor(next / 12) - 1}`;
}

export function transposeSheet(doc: SheetDocument, semitones: number): SheetDocument {
  const steps = Math.trunc(semitones);
  if (steps % 12 === 0 && steps !== 0) return { ...doc };
  const pref = doc.layout.accidentals;
  const key = doc.key ? transposeKey(doc.key, steps, pref) : undefined;
  return {
    ...doc,
    key,
    transpose: wrapTranspose(doc.transpose + steps),
    sections: doc.sections.map((s) => ({
      ...s,
      bars: s.bars.map((b) => ({
        ...b,
        chords: b.chords.map((ch) => {
          const next = transposeChord(ch.symbol, steps, pref, key);
          return { ...ch, symbol: next.length <= MAX_SYMBOL ? next : ch.symbol };
        }),
        ...(b.melody ? { melody: b.melody.map((n) => (n.pitch ? { ...n, pitch: transposePitch(n.pitch, steps, pref, key) } : n)) } : {}),
      })),
    })),
  };
}

/** Semitones from one key's tonic to another's (shortest way: -5..+6). */
export function semitonesBetween(from: SheetKey, to: SheetKey): number {
  const a = parseNote(from.tonic);
  const b = parseNote(to.tonic);
  if (!a || !b) return 0;
  const d = mod12(pitchClass(b) - pitchClass(a));
  return d > 6 ? d - 12 : d;
}

/** Re-spell every chord (no pitch change) with a new accidental preference. */
export function respellSheet(doc: SheetDocument, accidentals: AccidentalPreference): SheetDocument {
  const next: SheetDocument = { ...doc, layout: { ...doc.layout, accidentals } };
  return {
    ...next,
    sections: next.sections.map((s) => ({
      ...s,
      bars: s.bars.map((b) => ({
        ...b,
        chords: b.chords.map((ch) => {
          const sym = transposeChord(ch.symbol, 0, accidentals, doc.key);
          return { ...ch, symbol: sym.length <= MAX_SYMBOL ? sym : ch.symbol };
        }),
      })),
    })),
  };
}
