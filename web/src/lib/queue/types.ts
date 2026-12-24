/**
 * Background job contract (owned by the Platform team; runtime in ./index.ts and src/worker/).
 *
 * Every job is a row in `processing_jobs` (the source of truth for status/progress the UI reads)
 * plus a message in the queue driver: BullMQ when REDIS_URL is set, otherwise the Postgres driver
 * (SELECT … FOR UPDATE SKIP LOCKED on processing_jobs). Handlers never touch the driver directly.
 */
import type { JobType } from "@/generated/prisma/enums";

export interface JobPayloads {
  /** Analyze an uploaded song with the configured ChordAnalysisEngine, store results, create a chord sheet. */
  AUDIO_ANALYSIS: { songId: string; uploadId: string };
  /** Render a chord sheet to PDF and store it in generated_pdfs. */
  PDF_GENERATION: {
    chordSheetId: string;
    kind: "CHORD_ONLY" | "NOTATION" | "ORIGINAL_IMAGE";
    orientation: "PORTRAIT" | "LANDSCAPE";
  };
  /** Render a chord sheet to high-resolution PNG pages. */
  PNG_EXPORT: { chordSheetId: string; kind: "CHORD_ONLY" | "NOTATION"; orientation: "PORTRAIT" | "LANDSCAPE"; dpi: number };
  /** OCR an imported chord-sheet (images already stored as chord_sheet_images) into an editable sheet document. */
  IMAGE_OCR: { chordSheetId: string };
}

export type JobResults = {
  AUDIO_ANALYSIS: { analysisId: string; chordSheetId: string };
  PDF_GENERATION: { exportId: string };
  PNG_EXPORT: { exportIds: string[] };
  IMAGE_OCR: { recognizedChords: number; pages: number };
};

export interface JobContext<T extends JobType> {
  jobId: string;
  userId: string;
  payload: JobPayloads[T];
  attempt: number;
  /** Persist progress 0–100 (throttled by the runtime). */
  progress(pct: number): Promise<void>;
  /** Aborted on shutdown or timeout. */
  signal: AbortSignal;
}

export type JobHandler<T extends JobType> = (ctx: JobContext<T>) => Promise<JobResults[T]>;

/** Throw this for errors that must not be retried (bad input, engine not configured, file missing). */
export class PermanentJobError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PermanentJobError";
  }
}

export interface EnqueueOptions {
  songId?: string;
  chordSheetId?: string;
  maxAttempts?: number; // default 3
}
