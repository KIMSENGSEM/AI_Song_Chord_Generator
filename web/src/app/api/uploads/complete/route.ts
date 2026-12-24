/** POST /api/uploads/complete — body { uploadToken }. Verifies the uploaded object and queues analysis. */
import { z } from "zod";
import { ApiError, enforceRateLimit, parseJson, requireUserId, withApi } from "@/lib/api";
import { completeAudioUpload } from "@/lib/upload/service";

const schema = z.object({ uploadToken: z.string().min(10).max(4096) });

export const POST = withApi(async (req) => {
  const userId = await requireUserId();
  await enforceRateLimit(`upload-complete:${userId}`, 60, 3600);
  const { uploadToken } = await parseJson(req, schema);
  const r = await completeAudioUpload(userId, uploadToken);
  if (!r.ok) throw new ApiError(r.status, r.code, r.message);
  return Response.json({ songId: r.songId, jobId: r.jobId }, { status: 201 });
});
