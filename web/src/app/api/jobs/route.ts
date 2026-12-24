/** GET /api/jobs — the signed-in user's active jobs (PENDING / UPLOADING / PROCESSING), newest first. */
import { enforceRateLimit, requireUserId, withApi } from "@/lib/api";
import { listActiveJobs } from "@/lib/data/jobs";

export const GET = withApi(async () => {
  const userId = await requireUserId();
  await enforceRateLimit(`jobs:read:${userId}`, 240, 60);
  return Response.json({ jobs: await listActiveJobs(userId) }, { headers: { "Cache-Control": "private, no-store" } });
});
