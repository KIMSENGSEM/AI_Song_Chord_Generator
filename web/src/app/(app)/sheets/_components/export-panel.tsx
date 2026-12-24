"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { Download, FileImage, FileText, Loader2, RotateCw } from "lucide-react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { useJobStatus } from "@/hooks/use-job-status";
import { apiFetch } from "@/lib/client-api";

type Kind = "CHORD_ONLY" | "NOTATION" | "ORIGINAL_IMAGE";
type Orientation = "PORTRAIT" | "LANDSCAPE";

interface ExportItem {
  id: string;
  kind: Kind;
  format: "PDF" | "PNG";
  orientation: Orientation;
  pageNumber: number | null;
  pageCount: number;
  sizeBytes: number;
  sheetVersion: number;
  createdAt: string;
}

interface Requested {
  jobId: string;
  label: string;
}

const KIND_LABEL: Record<Kind, string> = { CHORD_ONLY: "Chord chart", NOTATION: "Notation", ORIGINAL_IMAGE: "Original images" };
const timeFmt = new Intl.DateTimeFormat("en", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

function size(bytes: number) {
  return bytes > 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

/**
 * Export menu: queues PDF/PNG jobs, shows live status (useJobStatus) and lists finished files.
 * `ensureSaved` flushes pending edits first so the export matches what the user sees.
 */
export function ExportPanel({
  sheetId,
  orientation,
  hasImages,
  ensureSaved,
}: {
  sheetId: string;
  orientation: Orientation;
  hasImages: boolean;
  ensureSaved: () => Promise<boolean>;
}) {
  const [requested, setRequested] = useState<Requested[]>([]);
  const [items, setItems] = useState<ExportItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const reduce = useReducedMotion();

  const load = useCallback(async () => {
    try {
      const res = await apiFetch<{ items: ExportItem[] }>(`/api/sheets/${sheetId}/exports`, { cache: "no-store" });
      setItems(res.items);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load exports.");
    }
  }, [sheetId]);

  useEffect(() => {
    // Initial fetch of the export list (external data); setState happens after the await.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  const jobIds = useMemo(() => requested.map((r) => r.jobId), [requested]);
  const { jobs } = useJobStatus(jobIds, {
    onUpdate: (job) => {
      if (job.status === "COMPLETED") void load();
    },
  });

  const start = async (key: string, label: string, body: Record<string, unknown>) => {
    setBusy(key);
    setError(null);
    try {
      if (!(await ensureSaved())) throw new Error("Save your changes before exporting.");
      const { jobId } = await apiFetch<{ jobId: string }>(`/api/sheets/${sheetId}/exports`, {
        method: "POST",
        json: { orientation, ...body },
      });
      setRequested((r) => [{ jobId, label }, ...r].slice(0, 8));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not start the export.");
    } finally {
      setBusy(null);
    }
  };

  const actions: { key: string; label: string; icon: typeof FileText; body: Record<string, unknown>; show: boolean }[] = [
    { key: "pdf-chords", label: "Chord chart PDF", icon: FileText, body: { format: "PDF", kind: "CHORD_ONLY" }, show: true },
    { key: "pdf-notation", label: "Notation PDF", icon: FileText, body: { format: "PDF", kind: "NOTATION" }, show: true },
    { key: "pdf-original", label: "Original image PDF", icon: FileImage, body: { format: "PDF", kind: "ORIGINAL_IMAGE" }, show: hasImages },
    { key: "png-chords", label: "Chord chart PNG", icon: FileImage, body: { format: "PNG", kind: "CHORD_ONLY", dpi: 300 }, show: true },
    { key: "png-notation", label: "Notation PNG", icon: FileImage, body: { format: "PNG", kind: "NOTATION", dpi: 300 }, show: true },
  ];

  return (
    <section aria-labelledby="export-heading" className="flex flex-col gap-3">
      <div className="flex items-center justify-between">
        <h2 id="export-heading" className="text-sm font-semibold">
          Export
        </h2>
        <Button variant="ghost" size="icon-xs" onClick={() => void load()} aria-label="Refresh export list">
          <RotateCw aria-hidden />
        </Button>
      </div>
      <div className="grid grid-cols-2 gap-2">
        {actions
          .filter((a) => a.show)
          .map((a) => (
            <Button key={a.key} variant="outline" size="sm" className="justify-start" disabled={busy !== null} onClick={() => void start(a.key, a.label, a.body)}>
              {busy === a.key ? <Loader2 className="animate-spin" aria-hidden /> : <a.icon aria-hidden />}
              {a.label}
            </Button>
          ))}
      </div>
      <p className="text-xs text-muted-foreground">A4, {orientation === "LANDSCAPE" ? "landscape" : "portrait"}. PNG pages are 300 dpi.</p>
      {error && (
        <p className="text-sm text-destructive" role="alert">
          {error}
        </p>
      )}

      <ul className="flex flex-col gap-2" aria-live="polite">
        <AnimatePresence initial={false}>
          {requested.map((r) => {
            const job = jobs[r.jobId];
            if (job?.status === "COMPLETED") return null;
            return (
              <motion.li
                key={r.jobId}
                initial={reduce ? false : { opacity: 0, height: 0 }}
                animate={{ opacity: 1, height: "auto" }}
                exit={reduce ? undefined : { opacity: 0, height: 0 }}
                className="flex flex-col gap-1.5 rounded-md border p-2 text-sm"
              >
                <div className="flex justify-between gap-2">
                  <span>{r.label}</span>
                  <span className="text-muted-foreground tabular-nums">
                    {job?.status === "FAILED" ? "Failed" : job ? `${job.progress}%` : "Queued"}
                  </span>
                </div>
                {job?.status === "FAILED" ? (
                  <p className="text-xs text-destructive">{job.errorMessage ?? "The export failed."}</p>
                ) : (
                  <Progress value={job?.progress ?? 0} aria-label={`${r.label} progress`} />
                )}
              </motion.li>
            );
          })}
        </AnimatePresence>
      </ul>

      <div className="flex flex-col gap-1">
        <h3 className="text-xs font-medium text-muted-foreground">Recent files</h3>
        {items === null ? (
          <p className="text-xs text-muted-foreground">Loading…</p>
        ) : items.length === 0 ? (
          <p className="text-xs text-muted-foreground">No exports yet.</p>
        ) : (
          <ul className="divide-y text-sm">
            {items.map((it) => (
              <li key={it.id} className="flex items-center gap-2 py-1.5">
                <span className="min-w-0 flex-1 truncate">
                  {KIND_LABEL[it.kind]} {it.format}
                  {it.format === "PNG" && it.pageNumber ? ` · page ${it.pageNumber}/${it.pageCount}` : ` · ${it.pageCount} p.`}
                  <span className="text-muted-foreground"> · v{it.sheetVersion} · {size(it.sizeBytes)} · {timeFmt.format(new Date(it.createdAt))}</span>
                </span>
                <a
                  href={`/api/exports/${it.id}/download`}
                  className="inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline"
                  aria-label={`Download ${KIND_LABEL[it.kind]} ${it.format}`}
                >
                  <Download className="size-3.5" aria-hidden /> Download
                </a>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
