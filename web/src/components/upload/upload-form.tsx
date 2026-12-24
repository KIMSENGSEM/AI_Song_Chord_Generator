"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { FileAudio, Loader2, RefreshCw, Upload, X } from "lucide-react";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Progress } from "@/components/ui/progress";
import { JobStatusPanel } from "@/components/jobs/job-status";
import { useJobStatus } from "@/hooks/use-job-status";
import { ApiClientError, apiFetch } from "@/lib/client-api";
import { AUDIO_ACCEPT, SNIFF_BYTES, checkAudioFile } from "@/lib/upload/audio-format";

type Phase = "idle" | "uploading" | "queued";
type Created = { songId: string; jobId: string };

function formatSize(bytes: number) {
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function formatDuration(sec: number) {
  if (!Number.isFinite(sec)) return null;
  const m = Math.floor(sec / 60);
  const s = Math.round(sec % 60);
  return `${m}:${String(s).padStart(2, "0")}`;
}

function titleFromFilename(name: string) {
  return name.replace(/\.[^.]+$/, "").replace(/_+/g, " ").trim().slice(0, 200);
}

/** XHR so the browser reports real upload progress (fetch cannot). */
function xhrSend(
  method: "POST" | "PUT",
  url: string,
  body: Blob,
  headers: Record<string, string>,
  onProgress: (pct: number) => void,
  xhrRef: { current: XMLHttpRequest | null },
): Promise<{ status: number; text: string }> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhrRef.current = xhr;
    xhr.open(method, url);
    for (const [k, v] of Object.entries(headers)) xhr.setRequestHeader(k, v);
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) onProgress(Math.round((e.loaded / e.total) * 100));
    };
    xhr.onload = () => resolve({ status: xhr.status, text: xhr.responseText });
    xhr.onerror = () => reject(new ApiClientError(0, "network", "The upload failed because of a network problem."));
    xhr.onabort = () => reject(new ApiClientError(0, "aborted", "Upload cancelled."));
    xhr.send(body);
  });
}

function errorFromXhr(status: number, text: string): ApiClientError {
  try {
    const body = JSON.parse(text) as { error?: { code?: string; message?: string } };
    if (body.error?.message) return new ApiClientError(status, body.error.code ?? "error", body.error.message);
  } catch {
    // not JSON
  }
  if (status === 413) return new ApiClientError(status, "too_large", "The file is too large for the server.");
  if (status === 401) return new ApiClientError(status, "unauthorized", "Your session has ended. Sign in again.");
  return new ApiClientError(status, "http_error", `Upload failed (${status}).`);
}

export function UploadForm({ maxMb, preferDirect }: { maxMb: number; preferDirect: boolean }) {
  const [file, setFile] = useState<File | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [duration, setDuration] = useState<number | null>(null);
  const [title, setTitle] = useState("");
  const [artist, setArtist] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [phase, setPhase] = useState<Phase>("idle");
  const [uploadPct, setUploadPct] = useState(0);
  const [created, setCreated] = useState<Created | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const xhrRef = useRef<XMLHttpRequest | null>(null);
  const { jobs, refresh } = useJobStatus(created?.jobId);
  const job = created ? jobs[created.jobId] : undefined;

  useEffect(() => () => {
    if (previewUrl) URL.revokeObjectURL(previewUrl);
  }, [previewUrl]);

  const pick = async (f: File | undefined | null) => {
    if (!f) return;
    setError(null);
    const head = new Uint8Array(await f.slice(0, SNIFF_BYTES).arrayBuffer());
    const check = checkAudioFile({ filename: f.name, size: f.size, head, maxBytes: maxMb * 1024 * 1024 });
    if (!check.ok) {
      setError(check.message);
      return;
    }
    setFile(f);
    setDuration(null);
    setPreviewUrl(URL.createObjectURL(f));
    setTitle((t) => (t && file && t !== titleFromFilename(file.name) ? t : titleFromFilename(f.name)));
  };

  const clear = () => {
    setFile(null);
    setPreviewUrl(null);
    setDuration(null);
    setTitle("");
    setError(null);
    if (inputRef.current) inputRef.current.value = "";
  };

  const uploadDirect = async (f: File) => {
    const qs = new URLSearchParams({ filename: f.name });
    if (title.trim()) qs.set("title", title.trim());
    if (artist.trim()) qs.set("artist", artist.trim());
    const res = await xhrSend("POST", `/api/uploads?${qs}`, f, { "Content-Type": f.type || "application/octet-stream" }, setUploadPct, xhrRef);
    if (res.status !== 201) throw errorFromXhr(res.status, res.text);
    return JSON.parse(res.text) as Created;
  };

  /** S3 / Vercel Blob: presign → PUT straight to storage → complete. Falls back to the app route when unavailable. */
  const uploadPresigned = async (f: File): Promise<Created> => {
    let presigned: { uploadUrl: string; uploadToken: string; headers: Record<string, string> };
    try {
      presigned = await apiFetch("/api/uploads/presign", {
        method: "POST",
        json: { filename: f.name, size: f.size, title: title.trim() || undefined, artist: artist.trim() || undefined },
      });
    } catch (err) {
      if (err instanceof ApiClientError && err.code === "presign_unavailable") return uploadDirect(f);
      throw err;
    }
    const put = await xhrSend("PUT", presigned.uploadUrl, f, presigned.headers, setUploadPct, xhrRef);
    if (put.status < 200 || put.status >= 300) throw new ApiClientError(put.status, "storage", "The storage service rejected the upload.");
    return apiFetch<Created>("/api/uploads/complete", { method: "POST", json: { uploadToken: presigned.uploadToken } });
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!file) return setError("Choose an audio file first.");
    if (!title.trim()) return setError("Enter a title.");
    setError(null);
    setPhase("uploading");
    setUploadPct(0);
    try {
      const result = preferDirect ? await uploadPresigned(file) : await uploadDirect(file);
      setCreated(result);
      setPhase("queued");
    } catch (err) {
      setPhase("idle");
      setError(err instanceof Error ? err.message : "The upload failed.");
    } finally {
      xhrRef.current = null;
    }
  };

  const startOver = () => {
    clear();
    setArtist("");
    setCreated(null);
    setPhase("idle");
    setUploadPct(0);
  };

  if (phase === "queued" && created) {
    return (
      <Card>
        <CardHeader>
          <CardTitle>Uploaded: {title}</CardTitle>
          <CardDescription>The audio is stored. Analysis runs in the background — you can leave this page.</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <JobStatusPanel job={job} label="Chord analysis" onRetried={refresh} />
          <div className="flex flex-wrap gap-2">
            <Link href={`/songs/${created.songId}`} className={buttonVariants({ variant: job?.status === "COMPLETED" ? "default" : "outline" })}>
              Open song
            </Link>
            <Button variant="ghost" onClick={startOver}>
              <Upload aria-hidden /> Upload another
            </Button>
          </div>
        </CardContent>
      </Card>
    );
  }

  const uploading = phase === "uploading";
  return (
    <form onSubmit={submit} className="flex flex-col gap-6" noValidate>
      {!file ? (
        <label
          htmlFor="audio-file"
          onDragOver={(e) => {
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragging(false);
            void pick(e.dataTransfer.files?.[0]);
          }}
          className={`flex cursor-pointer flex-col items-center gap-3 rounded-xl border-2 border-dashed px-6 py-14 text-center transition-colors focus-within:ring-3 focus-within:ring-ring/50 ${
            dragging ? "border-primary bg-primary/5" : "border-border hover:bg-muted/50"
          }`}
        >
          <span className="flex size-12 items-center justify-center rounded-full bg-accent text-accent-foreground">
            <Upload className="size-6" aria-hidden />
          </span>
          <span className="font-medium">Drag an audio file here, or click to browse</span>
          <span className="text-sm text-muted-foreground">MP3, WAV, M4A, FLAC or AAC · up to {maxMb} MB</span>
          <input
            ref={inputRef}
            id="audio-file"
            type="file"
            accept={AUDIO_ACCEPT}
            className="sr-only"
            onChange={(e) => void pick(e.target.files?.[0])}
          />
        </label>
      ) : (
        <Card>
          <CardContent className="flex flex-col gap-4">
            <div className="flex items-start gap-3">
              <span className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-accent text-accent-foreground">
                <FileAudio className="size-5" aria-hidden />
              </span>
              <div className="min-w-0 flex-1">
                <p className="truncate font-medium">{file.name}</p>
                <p className="text-sm text-muted-foreground">
                  {formatSize(file.size)}
                  {duration !== null && formatDuration(duration) ? ` · ${formatDuration(duration)}` : ""}
                </p>
              </div>
              {!uploading && (
                <div className="flex gap-1">
                  <Button type="button" variant="ghost" size="sm" onClick={() => inputRef.current?.click()}>
                    <RefreshCw aria-hidden /> Replace
                  </Button>
                  <Button type="button" variant="ghost" size="icon-sm" onClick={clear} aria-label="Remove file">
                    <X aria-hidden />
                  </Button>
                </div>
              )}
              <input
                ref={inputRef}
                type="file"
                accept={AUDIO_ACCEPT}
                className="sr-only"
                tabIndex={-1}
                aria-hidden
                onChange={(e) => void pick(e.target.files?.[0])}
              />
            </div>
            {previewUrl && (
              <audio
                controls
                preload="metadata"
                src={previewUrl}
                className="w-full"
                onLoadedMetadata={(e) => setDuration(e.currentTarget.duration)}
              >
                Your browser cannot play this file, but it can still be uploaded.
              </audio>
            )}
          </CardContent>
        </Card>
      )}

      <div className="grid gap-4 sm:grid-cols-2">
        <div className="flex flex-col gap-2">
          <Label htmlFor="song-title">Title</Label>
          <Input id="song-title" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} required disabled={uploading} />
        </div>
        <div className="flex flex-col gap-2">
          <Label htmlFor="song-artist">Artist (optional)</Label>
          <Input id="song-artist" value={artist} onChange={(e) => setArtist(e.target.value)} maxLength={200} disabled={uploading} />
        </div>
      </div>

      {error && (
        <p className="rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive" role="alert">
          {error}
        </p>
      )}

      {uploading && (
        <div className="flex flex-col gap-2" role="status" aria-live="polite">
          <div className="flex justify-between text-sm">
            <span>{uploadPct < 100 ? "Uploading…" : "Checking the file…"}</span>
            <span className="tabular-nums text-muted-foreground">{uploadPct}%</span>
          </div>
          <Progress value={uploadPct} aria-label="Upload progress" />
        </div>
      )}

      <div className="flex gap-2">
        <Button type="submit" size="lg" disabled={!file || uploading}>
          {uploading ? <Loader2 className="animate-spin" aria-hidden /> : <Upload aria-hidden />}
          Upload and analyze
        </Button>
        {uploading && (
          <Button type="button" variant="outline" size="lg" onClick={() => xhrRef.current?.abort()}>
            Cancel
          </Button>
        )}
      </div>
    </form>
  );
}
