import { after } from "next/server";
import { logger } from "@/lib/logger";
import { isRunnerAuthorized, runQueuedJobs } from "@/lib/queue/inline-runner";

/**
 * POST /api/internal/jobs/run — serverless job runner (see src/lib/queue/inline-runner.ts).
 * Answers 202 at once and works through queued jobs after the response, within maxDuration.
 * Authorized by a secret derived from AUTH_SECRET; not for browsers.
 */
export const maxDuration = 300;

export async function POST(request: Request) {
  if (!isRunnerAuthorized(request.headers.get("authorization"))) {
    return Response.json({ error: { code: "unauthorized", message: "Unauthorized" } }, { status: 401 });
  }
  after(async () => {
    try {
      const { ran } = await runQueuedJobs((maxDuration - 15) * 1000);
      logger.info("runner.finished", { ran });
    } catch (err) {
      logger.error("runner.failed", { error: err instanceof Error ? err.message : String(err) });
    }
  });
  return Response.json({ accepted: true }, { status: 202 });
}
