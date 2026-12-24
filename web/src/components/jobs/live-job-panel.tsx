"use client";

import { useRouter } from "next/navigation";
import { useRef } from "react";
import { JobStatusPanel } from "@/components/jobs/job-status";
import { isTerminalStatus, useJobStatus, type JobStatusDto } from "@/hooks/use-job-status";

/** Live status of one job; refreshes the server-rendered page when it finishes. */
export function LiveJobPanel({ initial, label }: { initial: JobStatusDto; label?: string }) {
  const router = useRouter();
  const refreshed = useRef(isTerminalStatus(initial.status));
  const { jobs, refresh } = useJobStatus(isTerminalStatus(initial.status) ? null : initial.id, {
    onUpdate: (job) => {
      if (isTerminalStatus(job.status) && !refreshed.current) {
        refreshed.current = true;
        router.refresh();
      }
    },
  });
  const job = jobs[initial.id] ?? initial;
  return (
    <JobStatusPanel
      job={job}
      label={label}
      onRetried={() => {
        refreshed.current = false;
        refresh();
        router.refresh();
      }}
    />
  );
}
