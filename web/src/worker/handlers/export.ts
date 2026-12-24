/**
 * PDF / PNG export jobs (Sheets team). Rendering lives in @/lib/sheet/export.
 */
import { randomUUID } from "node:crypto";
import { db } from "@/lib/db";
import { logger } from "@/lib/logger";
import { PermanentJobError, type JobHandler } from "@/lib/queue/types";
import { renderOriginalImagesPdf, renderSheetPdf, renderSheetPng } from "@/lib/sheet/export";
import { parseSheetDocument, type SheetDocument } from "@/lib/sheet/model";
import { exportFileName } from "@/lib/sheet/repo";
import { getStorage, storageKeys } from "@/lib/storage";

const KINDS = ["CHORD_ONLY", "NOTATION", "ORIGINAL_IMAGE"] as const;
const ORIENTATIONS = ["PORTRAIT", "LANDSCAPE"] as const;

/** Load a sheet the job's user owns; anything else is a permanent failure (no retries). */
async function loadOwnedSheet(userId: string, chordSheetId: string) {
  const sheet = await db().chordSheet.findFirst({
    where: { id: chordSheetId, userId, deletedAt: null },
    select: { id: true, title: true, version: true, content: true },
  });
  if (!sheet) throw new PermanentJobError("Chord sheet not found");
  let doc: SheetDocument;
  try {
    doc = parseSheetDocument(sheet.content);
  } catch {
    throw new PermanentJobError("The chord sheet content is invalid; open it in the editor and save it again");
  }
  return { ...sheet, doc };
}

function checkPayload(kind: string, orientation: string, allowed: readonly string[]) {
  if (!allowed.includes(kind)) throw new PermanentJobError(`Unsupported export kind: ${kind}`);
  if (!(ORIENTATIONS as readonly string[]).includes(orientation)) throw new PermanentJobError(`Unsupported orientation: ${orientation}`);
}

export const pdfGenerationHandler: JobHandler<"PDF_GENERATION"> = async (ctx) => {
  const { chordSheetId, kind, orientation } = ctx.payload;
  checkPayload(kind, orientation, KINDS);
  const sheet = await loadOwnedSheet(ctx.userId, chordSheetId);
  await ctx.progress(10);

  let rendered: { buffer: Buffer; pageCount: number };
  if (kind === "ORIGINAL_IMAGE") {
    const images = await db().chordSheetImage.findMany({
      where: { chordSheetId, isOriginal: true },
      orderBy: { pageNumber: "asc" },
      select: { storageKey: true, mimeType: true },
    });
    if (images.length === 0) throw new PermanentJobError("This sheet has no original images");
    const storage = getStorage();
    const files = [];
    for (const img of images) {
      ctx.signal.throwIfAborted();
      files.push({ buffer: await storage.getBuffer(img.storageKey), mimeType: img.mimeType });
    }
    await ctx.progress(50);
    const originalPdf = files.find((f) => f.mimeType === "application/pdf");
    if (originalPdf) {
      // Imported PDF (scanned or text): the original document IS the original-image export — return it
      // byte-for-byte. The import stored one rasterized row (isOriginal=false) per page.
      const pages = await db().chordSheetImage.count({ where: { chordSheetId, isOriginal: false } });
      rendered = { buffer: originalPdf.buffer, pageCount: Math.max(1, pages) };
    } else {
      rendered = await renderOriginalImagesPdf(files, orientation, sheet.title);
    }
  } else {
    rendered = await renderSheetPdf(sheet.doc, { kind, orientation });
  }
  ctx.signal.throwIfAborted();
  await ctx.progress(80);

  const exportId = randomUUID().replace(/-/g, "");
  const key = storageKeys.export(ctx.userId, chordSheetId, exportId, "pdf");
  const stored = await getStorage().put(key, rendered.buffer, {
    contentType: "application/pdf",
    downloadName: exportFileName(sheet.title, kind, "PDF"),
  });
  await db().generatedPdf.create({
    data: {
      id: exportId,
      userId: ctx.userId,
      chordSheetId,
      kind,
      format: "PDF",
      orientation,
      storageKey: key,
      sizeBytes: BigInt(stored.size),
      pageCount: rendered.pageCount,
      sheetVersion: sheet.version,
    },
  });
  logger.info("sheets.export.pdf", { jobId: ctx.jobId, chordSheetId, kind, pages: rendered.pageCount, bytes: stored.size });
  await ctx.progress(100);
  return { exportId };
};

export const pngExportHandler: JobHandler<"PNG_EXPORT"> = async (ctx) => {
  const { chordSheetId, kind, orientation } = ctx.payload;
  checkPayload(kind, orientation, ["CHORD_ONLY", "NOTATION"]);
  const dpi = Number.isFinite(ctx.payload.dpi) ? Math.min(600, Math.max(72, Math.round(ctx.payload.dpi))) : 300;
  const sheet = await loadOwnedSheet(ctx.userId, chordSheetId);
  await ctx.progress(10);
  const pages = await renderSheetPng(sheet.doc, { kind, orientation, dpi });
  ctx.signal.throwIfAborted();
  await ctx.progress(60);

  const storage = getStorage();
  const exportIds: string[] = [];
  for (const [i, png] of pages.entries()) {
    const exportId = randomUUID().replace(/-/g, "");
    const key = storageKeys.export(ctx.userId, chordSheetId, exportId, "png");
    const stored = await storage.put(key, png, { contentType: "image/png", downloadName: exportFileName(sheet.title, kind, "PNG", i + 1) });
    await db().generatedPdf.create({
      data: {
        id: exportId,
        userId: ctx.userId,
        chordSheetId,
        kind,
        format: "PNG",
        pageNumber: i + 1,
        orientation,
        storageKey: key,
        sizeBytes: BigInt(stored.size),
        pageCount: pages.length,
        sheetVersion: sheet.version,
      },
    });
    exportIds.push(exportId);
    await ctx.progress(60 + Math.round((40 * (i + 1)) / pages.length));
  }
  logger.info("sheets.export.png", { jobId: ctx.jobId, chordSheetId, kind, pages: pages.length, dpi });
  return { exportIds };
};
