/**
 * POST /api/uploads — upload an audio file through the app and queue its analysis.
 *
 * Preferred: raw body (the File itself) with `Content-Type: audio/*` or `application/octet-stream` and
 *   ?filename=<name>&title=<title>&artist=<artist>. The body is streamed to storage, never buffered whole.
 * Also accepted: multipart/form-data with fields `file`, `title`, `artist` (buffered in memory by the
 *   runtime — fine for the default 50 MB limit on a long-running server, not on serverless).
 *
 * Returns 201 { songId, jobId, uploadId }. When S3 is configured, browsers should prefer
 * /api/uploads/presign (direct-to-bucket), see README › Uploads.
 */
import { z } from "zod";
import { ApiError, enforceRateLimit, parseQuery, requireUserId, withApi } from "@/lib/api";
import { maxUploadBytes, uploadAudioStream, UploadRejectedError } from "@/lib/upload/service";

const metaSchema = z.object({
  filename: z.string().trim().min(1).max(255),
  title: z.string().trim().max(200).optional(),
  artist: z.string().trim().max(200).optional(),
});

const STATUS: Record<UploadRejectedError["code"], number> = { too_large: 413, unsupported_type: 415, type_mismatch: 415, empty: 400, quota_exceeded: 402 };

export const POST = withApi(async (req) => {
  const userId = await requireUserId();
  await enforceRateLimit(`upload:${userId}`, 20, 3600);

  const max = maxUploadBytes();
  const declared = Number(req.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > max + 64 * 1024) {
    throw new ApiError(413, "too_large", `The file is larger than ${Math.floor(max / 1024 / 1024)} MB.`);
  }

  const contentType = (req.headers.get("content-type") ?? "").toLowerCase();
  let body: ReadableStream<Uint8Array>;
  let meta: z.infer<typeof metaSchema>;
  if (contentType.startsWith("multipart/form-data")) {
    const form = await req.formData().catch(() => {
      throw new ApiError(400, "invalid_request", "The form data could not be read.");
    });
    const file = form.get("file");
    if (!(file instanceof File)) throw new ApiError(400, "invalid_request", "Attach the audio file in the `file` field.");
    meta = metaSchema.parse({
      filename: file.name,
      title: typeof form.get("title") === "string" ? form.get("title") : undefined,
      artist: typeof form.get("artist") === "string" ? form.get("artist") : undefined,
    });
    body = file.stream();
  } else {
    if (!req.body) throw new ApiError(400, "invalid_request", "The request has no body.");
    meta = parseQuery(req.nextUrl.searchParams, metaSchema);
    body = req.body;
  }

  try {
    const result = await uploadAudioStream(userId, body, meta);
    return Response.json(result, { status: 201 });
  } catch (err) {
    if (err instanceof UploadRejectedError) throw new ApiError(STATUS[err.code], err.code, err.message);
    throw err;
  }
});
