"use client";

import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, Loader2, RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Progress } from "@/components/ui/progress";
import { Skeleton } from "@/components/ui/skeleton";
import { useJobStatus } from "@/hooks/use-job-status";
import { apiFetch, ApiClientError } from "@/lib/client-api";
import type { ImportViewDto } from "./types";
import { ImportReview } from "./import-review";

function stageLabel(pct: number) {
  if (pct < 15) return "Preparing pages…";
  if (pct < 90) return "Reading chords…";
  return "Building the sheet…";
}

export function ImportSession({ sheetId, onStartOver }: { sheetId: string; onStartOver: () => void }) {
  const [view, setView] = useState<ImportViewDto | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [retrying, setRetrying] = useState(false);

  const load = useCallback(async () => {
    try {
      setView(await apiFetch<ImportViewDto>(`/api/imports/${encodeURIComponent(sheetId)}`, { cache: "no-store" }));
      setLoadError(null);
    } catch (err) {
      setLoadError(err instanceof ApiClientError ? err.message : "Could not load this import.");
    }
  }, [sheetId]);

  useEffect(() => {
    // Initial fetch of external data; setState happens after the await.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  const jobId = view?.job?.id ?? null;
  const { jobs, refresh } = useJobStatus(jobId, {
    onUpdate: (j) => {
      if (j.status === "COMPLETED") void load();
    },
  });
  const live = jobId ? jobs[jobId] : undefined;
  const status = live?.status ?? view?.job?.status;
  const progress = live?.progress ?? view?.job?.progress ?? 0;
  const errorMessage = live?.errorMessage ?? view?.job?.errorMessage;

  if (loadError) {
    return (
      <Card>
        <CardContent className="flex flex-col items-start gap-3">
          <p role="alert" className="text-sm text-destructive">{loadError}</p>
          <Button variant="outline" onClick={onStartOver}>Start a new import</Button>
        </CardContent>
      </Card>
    );
  }
  if (!view) return <Skeleton className="h-72" />;

  if (status === "FAILED") {
    return (
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2"><AlertTriangle className="size-5 text-destructive" aria-hidden /> We couldn&apos;t read this file</CardTitle>
          <CardDescription>{errorMessage ?? "Recognition failed."}</CardDescription>
        </CardHeader>
        <CardContent className="flex gap-2">
          <Button
            disabled={retrying || !jobId}
            onClick={async () => {
              setRetrying(true);
              try {
                await apiFetch(`/api/jobs/${encodeURIComponent(jobId!)}/retry`, { method: "POST" });
                refresh();
                await load();
              } catch (err) {
                setLoadError(err instanceof ApiClientError ? err.message : "Retry failed.");
              } finally {
                setRetrying(false);
              }
            }}
          >
            <RotateCcw /> Try again
          </Button>
          <Button variant="outline" onClick={onStartOver}>Upload different files</Button>
        </CardContent>
      </Card>
    );
  }

  const ready = status === "COMPLETED" && view.pages.length > 0 && view.pages.every((p) => p.ocr);
  if (!ready) {
    return (
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2"><Loader2 className="size-5 animate-spin" aria-hidden /> {view.sheet.title}</CardTitle>
          <CardDescription>
            {status === "COMPLETED" ? "Loading results…" : status === "PENDING" || !status ? "Waiting for a worker to pick this up…" : stageLabel(progress)}
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-2" aria-live="polite">
          <div className="flex justify-between text-sm">
            <span>{view.originals.length} file{view.originals.length === 1 ? "" : "s"} uploaded</span>
            <span className="tabular-nums text-muted-foreground">{progress}%</span>
          </div>
          <Progress value={progress} aria-label="Recognition progress" />
          <p className="text-xs text-muted-foreground">You can leave this page; the import keeps running and stays on your Chord Sheets list.</p>
        </CardContent>
      </Card>
    );
  }

  return <ImportReview view={view} />;
}
