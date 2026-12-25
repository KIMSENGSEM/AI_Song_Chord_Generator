/**
 * Pure editing operations on a SheetDocument plus an undo/redo history. Used by the editor UI;
 * every operation returns a new document and never mutates its input.
 */
import { normalizeChord, splitHoldSuffix } from "./chords";
import { SECTION_KINDS, type Bar, type ChordPlacement, type Section, type SheetDocument } from "./model";

export type SectionKind = (typeof SECTION_KINDS)[number];

export const SECTION_LABELS: Record<SectionKind, string> = {
  INTRO: "Intro",
  VERSE: "Verse",
  PRE_CHORUS: "Pre-Chorus",
  CHORUS: "Chorus",
  BRIDGE: "Bridge",
  SOLO: "Solo",
  OUTRO: "Outro",
  OTHER: "Section",
};

const MAX_SECTIONS = 64;
const MAX_BARS = 512;

let counter = 0;
/** Short unique id for new sections/bars (unique within a document is all the schema needs). */
export function newId(prefix: string): string {
  counter = (counter + 1) % 1_000_000;
  const rand = Math.random().toString(36).slice(2, 8);
  return `${prefix}${Date.now().toString(36)}${counter.toString(36)}${rand}`;
}

function mapSection(doc: SheetDocument, index: number, fn: (s: Section) => Section): SheetDocument {
  if (index < 0 || index >= doc.sections.length) return doc;
  return { ...doc, sections: doc.sections.map((s, i) => (i === index ? fn(s) : s)) };
}

export function emptyBar(): Bar {
  return { id: newId("b"), chords: [] };
}

/** Next label for a kind: "Verse", then "Verse 2", "Verse 3"… */
export function nextSectionLabel(doc: SheetDocument, kind: SectionKind): string {
  const base = SECTION_LABELS[kind];
  const n = doc.sections.filter((s) => s.kind === kind).length;
  return n === 0 ? base : `${base} ${n + 1}`;
}

export function addSection(doc: SheetDocument, kind: SectionKind, bars = 4, at = doc.sections.length): SheetDocument {
  if (doc.sections.length >= MAX_SECTIONS) return doc;
  const section: Section = {
    id: newId("s"),
    kind,
    label: nextSectionLabel(doc, kind),
    repeat: 1,
    bars: Array.from({ length: Math.max(0, Math.min(bars, MAX_BARS)) }, emptyBar),
  };
  const sections = [...doc.sections];
  sections.splice(Math.max(0, Math.min(at, sections.length)), 0, section);
  return { ...doc, sections };
}

export function removeSection(doc: SheetDocument, index: number): SheetDocument {
  if (index < 0 || index >= doc.sections.length) return doc;
  return { ...doc, sections: doc.sections.filter((_, i) => i !== index) };
}

export function moveSection(doc: SheetDocument, index: number, delta: number): SheetDocument {
  const to = index + delta;
  if (index < 0 || index >= doc.sections.length || to < 0 || to >= doc.sections.length) return doc;
  const sections = [...doc.sections];
  const [s] = sections.splice(index, 1);
  sections.splice(to, 0, s);
  return { ...doc, sections };
}

export function duplicateSection(doc: SheetDocument, index: number): SheetDocument {
  const src = doc.sections[index];
  if (!src || doc.sections.length >= MAX_SECTIONS) return doc;
  const copy: Section = { ...src, id: newId("s"), bars: src.bars.map((b) => ({ ...b, id: newId("b"), chords: b.chords.map((c) => ({ ...c })) })) };
  const sections = [...doc.sections];
  sections.splice(index + 1, 0, copy);
  return { ...doc, sections };
}

export function updateSection(doc: SheetDocument, index: number, patch: Partial<Pick<Section, "kind" | "label" | "repeat">>): SheetDocument {
  return mapSection(doc, index, (s) => ({
    ...s,
    ...patch,
    ...(patch.label !== undefined ? { label: patch.label.slice(0, 60) } : {}),
    ...(patch.repeat !== undefined ? { repeat: Math.max(1, Math.min(8, Math.round(patch.repeat))) } : {}),
  }));
}

/** Insert an empty bar after `afterBar` (or at the end). */
export function addBar(doc: SheetDocument, sectionIndex: number, afterBar?: number): SheetDocument {
  return mapSection(doc, sectionIndex, (s) => {
    if (s.bars.length >= MAX_BARS) return s;
    const bars = [...s.bars];
    bars.splice(afterBar === undefined ? bars.length : afterBar + 1, 0, emptyBar());
    return { ...s, bars };
  });
}

export function removeBar(doc: SheetDocument, sectionIndex: number, barIndex: number): SheetDocument {
  return mapSection(doc, sectionIndex, (s) => ({ ...s, bars: s.bars.filter((_, i) => i !== barIndex) }));
}

/** Bar fields the editor may change; an empty value ("", [], false, null) removes the field. */
export type BarPatch = Partial<{
  chords: Bar["chords"];
  lyrics: string;
  melody: Bar["melody"] | null;
  marks: Bar["marks"] | null;
  volta: Bar["volta"] | null;
  rehearsal: string | null;
  repeatStart: boolean | null;
  repeatEnd: number | null;
  text: string | null;
  cue: string | null;
  simile: boolean | null;
  simile2: boolean | null;
  doubleBarEnd: boolean | null;
}>;

const CLEARABLE = ["melody", "marks", "volta", "rehearsal", "repeatStart", "repeatEnd", "text", "cue", "simile", "simile2", "doubleBarEnd"] as const;

export function updateBar(doc: SheetDocument, sectionIndex: number, barIndex: number, patch: BarPatch): SheetDocument {
  return mapSection(doc, sectionIndex, (s) => ({
    ...s,
    bars: s.bars.map((b, i) => {
      if (i !== barIndex) return b;
      const next = { ...b, ...patch } as Bar & Record<string, unknown>;
      if (patch.lyrics !== undefined && !patch.lyrics.trim()) delete next.lyrics;
      for (const k of CLEARABLE) {
        if (!(k in patch)) continue;
        const raw = next[k];
        const v = typeof raw === "string" ? raw.trim() : raw;
        if (v === null || v === undefined || v === false || v === "" || (Array.isArray(v) && v.length === 0)) delete next[k];
        else (next as Record<string, unknown>)[k] = v;
      }
      if (patch.chords) next.chords = [...patch.chords].sort((x, y) => x.beat - y.beat).slice(0, 16);
      return next;
    }),
  }));
}

export interface ChordInputIssue {
  index: number;
  message: string;
}

/**
 * Validate chord inputs for a bar: symbols must parse (or be "N.C."), beats must be inside the bar
 * and unique. Returns normalized placements when valid.
 */
/** Normalize a chord, keeping a held-chord suffix ("G •–", typed "G.-" or "G •-") in its canonical form. */
function normalizeHeld(raw: string): string | null {
  const hold = splitHoldSuffix(raw);
  if (!hold) return normalizeChord(raw);
  const chord = normalizeChord(hold.chord);
  return chord ? `${chord} \u2022\u2013` : null;
}

export function validateBarChords(
  inputs: { symbol: string; beat: number }[],
  beatsPerBar: number,
): { ok: true; chords: ChordPlacement[] } | { ok: false; issues: ChordInputIssue[] } {
  const issues: ChordInputIssue[] = [];
  const seen = new Set<number>();
  const chords: ChordPlacement[] = [];
  inputs.forEach((c, index) => {
    const raw = c.symbol.trim();
    if (!raw) return issues.push({ index, message: "Enter a chord, e.g. Am7 or C/E." });
    const symbol = /^n\.?c\.?$/i.test(raw) ? "N.C." : raw === "%" ? "%" : normalizeHeld(raw);
    if (!symbol) return issues.push({ index, message: `“${raw}” is not a chord we recognise.` });
    if (symbol.length > 16) return issues.push({ index, message: "Chord name is too long." });
    if (!Number.isFinite(c.beat) || c.beat < 1 || c.beat >= beatsPerBar + 1) {
      return issues.push({ index, message: `Beat must be between 1 and ${beatsPerBar}.` });
    }
    const beat = Math.round(c.beat * 2) / 2;
    if (seen.has(beat)) return issues.push({ index, message: "Two chords on the same beat." });
    seen.add(beat);
    chords.push({ symbol, beat });
  });
  return issues.length ? { ok: false, issues } : { ok: true, chords: chords.sort((a, b) => a.beat - b.beat) };
}

// ───────────────────────────── History ─────────────────────────────

export interface History {
  past: SheetDocument[];
  present: SheetDocument;
  future: SheetDocument[];
  /** Consecutive edits with the same key (e.g. typing in the title) merge into one undo step. */
  lastKey?: string;
}

const LIMIT = 100;

export function initHistory(doc: SheetDocument): History {
  return { past: [], present: doc, future: [] };
}

export function pushHistory(h: History, next: SheetDocument, key?: string): History {
  if (next === h.present) return h;
  if (key && key === h.lastKey) return { ...h, present: next, future: [] };
  return { past: [...h.past, h.present].slice(-LIMIT), present: next, future: [], lastKey: key };
}

export function undo(h: History): History {
  if (h.past.length === 0) return h;
  return { past: h.past.slice(0, -1), present: h.past[h.past.length - 1], future: [h.present, ...h.future], lastKey: undefined };
}

export function redo(h: History): History {
  if (h.future.length === 0) return h;
  return { past: [...h.past, h.present], present: h.future[0], future: h.future.slice(1), lastKey: undefined };
}
