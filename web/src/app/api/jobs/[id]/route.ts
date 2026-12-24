/** GET /api/jobs/:id — status, progress, error and result of one of the user's jobs. */
import { ApiError, assertId, enforceRateLimit, requireUserId, withApi } from "@/lib/api";
import { getJobForUser } from "@/lib/data/jobs";

export const GET = withApi(async (_req, ctx: RouteContext<"/api/jobs/[id]">) => {
  const userId = await requireUserId();
  await enforceRateLimit(`jobs:read:${userId}`, 240, 60);
  const id = assertId((await ctx.params).id, "Job");
  const job = await getJobForUser(userId, id);
  if (!job) throw new ApiError(404, "not_found", "Job not found.");
  return Response.json(job, { headers: { "Cache-Control": "private, no-store" } });
});
