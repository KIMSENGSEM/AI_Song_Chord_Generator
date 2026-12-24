"use client";

/**
 * Live status of background jobs (Platform team).
 *
 *   const { jobs, allDone } = useJobStatus([jobId]);
 *   jobs[jobId]?.status   // "PENDING" | "UPLOADING" | "PROCESSING" | "COMPLETED" | "FAILED"
 *
 * Uses Server-Sent Events (GET /api/jobs/stream) and falls back to polling GET /api/jobs/:id when
 * the stream keeps failing (proxies that buffer SSE, network trouble). Stops when every job is
 * COMPLETED or FAILED. Pass a new array (or call `refresh`) to watch again after a retry.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { JobStatusDto } from "@/lib/data/jobs";

export type { JobStatusDto };
export type JobStatus = JobStatusDto["status"];

export const isTerminalStatus = (s: JobStatus | undefined) => s === "COMPLETED" || s === "FAILED";

export interface UseJobStatusResult {
  /** Latest known state per job id (missing until the first update arrives). */
  jobs: Record<string, JobStatusDto>;
  /** Ids the server does not know or that belong to someone else. */
  missing: string[];
  /** True once every watched job is COMPLETED, FAILED or missing. */
  allDone: boolean;
  transport: "idle" | "sse" | "polling";
  /** Last connection problem, for display; cleared on the next successful update. */
  error: string | null;
  /** Start watching again (e.g. after POST /api/jobs/:id/retry). */
  refresh: () => void;
}

const POLL_MS = 2000;
const MAX_SSE_ERRORS = 3;

export function useJobStatus(
  jobIds: string | readonly string[] | null | undefined,
  opts: { onUpdate?: (job: JobStatusDto) => void } = {},
): UseJobStatusResult {
  const ids = useMemo(() => {
    const list = jobIds == null ? [] : typeof jobIds === "string" ? [jobIds] : [...jobIds];
    return [...new Set(list.filter(Boolean))].sort();
  }, [jobIds]);
  const key = ids.join(",");

  const [jobs, setJobs] = useState<Record<string, JobStatusDto>>({});
  const [missing, setMissing] = useState<string[]>([]);
  const [transport, setTransport] = useState<UseJobStatusResult["transport"]>("idle");
  const [error, setError] = useState<string | null>(null);
  const [generation, setGeneration] = useState(0);
  const onUpdate = useRef(opts.onUpdate);
  useEffect(() => {
    onUpdate.current = opts.onUpdate;
  });

  useEffect(() => {
    if (!key) return;
    const watched = key.split(",");
    let cancelled = false;
    let source: EventSource | null = null;
    let pollTimer: ReturnType<typeof setTimeout> | null = null;
    let sseErrors = 0;
    const latest: Record<string, JobStatusDto> = {};
    const gone = new Set<string>();

    const apply = (job: JobStatusDto) => {
      if (cancelled) return;
      latest[job.id] = job;
      setJobs((prev) => ({ ...prev, [job.id]: job }));
      setError(null);
      onUpdate.current?.(job);
    };
    const markMissing = (id: string) => {
      gone.add(id);
      setMissing((prev) => (prev.includes(id) ? prev : [...prev, id]));
    };
    const finished = () => watched.every((id) => gone.has(id) || isTerminalStatus(latest[id]?.status));

    const poll = async () => {
      if (cancelled) return;
      setTransport("polling");
      const pending = watched.filter((id) => !gone.has(id) && !isTerminalStatus(latest[id]?.status));
      await Promise.all(
        pending.map(async (id) => {
          try {
            const res = await fetch(`/api/jobs/${encodeURIComponent(id)}`, { cache: "no-store" });
            if (res.status === 404) return markMissing(id);
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            apply((await res.json()) as JobStatusDto);
          } catch {
            if (!cancelled) setError("Connection problem. Retrying…");
          }
        }),
      );
      if (cancelled) return;
      if (finished()) setTransport("idle");
      else pollTimer = setTimeout(poll, POLL_MS);
    };

    const startPolling = () => {
      source?.close();
      source = null;
      if (!pollTimer && !cancelled) void poll();
    };

    if (typeof EventSource === "undefined") {
      startPolling();
    } else {
      source = new EventSource(`/api/jobs/stream?ids=${encodeURIComponent(key)}`);
      source.addEventListener("open", () => {
        if (!cancelled) setTransport("sse");
      });
      source.addEventListener("job", (e) => {
        sseErrors = 0;
        apply(JSON.parse((e as MessageEvent<string>).data) as JobStatusDto);
      });
      source.addEventListener("missing", (e) => markMissing((JSON.parse((e as MessageEvent<string>).data) as { id: string }).id));
      source.addEventListener("done", () => {
        source?.close();
        source = null;
        if (!cancelled) setTransport("idle");
      });
      source.addEventListener("error", () => {
        if (cancelled) return;
        if (finished()) {
          source?.close();
          source = null;
          setTransport("idle");
          return;
        }
        sseErrors += 1;
        // CLOSED means the browser gave up (e.g. 401/500); repeated errors suggest SSE is blocked.
        if (source?.readyState === EventSource.CLOSED || sseErrors >= MAX_SSE_ERRORS) startPolling();
      });
    }

    return () => {
      cancelled = true;
      source?.close();
      if (pollTimer) clearTimeout(pollTimer);
    };
  }, [key, generation]);

  const visible = useMemo(() => {
    const out: Record<string, JobStatusDto> = {};
    for (const id of ids) if (jobs[id]) out[id] = jobs[id];
    return out;
  }, [ids, jobs]);
  const visibleMissing = useMemo(() => missing.filter((id) => ids.includes(id)), [ids, missing]);
  const allDone = ids.length > 0 && ids.every((id) => visibleMissing.includes(id) || isTerminalStatus(visible[id]?.status));
  const refresh = useCallback(() => {
    setMissing([]);
    setGeneration((g) => g + 1);
  }, []);

  return { jobs: visible, missing: visibleMissing, allDone, transport: key ? transport : "idle", error, refresh };
}
