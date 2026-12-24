/**
 * POST /api/imports — upload chord-sheet images (JPG/PNG/WEBP, up to 10) or one PDF and queue OCR.
 * multipart/form-data: `files` (repeatable), optional `title`.
 * Returns 201 { chordSheetId, jobId }. Watch the job with useJobStatus / GET /api/jobs/:id, then
 * load the review data from GET /api/imports/:sheetId.
 */
import { ApiError, enforceRateLimit, requireUserId, withApi } from "@/lib/api";
import { createImport, ImportRejectedError } from "@/lib/ocr/import-data";
import { IMPORT_LIMITS } from "@/lib/ocr/sniff";

/** Hard cap on the whole request (10 images × 15 MB plus multipart overhead). */
const MAX_REQUEST_BYTES = IMPORT_LIMITS.maxImages * IMPORT_LIMITS.maxImageBytes + 1024 * 1024;

export const POST = withApi(async (req) => {
  const userId = await requireUserId();
  await enforceRateLimit(`imports:create:${userId}`, 20, 3600);

  const type = (req.headers.get("content-type") ?? "").toLowerCase();
  if (!type.startsWith("multipart/form-data")) {
    throw new ApiError(415, "unsupported_media_type", "Send the files as multipart/form-data in the `files` field.");
  }
  const declared = Number(req.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > MAX_REQUEST_BYTES) {
    throw new ApiError(413, "too_large", "The upload is too large.");
  }
  const form = await req.formData().catch(() => {
    throw new ApiError(400, "invalid_request", "The form data could not be read.");
  });
  const files = form.getAll("files").filter((f): f is File => f instanceof File);
  const rawTitle = form.get("title");
  const title = typeof rawTitle === "string" ? rawTitle.slice(0, 200) : undefined;
  const incoming = await Promise.all(files.map(async (f) => ({ name: f.name || "upload", bytes: Buffer.from(await f.arrayBuffer()) })));

  try {
    const result = await createImport(userId, incoming, title);
    return Response.json(result, { status: 201 });
  } catch (err) {
    if (err instanceof ImportRejectedError) throw new ApiError(err.status, err.code, err.message);
    throw err;
  }
});
