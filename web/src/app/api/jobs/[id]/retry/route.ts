/** POST /api/jobs/:id/retry — re-queue one of the user's FAILED jobs (409 for any other status). */
import { ApiError, assertId, enforceRateLimit, requireUserId, withApi } from "@/lib/api";
import { getJobForUser } from "@/lib/data/jobs";
import { retryJob } from "@/lib/queue";

export const POST = withApi(async (_req, ctx: RouteContext<"/api/jobs/[id]/retry">) => {
  const userId = await requireUserId();
  await enforceRateLimit(`jobs:retry:${userId}`, 20, 600);
  const id = assertId((await ctx.params).id, "Job");
  const job = await getJobForUser(userId, id);
  if (!job) throw new ApiError(404, "not_found", "Job not found.");
  if (job.status !== "FAILED") throw new ApiError(409, "not_failed", "Only failed jobs can be retried.");
  if (!(await retryJob(userId, id))) throw new ApiError(409, "not_failed", "Only failed jobs can be retried.");
  return Response.json(await getJobForUser(userId, id), { status: 202 });
});
