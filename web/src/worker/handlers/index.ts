/**
 * Job handler registry. Each team owns its handler file; the Platform team owns the worker runtime
 * (src/worker/index.ts) that dispatches jobs to these handlers.
 */
import type { JobType } from "@/generated/prisma/enums";
import type { JobHandler } from "@/lib/queue/types";
import { audioAnalysisHandler } from "./audio-analysis"; // Analysis team
import { pdfGenerationHandler, pngExportHandler } from "./export"; // Sheets team
import { imageOcrHandler } from "./image-ocr"; // Import team

export const handlers: { [T in JobType]: JobHandler<T> } = {
  AUDIO_ANALYSIS: audioAnalysisHandler,
  PDF_GENERATION: pdfGenerationHandler,
  PNG_EXPORT: pngExportHandler,
  IMAGE_OCR: imageOcrHandler,
};
