/**
 * Chord-token grammar, line classification and section/metadata markers for OCR'd chord sheets.
 * Pure module (no Node APIs): used by the recognizer, the converter and the review UI.
 */
import type { SectionRef, SheetMeta } from "./types";

export interface ParsedChord {
  /** Canonical symbol, e.g. "Bbmaj7", "C#m7b5", "F/A". */
  normalized: string;
  root: string;
  /** Normalized quality + extensions + alterations, e.g. "m7b5" ("" for a major triad). */
  suffix: string;
  bass?: string;
}

const ACCIDENTAL: Record<string, string> = { "#": "#", "♯": "#", b: "b", "♭": "b" };

/** Quality prefixes, longest first. Each maps to a canonical quality. */
const QUALITIES: [string, string][] = [
  ["maj", "maj"],
  ["Maj", "maj"],
  ["MAJ", "maj"],
  ["ma", "maj"],
  ["Ma", "maj"],
  ["M", "maj"],
  ["Δ", "maj"],
  ["∆", "maj"],
  ["min", "m"],
  ["mi", "m"],
  ["m", "m"],
  ["-", "m"],
  ["dim", "dim"],
  ["°", "dim"],
  ["º", "dim"],
  ["ø", "hdim"],
  ["Ø", "hdim"],
  ["aug", "aug"],
  ["+", "aug"],
];

const EXTENSIONS = ["13", "11", "69", "6/9", "9", "7", "6", "5", "4", "2"];

/** Alterations after the extension, longest first; value is the canonical spelling. */
const ALTERATIONS: [string, string][] = [
  ["sus2", "sus2"],
  ["sus4", "sus4"],
  ["sus", "sus4"],
  ["add13", "add13"],
  ["add11", "add11"],
  ["add9", "add9"],
  ["add4", "add4"],
  ["add2", "add2"],
  ["maj13", "maj13"],
  ["maj9", "maj9"],
  ["maj7", "maj7"],
  ["b13", "b13"],
  ["#11", "#11"],
  ["+11", "#11"],
  ["#9", "#9"],
  ["+9", "#9"],
  ["b9", "b9"],
  ["-9", "b9"],
  ["#5", "#5"],
  ["+5", "#5"],
  ["b5", "b5"],
  ["-5", "b5"],
  ["alt", "alt"],
  ["no3", "no3"],
  ["11", "11"],
  ["13", "13"],
  ["9", "9"],
];

function normAccidentals(s: string): string {
  return s.replace(/[♯]/g, "#").replace(/[♭]/g, "b");
}

/**
 * Parse one token as a chord symbol. Returns null for anything that is not a well-formed chord.
 * Accepts slash chords, m7b5, ø, sus, add9, dim/°, maj7/Δ, alterations in parentheses.
 */
export function parseChordToken(raw: string): ParsedChord | null {
  let s = raw.trim();
  if (!s || s.length > 20) return null;
  // Parenthesised alterations: "C7(b9)" → "C7b9"; "Am(maj7)" → "Ammaj7".
  s = s.replace(/\(([^()]*)\)/g, "$1");
  if (/[()]/.test(s)) return null;

  const rootMatch = /^([A-G])([#b♯♭]?)/.exec(s);
  if (!rootMatch) return null;
  const root = rootMatch[1] + (rootMatch[2] ? ACCIDENTAL[rootMatch[2]] : "");
  let rest = s.slice(rootMatch[0].length);

  // Slash bass.
  let bass: string | undefined;
  const slash = /\/([A-G])([#b♯♭]?)$/.exec(rest);
  if (slash) {
    bass = slash[1] + (slash[2] ? ACCIDENTAL[slash[2]] : "");
    rest = rest.slice(0, slash.index);
  }

  // Quality.
  let quality = "";
  for (const [prefix, canon] of QUALITIES) {
    if (rest.startsWith(prefix)) {
      // "M" / "ma" must not swallow "maj…" handled earlier; "m" before "aj" would be odd input.
      quality = canon;
      rest = rest.slice(prefix.length);
      break;
    }
  }
  // Minor-major: "mmaj7", "mM7", "mΔ7", "-Δ".
  let minorMajor = false;
  if (quality === "m") {
    for (const p of ["maj", "Maj", "M", "Δ", "∆"]) {
      if (rest.startsWith(p)) {
        minorMajor = true;
        rest = rest.slice(p.length);
        break;
      }
    }
  }

  // Extension.
  let ext = "";
  for (const e of EXTENSIONS) {
    if (rest.startsWith(e)) {
      ext = e === "6/9" ? "69" : e;
      rest = rest.slice(e.length);
      break;
    }
  }

  // Alterations (any number, in order).
  const alts: string[] = [];
  let guard = 0;
  while (rest.length > 0 && guard++ < 8) {
    const r = normAccidentals(rest);
    const hit = ALTERATIONS.find(([p]) => r.startsWith(p));
    if (!hit) return null;
    alts.push(hit[1]);
    rest = rest.slice(hit[0].length);
  }
  if (rest.length > 0) return null;

  // Assemble canonical suffix.
  let suffix: string;
  if (minorMajor) {
    suffix = `mmaj${ext || "7"}`;
  } else if (quality === "maj") {
    // "CM" / "Cmaj" alone = major triad; "CΔ" = Cmaj7; "CM7"/"Cmaj9" keep the extension.
    const isDelta = /^[A-G][#b♯♭]?[Δ∆]/.test(s);
    if (ext === "7" || ext === "9" || ext === "11" || ext === "13") suffix = `maj${ext}`;
    else if (isDelta) suffix = `maj7${ext && ext !== "7" ? ext : ""}`;
    else suffix = ext;
  } else if (quality === "hdim") {
    suffix = "m7b5";
    if (ext && ext !== "7") return null;
  } else if (quality === "dim") {
    suffix = `dim${ext === "7" ? "7" : ext}`;
  } else if (quality === "aug") {
    suffix = `aug${ext}`;
  } else {
    suffix = `${quality}${ext}`;
  }
  suffix += alts.join("");
  // Reject nonsense combos produced by OCR noise.
  if (/sus\d.*sus/.test(suffix)) return null;

  const normalized = `${root}${suffix}${bass ? `/${bass}` : ""}`;
  if (normalized.length > 16) return null;
  return { normalized, root, suffix, bass };
}

/** Chord tokens that are also common English words; only accepted inside an otherwise-chord line. */
const AMBIGUOUS = new Set(["A", "Am"]);

/** Tokens OCR produces for a drawn bar line. */
const SEPARATOR_RE = /^(\|{1,2}|[|I1l!]\:?|:?[|I1l!]|\|\||\[|\])$/;
/** Ignorable rhythm/repeat glyphs on chord lines ("/" beat slashes, "x2", "-"). */
const FILLER_RE = /^(\/+|[-–—.]+|[x×]\d+|\d+[x×]|\(?[x×]\d+\)?)$/i;
const REPEAT_RE = /^(%|\.\/\.|·\/·)$/;

export type TokenRole = "chord" | "separator" | "repeat" | "filler" | "word";

export interface ClassifiedToken {
  text: string;
  role: TokenRole;
  chord?: ParsedChord;
  /** Leading/trailing "|" glued to the token by OCR, e.g. "|G" or "C|". */
  leadingBar?: boolean;
  trailingBar?: boolean;
}

/** Strip punctuation OCR often glues to chord tokens. */
export function cleanToken(raw: string): { core: string; leadingBar: boolean; trailingBar: boolean } {
  let core = raw.trim();
  let leadingBar = false;
  let trailingBar = false;
  if (core.length > 1 && /^[|]/.test(core)) {
    leadingBar = true;
    core = core.replace(/^\|+:?/, "");
  }
  if (core.length > 1 && /:?[|]+$/.test(core)) {
    trailingBar = true;
    core = core.replace(/:?\|+$/, "");
  }
  core = core.replace(/^[\[{"'“‘,.;:]+/, "").replace(/[\]}"'”’,.;:]+$/, "");
  // Unbalanced wrapping parentheses: "(Am" / "G)".
  if (core.startsWith("(") && !core.includes(")")) core = core.slice(1);
  if (core.endsWith(")") && !core.includes("(")) core = core.slice(0, -1);
  if (/^\(.*\)$/.test(core) && parseChordToken(core.slice(1, -1))) core = core.slice(1, -1);
  return { core, leadingBar, trailingBar };
}

export function classifyToken(raw: string): ClassifiedToken {
  const t = raw.trim();
  if (SEPARATOR_RE.test(t)) return { text: t, role: "separator" };
  if (REPEAT_RE.test(t)) return { text: t, role: "repeat" };
  if (FILLER_RE.test(t)) return { text: t, role: "filler" };
  const { core, leadingBar, trailingBar } = cleanToken(t);
  const chord = core ? parseChordToken(core) : null;
  if (chord) return { text: core, role: "chord", chord, leadingBar, trailingBar };
  return { text: t, role: "word" };
}

/**
 * Undo common Tesseract confusions on chord glyphs: "m" read as "n"/"rn" ("An" → "Am"),
 * "♭" read as "p" ("Ap" → "Ab"), "maj" read as "mai". Only used on lines that are already
 * chord-like (see classifyLine), never on free text.
 */
export function repairChordToken(raw: string): string | null {
  const { core } = cleanToken(raw.trim());
  if (!core || core.length > 8 || !/^[A-G]/.test(core)) return null;
  const fixed = core
    .replace(/rn/g, "m")
    .replace(/^([A-G])p(?=$|[^a-z]|m|maj|mai|s|d|a)/, "$1b")
    .replace(/mai(?=\d|$)/, "maj")
    .replace(/^([A-G][#b]?)n(?=$|\d)/, "$1m");
  if (fixed === core) return null;
  return parseChordToken(fixed) ? fixed : null;
}

function evaluate(tokens: ClassifiedToken[]): boolean {
  const meaningful = tokens.filter((t) => t.role === "chord" || t.role === "word");
  const chords = meaningful.filter((t) => t.role === "chord");
  const unambiguous = chords.filter((t) => !AMBIGUOUS.has(t.text));
  const structural = tokens.some((t) => t.role === "separator" || t.role === "repeat");
  if (meaningful.length === 0) return structural; // e.g. "| % | % |"
  // All tokens parse as chords: several ambiguous-only tokens ("A A") or a lone "A" still count.
  if (chords.length === meaningful.length) return true;
  return chords.length / meaningful.length >= 0.6 && unambiguous.length >= 1;
}

export interface LineClassification {
  isChordLine: boolean;
  tokens: ClassifiedToken[];
}

/**
 * Decide whether a line of tokens is a chord line.
 * - Separators, repeats and fillers do not count either way.
 * - Ambiguous chord-words ("A", "Am") count as chords only when the line is otherwise chord-like.
 * - A line is a chord line when ≥ 60% of its meaningful tokens are chords and at least one is
 *   unambiguous — or every meaningful token is a chord (e.g. a lone "A").
 * Inside a lyric line every token is demoted to "word" (so "Am I" or "A day" are lyrics).
 */
export function classifyLine(rawTokens: string[]): LineClassification {
  let tokens = rawTokens.filter((t) => t.trim().length > 0).map(classifyToken);
  let isChordLine = evaluate(tokens);

  // OCR-confusion repair, accepted only when the line has independent chord evidence:
  // a real (unrepaired, unambiguous) chord or bar separators.
  if (tokens.some((t) => t.role === "word")) {
    const evidence = tokens.some(
      (t) => t.role === "separator" || t.role === "repeat" || (t.role === "chord" && !AMBIGUOUS.has(t.text)),
    );
    const repaired = tokens.map((t) => {
      if (t.role !== "word") return t;
      const fixed = repairChordToken(t.text);
      return fixed ? classifyToken(fixed) : t;
    });
    if (evidence && repaired.some((t, i) => t !== tokens[i]) && evaluate(repaired)) {
      tokens = repaired;
      isChordLine = true;
    }
  }

  if (!isChordLine) {
    return { isChordLine, tokens: tokens.map((t) => (t.role === "chord" ? { text: t.text, role: "word" } : t)) };
  }
  return { isChordLine, tokens };
}

const SECTION_WORDS: [RegExp, SectionRef["kind"], string][] = [
  [/^pre[- ]?chorus$/i, "PRE_CHORUS", "Pre-Chorus"],
  [/^(chorus|refrain|ch)$/i, "CHORUS", "Chorus"],
  [/^(verse|v|vs)$/i, "VERSE", "Verse"],
  [/^intro$/i, "INTRO", "Intro"],
  [/^(bridge|br)$/i, "BRIDGE", "Bridge"],
  [/^(solo|instrumental|inst|interlude)$/i, "SOLO", "Solo"],
  [/^(outro|coda|ending|tag)$/i, "OUTRO", "Outro"],
  [/^pc$/i, "PRE_CHORUS", "Pre-Chorus"],
];

const FUZZY_NAMES: [string, SectionRef["kind"], string][] = [
  ["intro", "INTRO", "Intro"],
  ["verse", "VERSE", "Verse"],
  ["chorus", "CHORUS", "Chorus"],
  ["pre-chorus", "PRE_CHORUS", "Pre-Chorus"],
  ["bridge", "BRIDGE", "Bridge"],
  ["outro", "OUTRO", "Outro"],
  ["interlude", "SOLO", "Solo"],
  ["refrain", "CHORUS", "Chorus"],
];

/** Levenshtein distance (small strings only). */
export function editDistance(a: string, b: string): number {
  const dp = Array.from({ length: a.length + 1 }, (_, i) => [i, ...new Array<number>(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) dp[0][j] = j;
  for (let i = 1; i <= a.length; i++)
    for (let j = 1; j <= b.length; j++)
      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return dp[a.length][b.length];
}

/**
 * Detect a section marker at the start of a line: "Intro", "Verse 2:", "[Chorus]", "(Bridge)",
 * "V1", "PC", "Pre-Chorus". Abbreviations V/Ch/Br/PC need brackets, a number or a colon, so
 * chord-only text is never mistaken for a marker. Returns how many tokens it consumed.
 */
export function parseSectionMarker(tokens: string[]): { section: SectionRef; consumed: number } | null {
  if (tokens.length === 0) return null;
  // Join up to 3 tokens: "Pre", "-", "Chorus", "2:" etc.
  for (let n = Math.min(3, tokens.length); n >= 1; n--) {
    const joined = tokens.slice(0, n).join(" ");
    const bracketed = /^[\[(].*[\])]:?$/.test(joined);
    const m = /^[\[(]?\s*([A-Za-z][A-Za-z -]*?)\s*(\d{1,2})?\s*[\])]?\s*:?$/.exec(joined);
    if (!m) continue;
    const word = m[1].trim().replace(/\s*-\s*/g, "-").replace(/\s+/g, " ");
    const num = m[2];
    const hasColon = joined.endsWith(":");
    for (const [re, kind, label] of SECTION_WORDS) {
      if (!re.test(word)) continue;
      const isAbbrev = word.length <= 2;
      if (isAbbrev && !bracketed && !num && !hasColon) continue;
      return { section: { kind, label: num ? `${label} ${Number(num)}` : label }, consumed: n };
    }
    // OCR slips ("[erse]", "Chorns"): tolerate one edit, but only for a marker that stands alone
    // on its line or is bracketed, so ordinary lyric words are never turned into markers.
    if ((bracketed || n === tokens.length) && word.length >= 4) {
      const fuzzy = FUZZY_NAMES.find(([name]) => Math.abs(name.length - word.length) <= 1 && editDistance(name, word.toLowerCase()) <= 1);
      if (fuzzy) {
        const [, kind, label] = fuzzy;
        return { section: { kind, label: num ? `${label} ${Number(num)}` : label }, consumed: n };
      }
    }
  }
  // "V1" / "Ch2" glued together.
  const glued = /^[\[(]?(V|Vs|Ch|PC|Br)(\d{1,2})[\])]?:?$/i.exec(tokens[0]);
  if (glued) {
    const entry = SECTION_WORDS.find(([re]) => re.test(glued[1]));
    if (entry) return { section: { kind: entry[1], label: `${entry[2]} ${Number(glued[2])}` }, consumed: 1 };
  }
  return null;
}

/** Pull key / tempo / time signature out of header text such as "Key: G  Tempo 92  4/4". */
export function parseSheetMeta(text: string): SheetMeta {
  const meta: SheetMeta = {};
  const key = /\bkey(?:\s+of)?\s*[:=\-–]?\s*([A-G])([#b♯♭]?)\s*(m(?:in(?:or)?)?|major|maj)?\b/i.exec(text);
  if (key) {
    const tonic = key[1].toUpperCase() + (key[2] ? (key[2] === "♯" ? "#" : key[2] === "♭" ? "b" : key[2]) : "");
    const minor = key[3] ? /^m(in(or)?)?$/i.test(key[3]) && !/^maj/i.test(key[3]) : false;
    meta.key = { tonic, mode: minor ? "minor" : "major" };
  }
  const bpm = /\b(?:tempo|bpm)\s*[:=]?\s*(\d{2,3})\b|\b(\d{2,3})\s*bpm\b|[♩=]\s*(\d{2,3})\b/i.exec(text);
  if (bpm) {
    const v = Number(bpm[1] ?? bpm[2] ?? bpm[3]);
    if (v >= 30 && v <= 300) meta.bpm = v;
  }
  const ts = /(?:^|\s|time\s*[:=]?\s*)(2|3|4|5|6|7|9|12)\s*\/\s*(2|4|8)(?:\s|$)/i.exec(text);
  if (ts) meta.timeSignature = { beats: Number(ts[1]), beatUnit: Number(ts[2]) as 2 | 4 | 8 };
  return meta;
}

// ───────────────────────────── Handwritten chord sheets ─────────────────────────────

/** Characters the chord band is OCR'd with (per token): roots, qualities, extensions, "%" and "/". */
export const CHORD_CHAR_WHITELIST = "ABCDEFGmaj79sud46b#/%+";

/** Tokens a handwritten "%" (repeat previous bar / chord) is commonly read as. */
const HANDWRITTEN_REPEAT_RE = /^(%|[o0O°.]?\/[o0O°.]?|[o0O°]\/[o0O°]?|°%|%[o0°]|\/\.|\.\/)$/;

/**
 * Repair one token read from a handwritten chord band (already restricted to chord characters).
 * Returns the canonical chord ("%" for a repeat sign) or null when the token is not a chord.
 *
 * Handwriting confusions undone here (only ever applied to tokens from the chord band above a
 * staff, never to free text): "6"→"G" and "8"→"B" as the root, "0"→"D" as the root, "Bt"/"BZ"/"B1"
 * →"B7" (a 7 read as t/T/Z/z/1/l/I/?), "Ern"/"En"/"Eni"/"Ein"→"Em", "c"→"C", "G0"/"Go" (a whole
 * note next to the letter) → "G", trailing hold marks "G •–" → "G".
 */
export function repairHandwrittenChord(raw: string): string | null {
  let s = raw.trim().replace(/\s+/g, "");
  if (!s) return null;
  if (HANDWRITTEN_REPEAT_RE.test(s)) return "%";
  s = s.replace(/^[|([{'"`,.:;]+/, "").replace(/[|)\]}'"`,.:;•·\-–—_~]+$/, "");
  if (!s) return null;
  // Root.
  s = s.replace(/^6/, "G").replace(/^8/, "B").replace(/^0(?=$|[7m91tTzZ])/, "D").replace(/^([a-g])/, (c) => c.toUpperCase());
  if (!/^[A-G]/.test(s)) return null;
  const root = /^[A-G][#b]?/.exec(s)![0];
  let rest = s.slice(root.length);
  // Minor written as "rn", "n", "ni", "in", "nn", "M" (handwritten m is often taller).
  rest = rest.replace(/^(rn|ni|in|nn|n|rm)/, "m");
  // A seven read as t / T / Z / z / 1 / l / I / ? / >.
  rest = rest.replace(/^(m?)[tTzZ1lI?>](?=$|[^0-9])/, "$17");
  // Whole-note head or hold dot next to the letter.
  rest = rest.replace(/[o0O°]+$/, "");
  const candidate = root + rest;
  const parsed = parseChordToken(candidate);
  if (parsed) return parsed.normalized;
  // Last resort: keep only the root (+ "m"/"7") when the tail is clearly noise.
  const simple = /^(m7|m|7)?/.exec(rest)![0];
  if (rest.length > simple.length && rest.length - simple.length <= 1) {
    const p = parseChordToken(root + simple);
    if (p) return p.normalized;
  }
  return null;
}

/** Instrument / cue words written under the staff on band sheets. */
const CUE_WORDS = [
  "OR", "ORG", "VIO", "VIOLIN", "BASS", "GT", "GTR", "GUITAR", "SAX", "TP", "TPT", "TRP", "PIANO", "PNO", "KB", "KEY", "KEYS",
  "DR", "DRUM", "DRUMS", "FL", "FLUTE", "STR", "STRINGS", "BRASS", "ACC", "TUTTI", "SOLO", "ALL", "SYN", "SYNTH", "PAD", "VOC",
];

/**
 * Parse a cue such as "OR+VIO", "BASS", "VIO" (as OCR'd, maybe without the "+", with 0 for O or 5
 * for S). Returns the cue in canonical form or null when the text is not a known cue.
 */
export function parseCue(raw: string): string | null {
  const s = raw
    .toUpperCase()
    .replace(/0/g, "O")
    .replace(/5/g, "S")
    .replace(/1/g, "I")
    .replace(/[^A-Z+]/g, "");
  if (s.length < 2 || s.length > 24) return null;
  const parts: string[] = [];
  for (const chunk of s.split("+").filter(Boolean)) {
    // Greedy segmentation into known words (longest first), tolerating one slip in words of ≥ 4 letters.
    let rest = chunk;
    while (rest.length > 0) {
      const exact = [...CUE_WORDS].sort((a, b) => b.length - a.length).find((w) => rest.startsWith(w));
      if (exact) {
        parts.push(exact);
        rest = rest.slice(exact.length);
        continue;
      }
      // One slip: a dropped letter ("VO", "VI" → VIO) or a misread one ("BA5S" → BASS); 3-letter
      // words only when the chunk is the whole remaining text, so short noise is not matched.
      const fuzzy = CUE_WORDS.filter((w) => w.length >= 4 || (w.length === 3 && rest.length >= 2 && rest.length <= 3)).find(
        (w) => rest.length >= w.length - 1 && editDistance(rest.slice(0, w.length), w) <= 1,
      );
      if (fuzzy && rest.length <= fuzzy.length + 1) {
        parts.push(fuzzy);
        rest = rest.slice(Math.min(rest.length, fuzzy.length));
        continue;
      }
      return null;
    }
  }
  return parts.length ? parts.join("+") : null;
}

/**
 * Metronome mark in header text: "(♩ = 103)", "J=103", "♩ =103", "= 103". Returns the bpm (30–300)
 * or null. Digits come from a digits-only re-read, so no letter→digit guessing happens here.
 */
export function parseTempoMark(text: string): number | null {
  const m = /(?:[♩Jj𝅘𝅥d]\s*)?=\s*\(?\s*(\d{2,3})\b/.exec(text);
  if (!m) return null;
  const v = Number(m[1]);
  return v >= 30 && v <= 300 ? v : null;
}

/** "Tel: 012 345 678"-like contact numbers are never copied into titles or names. */
export function stripPhoneNumbers(text: string): string {
  return text
    .replace(/\b(?:tel|phone|ph|mobile|mob)\s*[:.]?\s*[+()\d][\d\s().-]{5,}\d/gi, " ")
    .replace(/[+(]?\d[\d\s().-]{6,}\d/g, " ")
    .replace(/\s{2,}/g, " ")
    .trim();
}
