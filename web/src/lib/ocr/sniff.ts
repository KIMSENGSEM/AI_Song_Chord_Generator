/**
 * Upload validation for image/PDF import: magic-byte sniffing and size/count limits.
 * Pure module (no Node-only APIs) so the API route can use it without pulling in pdfjs/canvas.
 */

export type ImportFileKind =
  | { kind: "image"; mime: "image/jpeg" | "image/png" | "image/webp"; ext: "jpg" | "png" | "webp" }
  | { kind: "pdf"; mime: "application/pdf"; ext: "pdf" };

export const IMPORT_LIMITS = {
  maxImageBytes: 15 * 1024 * 1024,
  maxPdfBytes: 25 * 1024 * 1024,
  maxImages: 10,
  /** PDF pages OCR'd per import (enforced by the worker after parsing). */
  maxPdfPages: 20,
  /** Longest side, in pixels, of a decoded image accepted for OCR. */
  maxImagePixels: 50_000_000,
} as const;

export const ACCEPTED_MIME = ["image/jpeg", "image/png", "image/webp", "application/pdf"] as const;
export const ACCEPT_ATTR = ".jpg,.jpeg,.png,.webp,.pdf,image/jpeg,image/png,image/webp,application/pdf";

function startsWith(buf: Uint8Array, sig: number[], offset = 0): boolean {
  if (buf.length < offset + sig.length) return false;
  return sig.every((b, i) => buf[offset + i] === b);
}

/** Identify a file by its leading bytes (never trust the extension or the client's MIME type). */
export function sniffImportFile(buf: Uint8Array): ImportFileKind | null {
  if (startsWith(buf, [0xff, 0xd8, 0xff])) return { kind: "image", mime: "image/jpeg", ext: "jpg" };
  if (startsWith(buf, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return { kind: "image", mime: "image/png", ext: "png" };
  // RIFF....WEBP
  if (startsWith(buf, [0x52, 0x49, 0x46, 0x46]) && startsWith(buf, [0x57, 0x45, 0x42, 0x50], 8)) {
    return { kind: "image", mime: "image/webp", ext: "webp" };
  }
  // "%PDF-" must appear within the first 1024 bytes (PDF spec allows leading junk).
  const head = buf.subarray(0, Math.min(buf.length, 1024));
  for (let i = 0; i + 5 <= head.length; i++) {
    if (head[i] === 0x25 && head[i + 1] === 0x50 && head[i + 2] === 0x44 && head[i + 3] === 0x46 && head[i + 4] === 0x2d) {
      return { kind: "pdf", mime: "application/pdf", ext: "pdf" };
    }
  }
  return null;
}

export interface CandidateFile {
  name: string;
  size: number;
  head: Uint8Array;
}

export type ImportValidation =
  | { ok: true; kind: "images" | "pdf"; files: (CandidateFile & { type: ImportFileKind })[] }
  | { ok: false; code: "NO_FILES" | "UNSUPPORTED_TYPE" | "TOO_LARGE" | "TOO_MANY_FILES" | "MIXED_TYPES" | "EMPTY_FILE"; message: string };

const mb = (n: number) => `${Math.round(n / 1024 / 1024)} MB`;

/** Either 1–10 images (JPG/PNG/WEBP) or exactly one PDF. */
export function validateImportFiles(files: CandidateFile[]): ImportValidation {
  if (files.length === 0) return { ok: false, code: "NO_FILES", message: "Choose at least one image or a PDF." };
  const typed: (CandidateFile & { type: ImportFileKind })[] = [];
  for (const f of files) {
    if (f.size === 0) return { ok: false, code: "EMPTY_FILE", message: `"${f.name}" is empty.` };
    const type = sniffImportFile(f.head);
    if (!type) {
      return { ok: false, code: "UNSUPPORTED_TYPE", message: `"${f.name}" is not a JPG, PNG, WEBP or PDF file.` };
    }
    const limit = type.kind === "pdf" ? IMPORT_LIMITS.maxPdfBytes : IMPORT_LIMITS.maxImageBytes;
    if (f.size > limit) return { ok: false, code: "TOO_LARGE", message: `"${f.name}" is larger than ${mb(limit)}.` };
    typed.push({ ...f, type });
  }
  const pdfs = typed.filter((f) => f.type.kind === "pdf");
  if (pdfs.length > 0 && typed.length > 1) {
    return { ok: false, code: "MIXED_TYPES", message: "Upload one PDF on its own, or up to 10 images." };
  }
  if (pdfs.length === 0 && typed.length > IMPORT_LIMITS.maxImages) {
    return { ok: false, code: "TOO_MANY_FILES", message: `Upload at most ${IMPORT_LIMITS.maxImages} images at a time.` };
  }
  return { ok: true, kind: pdfs.length ? "pdf" : "images", files: typed };
}
