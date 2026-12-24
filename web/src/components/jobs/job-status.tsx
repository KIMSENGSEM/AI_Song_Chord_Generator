"use client";

import { useState } from "react";
import { AlertCircle, CheckCircle2, Loader2, RotateCcw } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import type { JobStatusDto } from "@/hooks/use-job-status";
import { apiFetch } from "@/lib/client-api";

const STATUS_LABEL: Record<JobStatusDto["status"], string> = {
  PENDING: "Queued",
  UPLOADING: "Uploading",
  PROCESSING: "Analyzing",
  COMPLETED: "Done",
  FAILED: "Failed",
};

export function JobStatusBadge({ status }: { status: JobStatusDto["status"] }) {
  const variant = status === "FAILED" ? "destructive" : status === "COMPLETED" ? "secondary" : "outline";
  return (
    <Badge variant={variant}>
      {(status === "PENDING" || status === "PROCESSING" || status === "UPLOADING") && (
        <Loader2 className="animate-spin" aria-hidden />
      )}
      {STATUS_LABEL[status]}
    </Badge>
  );
}

/** Progress, status text, error and a retry button for one job. */
export function JobStatusPanel({
  job,
  label = "Analysis",
  onRetried,
}: {
  job: JobStatusDto | undefined;
  label?: string;
  onRetried?: () => void;
}) {
  const [retrying, setRetrying] = useState(false);
  const [retryError, setRetryError] = useState<string | null>(null);

  if (!job) {
    return (
      <div className="flex items-center gap-2 text-sm text-muted-foreground" role="status">
        <Loader2 className="size-4 animate-spin" aria-hidden /> Connecting…
      </div>
    );
  }

  const retry = async () => {
    setRetrying(true);
    setRetryError(null);
    try {
      await apiFetch(`/api/jobs/${job.id}/retry`, { method: "POST" });
      onRetried?.();
    } catch (err) {
      setRetryError(err instanceof Error ? err.message : "Could not retry.");
    } finally {
      setRetrying(false);
    }
  };

  const message =
    job.status === "PENDING"
      ? job.errorMessage
        ? `Waiting to retry. ${job.errorMessage}`
        : "Waiting for a worker…"
      : job.status === "PROCESSING"
        ? `Working on it (attempt ${job.attempts})…`
        : job.status === "UPLOADING"
          ? "Waiting for the upload to finish…"
          : job.status === "COMPLETED"
            ? "Finished."
            : null;

  return (
    <div className="flex flex-col gap-2" role="status" aria-live="polite">
      <div className="flex items-center justify-between gap-2 text-sm">
        <span className="flex items-center gap-2 font-medium">
          {label} <JobStatusBadge status={job.status} />
        </span>
        {job.status !== "FAILED" && <span className="tabular-nums text-muted-foreground">{job.progress}%</span>}
      </div>
      {job.status !== "FAILED" && <Progress value={job.progress} aria-label={`${label} progress`} />}
      {message && (
        <p className="flex items-center gap-1.5 text-sm text-muted-foreground">
          {job.status === "COMPLETED" && <CheckCircle2 className="size-4 text-primary" aria-hidden />}
          {message}
        </p>
      )}
      {job.status === "FAILED" && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-sm">
          <p className="flex items-start gap-2 text-destructive">
            <AlertCircle className="mt-0.5 size-4 shrink-0" aria-hidden />
            <span>{job.errorMessage ?? "The job failed."}</span>
          </p>
          <Button variant="outline" size="sm" onClick={retry} disabled={retrying}>
            {retrying ? <Loader2 className="animate-spin" aria-hidden /> : <RotateCcw aria-hidden />} Try again
          </Button>
        </div>
      )}
      {retryError && <p className="text-sm text-destructive">{retryError}</p>}
    </div>
  );
}
