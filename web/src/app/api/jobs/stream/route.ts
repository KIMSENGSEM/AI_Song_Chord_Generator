/**
 * GET /api/jobs/stream?ids=a,b,c — Server-Sent Events with live job status (max 20 ids).
 *
 *   event: job      data: JobStatusDto        (sent on every status/progress change)
 *   event: missing  data: { id }              (unknown id or not the user's — treated as finished)
 *   event: done     data: {}                  (all jobs are COMPLETED/FAILED; the server closes)
 *   : ping                                    (heartbeat every 15 s)
 *
 * The server polls the database every second, closes after 5 minutes (EventSource reconnects),
 * and stops when the client disconnects.
 */
import { z } from "zod";
import { ApiError, enforceRateLimit, requireUserId, withApi } from "@/lib/api";
import { kickIfUserHasPendingJobs } from "@/lib/queue/inline-runner";
import { getJobsForUser, TERMINAL_STATUSES, type JobStatusDto } from "@/lib/data/jobs";
import { logger } from "@/lib/logger";

const idsSchema = z.array(z.string().regex(/^[a-z0-9]{20,40}$/i)).min(1).max(20);
const POLL_MS = 1000;
const HEARTBEAT_MS = 15_000;
const MAX_LIFETIME_MS = 5 * 60_000;

export const GET = withApi(async (req) => {
  const userId = await requireUserId();
  await enforceRateLimit(`jobs:stream:${userId}`, 60, 60);
  const parsed = idsSchema.safeParse([...new Set((req.nextUrl.searchParams.get("ids") ?? "").split(",").filter(Boolean))]);
  if (!parsed.success) throw new ApiError(400, "invalid_request", "Pass 1–20 job ids as ?ids=a,b,c.");
  const ids = parsed.data;
  await kickIfUserHasPendingJobs(userId, { immediate: true });

  const encoder = new TextEncoder();
  const signal = req.signal;
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      let closed = false;
      const send = (chunk: string) => {
        if (!closed) controller.enqueue(encoder.encode(chunk));
      };
      const close = () => {
        if (closed) return;
        closed = true;
        clearInterval(heartbeat);
        try {
          controller.close();
        } catch {
          // already closed by the runtime
        }
      };
      const heartbeat = setInterval(() => send(`: ping\n\n`), HEARTBEAT_MS);
      signal.addEventListener("abort", close, { once: true });

      send(`retry: 3000\n\n`);
      const last = new Map<string, string>();
      const missingSent = new Set<string>();
      const started = Date.now();
      try {
        while (!closed && !signal.aborted) {
          const jobs = await getJobsForUser(userId, ids);
          const byId = new Map(jobs.map((j) => [j.id, j] as const));
          for (const id of ids) {
            const job: JobStatusDto | undefined = byId.get(id);
            if (!job) {
              if (!missingSent.has(id)) send(`event: missing\ndata: ${JSON.stringify({ id })}\n\n`);
              missingSent.add(id);
              continue;
            }
            const fingerprint = `${job.status}:${job.progress}:${job.updatedAt}`;
            if (last.get(id) !== fingerprint) {
              last.set(id, fingerprint);
              send(`event: job\ndata: ${JSON.stringify(job)}\n\n`);
            }
          }
          if (jobs.every((j) => TERMINAL_STATUSES.includes(j.status))) {
            send(`event: done\ndata: {}\n\n`);
            break;
          }
          if (Date.now() - started > MAX_LIFETIME_MS) break;
          await new Promise((r) => setTimeout(r, POLL_MS));
        }
      } catch (err) {
        logger.error("jobs.stream_failed", { error: err instanceof Error ? err.message : String(err) });
        send(`event: error\ndata: ${JSON.stringify({ message: "Status updates stopped. Retrying…" })}\n\n`);
      }
      close();
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
});
