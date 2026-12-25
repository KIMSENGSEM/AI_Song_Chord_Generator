/**
 * IMAGE_OCR handler (Import team).
 *
 * Input: a chord_sheets row (mode IMAGE_IMPORT) whose original uploads are stored as
 * chord_sheet_images with isOriginal = true (JPG/PNG/WEBP images, or one PDF).
 * Output:
 *   - one working image per page (isOriginal = false, PNG, oriented + scaled) whose pixel space all
 *     OCR boxes refer to, with `ocr_result` = StoredOcrResult,
 *   - chord_sheets.content = recognitionToSheet(...) plus title/artist/key/bpm/time signature.
 * Originals are never modified (they back the "original image" PDF export).
 * Re-running (retry) replaces the previous working images.
 */
import { db } from "@/lib/db";
import { newId } from "@/lib/ids";
import { logger } from "@/lib/logger";
import { InputError, prepareUpload, type PreparedPage } from "@/lib/ocr/input";
import { countSheetChords, createOcrEngine, OCR_ENGINE_ID, recognizeDocument, recognitionToSheet } from "@/lib/ocr/recognize";
import { IMPORT_LIMITS } from "@/lib/ocr/sniff";
import type { StoredOcrResult } from "@/lib/ocr/types";
import { PermanentJobError, type JobHandler } from "@/lib/queue/types";
import { getStorage, storageKeys } from "@/lib/storage";
import type { Prisma } from "@/generated/prisma/client";

const MAX_TOTAL_PAGES = Math.max(IMPORT_LIMITS.maxImages, IMPORT_LIMITS.maxPdfPages);

export const imageOcrHandler: JobHandler<"IMAGE_OCR"> = async ({ userId, payload, progress, signal, jobId }) => {
  const sheetId = payload.chordSheetId;
  const sheet = await db().chordSheet.findFirst({
    where: { id: sheetId, userId, deletedAt: null },
    include: { images: { orderBy: [{ pageNumber: "asc" }, { createdAt: "asc" }] } },
  });
  if (!sheet) throw new PermanentJobError("Chord sheet not found");
  const originals = sheet.images.filter((i) => i.isOriginal);
  if (originals.length === 0) throw new PermanentJobError("This import has no uploaded images");
  const storage = getStorage();

  // Retry safety: drop working images from an earlier attempt.
  const stale = sheet.images.filter((i) => !i.isOriginal);
  for (const img of stale) await storage.delete(img.storageKey).catch(() => undefined);
  if (stale.length) await db().chordSheetImage.deleteMany({ where: { id: { in: stale.map((i) => i.id) }, chordSheetId: sheetId } });
  await progress(2);

  // 1. Decode / rasterize (0–15 %).
  const pages: PreparedPage[] = [];
  for (let i = 0; i < originals.length; i++) {
    if (signal.aborted) throw new Error("Aborted");
    const buf = await storage.getBuffer(originals[i].storageKey);
    try {
      pages.push(...(await prepareUpload(buf, pages.length + 1)));
    } catch (err) {
      if (err instanceof InputError) throw new PermanentJobError(err.message);
      throw err;
    }
    if (pages.length > MAX_TOTAL_PAGES) throw new PermanentJobError(`Too many pages (limit ${MAX_TOTAL_PAGES}).`);
    await progress(2 + Math.round(((i + 1) / originals.length) * 13));
  }

  // 2. Recognize (15–90 %).
  const needsOcr = pages.some((p) => !p.textWords?.length);
  const engine = needsOcr ? await createOcrEngine() : undefined;
  let result;
  try {
    result = await recognizeDocument(pages, {
      engine,
      signal,
      onProgress: (f) => progress(15 + Math.round(f * 75)),
    });
  } finally {
    await engine?.terminate();
  }

  // 3. Store working images + per-page OCR result (90–97 %).
  for (const page of result.pages) {
    const prepared = pages.find((p) => p.pageNumber === page.pageNumber)!;
    const id = newId();
    const key = storageKeys.sheetImage(userId, sheetId, id, "png");
    await storage.put(key, prepared.displayPng, { contentType: "image/png" });
    const stored: StoredOcrResult = {
      version: 1,
      engine: page.source === "ocr" ? OCR_ENGINE_ID : "pdf-text-layer",
      page,
      ...(result.title ? { title: result.title } : {}),
      ...(result.artist ? { artist: result.artist } : {}),
      meta: result.meta,
      ...(result.header ? { header: result.header } : {}),
      warnings: result.warnings,
    };
    await db().chordSheetImage.create({
      data: {
        id,
        chordSheetId: sheetId,
        pageNumber: page.pageNumber,
        storageKey: key,
        mimeType: "image/png",
        width: page.width,
        height: page.height,
        isOriginal: false,
        ocrResult: stored as unknown as Prisma.InputJsonValue,
      },
    });
  }
  await progress(97);

  // 4. Editable sheet. A recognized title/artist replaces the upload-time placeholder; the user can
  //    still correct both on the review screen.
  const doc = recognitionToSheet(result, { title: result.title ?? sheet.title, artist: result.artist ?? sheet.artist ?? undefined });
  await db().chordSheet.update({
    where: { id: sheetId },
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

  const recognizedChords = result.pages.reduce((n, p) => n + p.chords.length, 0);
  const annotations = result.pages.reduce((n, p) => n + (p.annotations?.length ?? 0), 0);
  logger.info("ocr.completed", { jobId, sheetId, pages: result.pages.length, recognizedChords, annotations, header: result.header?.layout ?? "centered", placed: countSheetChords(doc) });
  return { recognizedChords, pages: result.pages.length };
};
