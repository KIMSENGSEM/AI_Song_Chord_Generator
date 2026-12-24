import type { SheetDocument } from "@/lib/sheet/model";
import type { StoredOcrResult } from "@/lib/ocr/types";

/** JSON shape of GET /api/imports/:sheetId (mirrors ImportView in lib/ocr/import-data). */
export interface ImportViewDto {
  sheet: { id: string; title: string; artist: string | null; version: number; content: SheetDocument | null; updatedAt: string };
  job: { id: string; status: "PENDING" | "UPLOADING" | "PROCESSING" | "COMPLETED" | "FAILED"; progress: number; errorMessage: string | null } | null;
  originals: { id: string; pageNumber: number; mimeType: string; url: string }[];
  pages: { imageId: string; pageNumber: number; width: number; height: number; url: string; ocr: StoredOcrResult | null }[];
}
