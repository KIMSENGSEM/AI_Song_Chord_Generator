/**
 * Job handler registry. Each team owns its handler file; the Platform team owns the worker runtime
 * (src/worker/index.ts) that dispatches jobs to these handlers.
 *
 * Handlers load on first use, so a heavy or broken module (jsdom/pdfkit for exports, tesseract for
 * OCR) never stops an unrelated job type from running, and serverless invocations only load what
 * the claimed job needs.
 */
import type { JobType } from "@/generated/prisma/enums";
import type { JobHandler } from "@/lib/queue/types";

export const handlers: { [T in JobType]: JobHandler<T> } = {
  AUDIO_ANALYSIS: async (ctx) => (await import("./audio-analysis")).audioAnalysisHandler(ctx), // Analysis team
  PDF_GENERATION: async (ctx) => (await import("./export")).pdfGenerationHandler(ctx), // Sheets team
  PNG_EXPORT: async (ctx) => (await import("./export")).pngExportHandler(ctx), // Sheets team
  IMAGE_OCR: async (ctx) => (await import("./image-ocr")).imageOcrHandler(ctx), // Import team
};
