/** GET /api/jobs — the signed-in user's active jobs (PENDING / UPLOADING / PROCESSING), newest first. */
import { enforceRateLimit, requireUserId, withApi } from "@/lib/api";
import { listActiveJobs } from "@/lib/data/jobs";
import { kickJobRunner } from "@/lib/queue/inline-runner";

export const GET = withApi(async () => {
  const userId = await requireUserId();
  await enforceRateLimit(`jobs:read:${userId}`, 240, 60);
  const jobs = await listActiveJobs(userId);
  // Something is waiting: make sure the serverless runner is working on it (no-op off Vercel).
  if (jobs.some((j) => j.status === "PENDING")) kickJobRunner("poll", { throttleMs: 15_000 });
  return Response.json({ jobs }, { headers: { "Cache-Control": "private, no-store" } });
});
