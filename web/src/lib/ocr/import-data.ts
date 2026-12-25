/**
 * Server-side data access for image/PDF imports (Import team). Every function is scoped by userId.
 * Route handlers use this; it must not import tesseract/pdfjs/canvas (those run in the worker).
 */
import "server-only";
import { z } from "zod";
import type { Prisma } from "@/generated/prisma/client";
import { db } from "@/lib/db";
import { newId } from "@/lib/ids";
import { logger } from "@/lib/logger";
import { createJobRow, dispatchJob } from "@/lib/queue";
import { emptySheet, type SheetDocument } from "@/lib/sheet/model";
import { getStorage, storageKeys } from "@/lib/storage";
import { parseChordToken } from "./chords";
import { validateImportFiles, type ImportFileKind } from "./sniff";
import { annotateBars, recognitionToSheet } from "./to-sheet";
import { annotationSchema, bboxSchema, storedOcrResultSchema, type RecognitionPage, type StoredOcrResult } from "./types";

export class ImportRejectedError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status = 400,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = "ImportRejectedError";
  }
}

export interface IncomingFile {
  name: string;
  bytes: Buffer;
}

const stem = (name: string) => name.replace(/\.[^.]+$/, "").replace(/[_]+/g, " ").trim().slice(0, 200);

/**
 * Store the original uploads, create the IMAGE_IMPORT chord sheet + original image rows + the
 * IMAGE_OCR job in one transaction, then dispatch the job.
 */
export async function createImport(userId: string, files: IncomingFile[], title?: string): Promise<{ chordSheetId: string; jobId: string }> {
  const v = validateImportFiles(files.map((f) => ({ name: f.name, size: f.bytes.length, head: f.bytes.subarray(0, 1024) })));
  if (!v.ok) throw new ImportRejectedError(v.code.toLowerCase(), v.message, v.code === "TOO_LARGE" ? 413 : v.code === "UNSUPPORTED_TYPE" ? 415 : 400);

  const storage = getStorage();
  const sheetId = newId();
  const sheetTitle = (title?.trim() || stem(files[0].name) || "Imported sheet").slice(0, 200);
  const stored: { id: string; key: string; type: ImportFileKind; pageNumber: number }[] = [];
  try {
    for (let i = 0; i < v.files.length; i++) {
      const type = v.files[i].type;
      const id = newId();
      const key = storageKeys.sheetImage(userId, sheetId, id, type.ext);
      await storage.put(key, files[i].bytes, { contentType: type.mime, downloadName: files[i].name.slice(0, 200) });
      stored.push({ id, key, type, pageNumber: i + 1 });
    }
    const { jobId } = await db().$transaction(async (tx) => {
      await tx.chordSheet.create({
        data: {
          id: sheetId,
          userId,
          title: sheetTitle,
          mode: "IMAGE_IMPORT",
          source: "IMAGE_IMPORT",
          timeSignature: "4/4",
          content: emptySheet(sheetTitle) as unknown as Prisma.InputJsonValue,
        },
      });
      await tx.chordSheetImage.createMany({
        data: stored.map((s) => ({ id: s.id, chordSheetId: sheetId, pageNumber: s.pageNumber, storageKey: s.key, mimeType: s.type.mime, isOriginal: true })),
      });
      return createJobRow(tx, userId, "IMAGE_OCR", { chordSheetId: sheetId }, { chordSheetId: sheetId });
    });
    await dispatchJob(jobId);
    logger.info("import.created", { sheetId, jobId, files: stored.length, kind: v.kind });
    return { chordSheetId: sheetId, jobId };
  } catch (err) {
    await Promise.all(stored.map((s) => storage.delete(s.key).catch(() => undefined)));
    throw err;
  }
}

async function findImportSheet(userId: string, sheetId: string) {
  return db().chordSheet.findFirst({
    where: { id: sheetId, userId, deletedAt: null, source: "IMAGE_IMPORT" },
    include: { images: { orderBy: [{ pageNumber: "asc" }, { createdAt: "asc" }] } },
  });
}

export interface ImportView {
  sheet: { id: string; title: string; artist: string | null; version: number; content: SheetDocument | null; updatedAt: string };
  job: { id: string; status: string; progress: number; errorMessage: string | null } | null;
  originals: { id: string; pageNumber: number; mimeType: string; url: string }[];
  pages: { imageId: string; pageNumber: number; width: number; height: number; url: string; ocr: StoredOcrResult | null }[];
}

/** Everything the review UI needs, with short-lived signed URLs (15 min). */
export async function getImportView(userId: string, sheetId: string): Promise<ImportView | null> {
  const sheet = await findImportSheet(userId, sheetId);
  if (!sheet) return null;
  const storage = getStorage();
  const job = await db().processingJob.findFirst({
    where: { userId, chordSheetId: sheetId, type: "IMAGE_OCR" },
    orderBy: { createdAt: "desc" },
    select: { id: true, status: true, progress: true, errorMessage: true },
  });
  const sign = (key: string) => storage.signedGetUrl(key, { expiresIn: 900 });
  const originals = await Promise.all(
    sheet.images.filter((i) => i.isOriginal).map(async (i) => ({ id: i.id, pageNumber: i.pageNumber, mimeType: i.mimeType, url: await sign(i.storageKey) })),
  );
  const pages = await Promise.all(
    sheet.images
      .filter((i) => !i.isOriginal)
      .map(async (i) => {
        const parsed = storedOcrResultSchema.safeParse(i.ocrResult);
        if (!parsed.success && i.ocrResult) logger.warn("import.bad_ocr_result", { imageId: i.id });
        return { imageId: i.id, pageNumber: i.pageNumber, width: i.width ?? 0, height: i.height ?? 0, url: await sign(i.storageKey), ocr: parsed.success ? parsed.data : null };
      }),
  );
  return {
    sheet: {
      id: sheet.id,
      title: sheet.title,
      artist: sheet.artist,
      version: sheet.version,
      content: sheet.content as unknown as SheetDocument | null,
      updatedAt: sheet.updatedAt.toISOString(),
    },
    job,
    originals,
    pages,
  };
}

export const correctionSchema = z.object({
  title: z.string().trim().min(1).max(200),
  artist: z.string().trim().max(200).optional(),
  /** Optimistic concurrency: the sheet version the client loaded. */
  version: z.number().int().positive().optional(),
  /** Header fields confirmed on the review screen (one-line band-sheet header). */
  header: z
    .object({
      layout: z.enum(["centered", "line"]).optional(),
      arranger: z.string().trim().max(200).optional(),
      arrangerLabel: z.string().trim().max(40).optional(),
      singer: z.string().trim().max(200).optional(),
      singerLabel: z.string().trim().max(40).optional(),
      titleLabel: z.string().trim().max(40).optional(),
      tempoMark: z.boolean().optional(),
      /** null = no tempo. */
      bpm: z.number().int().min(20).max(400).nullable().optional(),
    })
    .optional(),
  pages: z
    .array(
      z.object({
        pageNumber: z.number().int().positive(),
        chords: z
          .array(
            z.object({
              id: z.string().min(1).max(40),
              symbol: z.string().trim().min(1).max(32),
              bbox: bboxSchema,
              confidence: z.number().min(0).max(1).optional(),
              edited: z.boolean().optional(),
            }),
          )
          .max(1000),
        /** Cue / simile / volta / repeat marks; absent = keep what was recognized. */
        annotations: z.array(annotationSchema).max(500).optional(),
      }),
    )
    .min(1)
    .max(30),
});
export type ImportCorrection = z.infer<typeof correctionSchema>;

/**
 * Apply the user's corrections (chord symbols, added/removed/moved boxes, title, artist), store
 * them back into each page's ocr_result, and rebuild chord_sheets.content from them.
 */
export async function applyCorrections(userId: string, sheetId: string, input: ImportCorrection): Promise<{ version: number; chords: number }> {
  const sheet = await findImportSheet(userId, sheetId);
  if (!sheet) throw new ImportRejectedError("not_found", "Import not found.", 404);
  if (input.version !== undefined && input.version !== sheet.version) {
    throw new ImportRejectedError("version_conflict", "This sheet was changed elsewhere. Reload to see the latest version.", 409);
  }
  const working = sheet.images.filter((i) => !i.isOriginal);
  if (working.length === 0) throw new ImportRejectedError("not_ready", "Recognition has not finished yet.", 409);

  const invalid: { pageNumber: number; id: string; symbol: string }[] = [];
  const pages: { imageId: string; stored: StoredOcrResult; page: RecognitionPage }[] = [];
  for (const img of working) {
    const parsed = storedOcrResultSchema.safeParse(img.ocrResult);
    if (!parsed.success) throw new ImportRejectedError("not_ready", "Recognition data is missing for a page; run the import again.", 409);
    const correction = input.pages.find((p) => p.pageNumber === img.pageNumber);
    let page = parsed.data.page;
    if (correction) {
      const chords = correction.chords.flatMap((c) => {
        const normalized = c.symbol === "%" ? "%" : parseChordToken(c.symbol)?.normalized;
        if (!normalized) {
          invalid.push({ pageNumber: img.pageNumber, id: c.id, symbol: c.symbol });
          return [];
        }
        const bbox = {
          x0: Math.max(0, Math.min(c.bbox.x0, c.bbox.x1)),
          y0: Math.max(0, Math.min(c.bbox.y0, c.bbox.y1)),
          x1: Math.min(page.width, Math.max(c.bbox.x0, c.bbox.x1)),
          y1: Math.min(page.height, Math.max(c.bbox.y0, c.bbox.y1)),
        };
        return [{ id: c.id, symbol: c.symbol, normalized, bbox, confidence: c.confidence ?? 1, ...(c.edited ? { edited: true } : {}) }];
      });
      const annotations = correction.annotations
        ?.filter((a) => a.kind !== "cue" || a.text?.trim())
        .map((a) => ({ ...a, ...(a.text !== undefined ? { text: a.text.trim().slice(0, 40) } : {}) }));
      page = annotateBars({ ...page, chords, ...(annotations ? { annotations } : {}) });
    }
    pages.push({ imageId: img.id, stored: parsed.data, page });
  }
  if (invalid.length) {
    throw new ImportRejectedError("invalid_chords", `${invalid.length} chord symbol(s) are not valid chords.`, 422, invalid);
  }

  const meta = pages[0]?.stored.meta ?? {};
  const header = pages[0]?.stored.header;
  const doc = recognitionToSheet(
    { meta, header, pages: pages.map((p) => p.page) },
    { title: input.title, artist: input.artist ?? "", ...(input.header ? { header: input.header } : {}) },
  );
  const updated = await db().$transaction(async (tx) => {
    for (const p of pages) {
      const next: StoredOcrResult = { ...p.stored, page: p.page, title: input.title, ...(input.artist ? { artist: input.artist } : {}) };
      await tx.chordSheetImage.update({ where: { id: p.imageId }, data: { ocrResult: next as unknown as Prisma.InputJsonValue } });
    }
    const res = await tx.chordSheet.updateMany({
      where: { id: sheetId, userId, version: sheet.version },
      data: {
        content: doc as unknown as Prisma.InputJsonValue,
        title: doc.title,
        artist: doc.artist ?? null,
        keySignature: doc.key ? `${doc.key.tonic} ${doc.key.mode}` : null,
        bpm: doc.bpm ?? null,
        timeSignature: `${doc.timeSignature.beats}/${doc.timeSignature.beatUnit}`,
        version: { increment: 1 },
      },
    });
    if (res.count === 0) throw new ImportRejectedError("version_conflict", "This sheet was changed elsewhere. Reload to see the latest version.", 409);
    return sheet.version + 1;
  });
  const chords = doc.sections.reduce((n, s) => n + s.bars.reduce((m, b) => m + b.chords.length, 0), 0);
  return { version: updated, chords };
}
