/**
 * POST /api/uploads/presign — S3 only. Body { filename, size, title?, artist? }.
 * Returns { songId, jobId, uploadUrl, headers, uploadToken, expiresIn }: PUT the file to uploadUrl with
 * `headers`, then POST /api/uploads/complete { uploadToken }. 409 `presign_unavailable` when the local
 * storage driver is active — use POST /api/uploads instead.
 */
import { z } from "zod";
import { ApiError, enforceRateLimit, parseJson, requireUserId, withApi } from "@/lib/api";
import { presignAudioUpload, UploadRejectedError } from "@/lib/upload/service";

const UPLOAD_ERROR_STATUS: Record<UploadRejectedError["code"], number> = {
  too_large: 413,
  unsupported_type: 415,
  type_mismatch: 415,
  empty: 400,
  quota_exceeded: 402,
};

const schema = z.object({
  filename: z.string().trim().min(1).max(255),
  size: z.number().int().nonnegative(),
  title: z.string().trim().max(200).optional(),
  artist: z.string().trim().max(200).optional(),
});

export const POST = withApi(async (req) => {
  const userId = await requireUserId();
  await enforceRateLimit(`upload:${userId}`, 20, 3600);
  const input = await parseJson(req, schema);
  try {
    const result = await presignAudioUpload(userId, input);
    if (!result) throw new ApiError(409, "presign_unavailable", "Direct uploads need S3 storage. Use POST /api/uploads.");
    return Response.json(result, { status: 201 });
  } catch (err) {
    if (err instanceof UploadRejectedError) throw new ApiError(UPLOAD_ERROR_STATUS[err.code], err.code, err.message);
    throw err;
  }
});
