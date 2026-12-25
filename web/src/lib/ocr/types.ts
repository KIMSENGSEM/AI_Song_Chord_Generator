/**
 * Image/PDF import (OCR) result types. Pure module: safe to import from client components.
 *
 * Coordinates are pixels in the page's *working image* (the oriented, scaled image stored as the
 * non-original `chord_sheet_images` row for that page), origin top-left.
 */
import { z } from "zod";
import { SECTION_KINDS } from "@/lib/sheet/model";

export const bboxSchema = z.object({
  x0: z.number(),
  y0: z.number(),
  x1: z.number(),
  y1: z.number(),
});
export type BBox = z.infer<typeof bboxSchema>;

export const ocrWordSchema = z.object({
  text: z.string(),
  bbox: bboxSchema,
  /** 0–1. */
  confidence: z.number().min(0).max(1),
});
export type OcrWord = z.infer<typeof ocrWordSchema>;

export const LINE_KINDS = ["title", "artist", "section", "chords", "lyrics", "text"] as const;
export type LineKind = (typeof LINE_KINDS)[number];

export const sectionRefSchema = z.object({ kind: z.enum(SECTION_KINDS), label: z.string().min(1).max(60) });
export type SectionRef = z.infer<typeof sectionRefSchema>;

export const ocrLineSchema = z.object({
  text: z.string(),
  bbox: bboxSchema,
  kind: z.enum(LINE_KINDS),
  words: z.array(ocrWordSchema),
  /** Set when kind === "section". */
  section: sectionRefSchema.optional(),
  /** x positions of "|" bar separators found on a chord line. */
  barSeparators: z.array(z.number()).optional(),
});
export type OcrLine = z.infer<typeof ocrLineSchema>;

export const staffSchema = z.object({
  top: z.number(),
  bottom: z.number(),
  left: z.number(),
  right: z.number(),
  /** y of the five staff lines, top to bottom. */
  lineYs: z.array(z.number()),
  /** Average distance between staff lines. */
  spacing: z.number(),
  /** x of detected vertical bar lines, left to right. */
  barLines: z.array(z.number()),
});
export type Staff = z.infer<typeof staffSchema>;

export const recognizedChordSchema = z.object({
  id: z.string().min(1).max(40),
  /** Text as read (after trimming punctuation). */
  symbol: z.string().min(1).max(32),
  /** Canonical chord symbol used in the sheet, e.g. "Bbmaj7", "F/A", or "%" (repeat previous bar). */
  normalized: z.string().min(1).max(16),
  bbox: bboxSchema,
  confidence: z.number().min(0).max(1),
  /** 0-based bar index within the page after layout (staff bars or chord-line bars). */
  barIndex: z.number().int().nonnegative().optional(),
  staffIndex: z.number().int().nonnegative().optional(),
  /** Added or edited by the user in the review screen. */
  edited: z.boolean().optional(),
});
export type RecognizedChord = z.infer<typeof recognizedChordSchema>;

/**
 * Bar-level marks read around a stave, positioned like chords (by box) so the converter assigns
 * them to bars geometrically and the review screen can show, edit and delete them:
 * "cue" = instrument cue under the staff (OR+VIO, BASS), "simile" = "%" bar-repeat sign inside the
 * staff, "volta" = ending bracket above the staff (text "1", "2"), "repeatStart"/"repeatEnd" =
 * repeat bar lines (‖: / :‖).
 */
export const ANNOTATION_KINDS = ["cue", "simile", "volta", "repeatStart", "repeatEnd"] as const;
export type AnnotationKind = (typeof ANNOTATION_KINDS)[number];
export const annotationSchema = z.object({
  id: z.string().min(1).max(40),
  kind: z.enum(ANNOTATION_KINDS),
  text: z.string().max(40).optional(),
  bbox: bboxSchema,
  confidence: z.number().min(0).max(1),
  edited: z.boolean().optional(),
});
export type Annotation = z.infer<typeof annotationSchema>;

export const recognitionPageSchema = z.object({
  pageNumber: z.number().int().positive(),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  /** "ocr" = tesseract; "pdf-text" = words taken from the PDF's text layer. */
  source: z.enum(["ocr", "pdf-text"]),
  staves: z.array(staffSchema),
  chords: z.array(recognizedChordSchema),
  lines: z.array(ocrLineSchema),
  /** Cue / simile / volta / repeat marks (handwritten staff sheets). Absent on older results. */
  annotations: z.array(annotationSchema).optional(),
});
export type RecognitionPage = z.infer<typeof recognitionPageSchema>;

export const sheetMetaSchema = z.object({
  key: z.object({ tonic: z.string().regex(/^[A-G](#|b)?$/), mode: z.enum(["major", "minor"]) }).optional(),
  bpm: z.number().positive().max(400).optional(),
  timeSignature: z
    .object({ beats: z.number().int().min(1).max(16), beatUnit: z.union([z.literal(2), z.literal(4), z.literal(8)]) })
    .optional(),
});
export type SheetMeta = z.infer<typeof sheetMetaSchema>;

/**
 * Header guesses for sheets with a one-line header ("Arr.: … (♩ = 103) Title: … Singer: …").
 * Only text read with reasonable confidence is filled in; the user completes the rest on the
 * review screen. Contact numbers are never copied.
 */
export const headerGuessSchema = z.object({
  layout: z.enum(["centered", "line"]).optional(),
  arranger: z.string().max(200).optional(),
  singer: z.string().max(200).optional(),
  /** bpm came from a metronome mark ("♩ = 103"), so print it as one. */
  tempoMark: z.boolean().optional(),
});
export type HeaderGuess = z.infer<typeof headerGuessSchema>;

export interface RecognitionResult {
  title?: string;
  artist?: string;
  header?: HeaderGuess;
  meta: SheetMeta;
  pages: RecognitionPage[];
  warnings: string[];
}

/** What the worker stores in `chord_sheet_images.ocr_result` for each working page image. */
export const storedOcrResultSchema = z.object({
  version: z.literal(1),
  engine: z.string(),
  page: recognitionPageSchema,
  /** Document-level guesses (repeated on every page row so any page is self-contained). */
  title: z.string().optional(),
  artist: z.string().optional(),
  meta: sheetMetaSchema.default({}),
  header: headerGuessSchema.optional(),
  warnings: z.array(z.string()).default([]),
});
export type StoredOcrResult = z.infer<typeof storedOcrResultSchema>;

/** A chord below this confidence is highlighted for review. */
export const LOW_CONFIDENCE = 0.7;
