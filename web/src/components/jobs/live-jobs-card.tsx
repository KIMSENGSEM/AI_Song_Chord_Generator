"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Progress } from "@/components/ui/progress";
import { JobStatusBadge } from "@/components/jobs/job-status";
import { isTerminalStatus, useJobStatus } from "@/hooks/use-job-status";
import type { JobStatusDto } from "@/hooks/use-job-status";

const JOB_LABEL = { AUDIO_ANALYSIS: "Analyzing audio", PDF_GENERATION: "Making PDF", IMAGE_OCR: "Reading image", PNG_EXPORT: "Exporting PNG" } as const;

export interface DashboardJob {
  id: string;
  type: JobStatusDto["type"];
  status: JobStatusDto["status"];
  progress: number;
  songId?: string | null;
  songTitle: string | null;
}

const LIST_POLL_MS = 10_000;

/**
 * Dashboard "Processing" card: live progress over SSE for the jobs it shows, plus a light poll of
 * GET /api/jobs to pick up jobs started elsewhere (another tab, Telegram). Refreshes the page's
 * server data (totals, recent songs) when a job finishes.
 */
export function LiveJobsCard({ initialJobs }: { initialJobs: DashboardJob[] }) {
  const router = useRouter();
  const [list, setList] = useState<DashboardJob[]>(initialJobs);
  const finishedRef = useRef(new Set<string>());
  const ids = useMemo(() => list.map((j) => j.id), [list]);
  const { jobs } = useJobStatus(ids, {
    onUpdate: (job) => {
      if (isTerminalStatus(job.status) && !finishedRef.current.has(job.id)) {
        finishedRef.current.add(job.id);
        router.refresh();
      }
    },
  });

  useEffect(() => {
    let stop = false;
    const tick = async () => {
      if (document.visibilityState !== "visible") return;
      try {
        const res = await fetch("/api/jobs", { cache: "no-store" });
        if (!res.ok || stop) return;
        const body = (await res.json()) as { jobs: (JobStatusDto & { songTitle: string | null })[] };
        setList((prev) => {
          const known = new Set(prev.map((j) => j.id));
          const fresh = body.jobs.filter((j) => !known.has(j.id));
          return fresh.length ? [...fresh, ...prev].slice(0, 10) : prev;
        });
      } catch {
        // offline: keep what we have
      }
    };
    const t = setInterval(tick, LIST_POLL_MS);
    return () => {
      stop = true;
      clearInterval(t);
    };
  }, []);

  if (list.length === 0) return null;
  return (
    <Card>
      <CardHeader>
        <CardTitle>Processing</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {list.map((base) => {
          const live = jobs[base.id];
          const status = live?.status ?? base.status;
          const progress = live?.progress ?? base.progress;
          const songId = live?.songId ?? base.songId;
          return (
            <div key={base.id} className="flex flex-col gap-2">
              <div className="flex items-center justify-between gap-2 text-sm">
                <span className="min-w-0 truncate">
                  {JOB_LABEL[base.type]}
                  {base.songTitle &&
                    (songId ? (
                      <Link href={`/songs/${songId}`} className="text-muted-foreground hover:underline"> · {base.songTitle}</Link>
                    ) : (
                      <span className="text-muted-foreground"> · {base.songTitle}</span>
                    ))}
                </span>
                <span className="flex shrink-0 items-center gap-2">
                  <JobStatusBadge status={status} />
                  {status !== "FAILED" && <span className="tabular-nums text-muted-foreground">{progress}%</span>}
                </span>
              </div>
              {status === "FAILED" ? (
                <p className="text-sm text-destructive">{live?.errorMessage ?? "Failed."}</p>
              ) : (
                <Progress value={progress} aria-label={`${JOB_LABEL[base.type]} progress`} />
              )}
            </div>
          );
        })}
      </CardContent>
    </Card>
  );
}
