"use client";

import { useCallback, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { FileAudio } from "lucide-react";
import { NeedsSession, useMainButton, useMiniApp } from "./mini-app-shell";

const ACCEPT = "audio/*,.mp3,.m4a,.aac,.wav,.ogg,.opus,.flac,.webm";

type Phase = { kind: "idle" } | { kind: "uploading"; pct: number } | { kind: "error"; message: string };

/** File picker + XHR upload with progress (fetch has no upload progress) to /api/telegram/miniapp/upload. */
export function UploadForm() {
  const router = useRouter();
  const { status, webApp } = useMiniApp();
  const inputRef = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [phase, setPhase] = useState<Phase>({ kind: "idle" });
  const busy = phase.kind === "uploading";

  const upload = useCallback(() => {
    if (!file || busy) return;
    const form = new FormData();
    form.append("file", file);
    const xhr = new XMLHttpRequest();
    xhr.open("POST", "/api/telegram/miniapp/upload");
    xhr.withCredentials = true;
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) setPhase({ kind: "uploading", pct: Math.round((e.loaded / e.total) * 100) });
    };
    xhr.onload = () => {
      let body: { songId?: string; error?: { message?: string } } = {};
      try {
        body = JSON.parse(xhr.responseText);
      } catch {}
      if (xhr.status === 201 && body.songId) {
        webApp?.HapticFeedback?.notificationOccurred("success");
        router.replace(`/tg/songs/${body.songId}`);
      } else {
        webApp?.HapticFeedback?.notificationOccurred("error");
        setPhase({ kind: "error", message: body.error?.message ?? `Upload failed (${xhr.status})` });
      }
    };
    xhr.onerror = () => setPhase({ kind: "error", message: "Network error. Check your connection and try again." });
    setPhase({ kind: "uploading", pct: 0 });
    xhr.send(form);
  }, [file, busy, router, webApp]);

  const inTelegram = useMainButton({ text: busy ? "Uploading…" : "Upload and analyze", visible: Boolean(file), busy, onClick: upload });

  if (status !== "signed_in" && status !== "outside_telegram") return <NeedsSession />;

  return (
    <div className="flex flex-col gap-4">
      <button
        type="button"
        onClick={() => inputRef.current?.click()}
        disabled={busy}
        className="flex flex-col items-center gap-2 rounded-xl border-2 border-dashed border-border bg-card px-4 py-10 text-center active:bg-muted disabled:opacity-60"
      >
        <FileAudio className="size-8 text-primary" aria-hidden />
        <span className="font-medium">{file ? file.name : "Choose an audio file"}</span>
        <span className="text-sm text-muted-foreground">
          {file ? `${(file.size / (1024 * 1024)).toFixed(1)} MB · tap to change` : "MP3, M4A, WAV, OGG, FLAC"}
        </span>
      </button>
      <input
        ref={inputRef}
        type="file"
        accept={ACCEPT}
        className="sr-only"
        onChange={(e) => {
          setFile(e.target.files?.[0] ?? null);
          setPhase({ kind: "idle" });
        }}
      />

      {phase.kind === "uploading" && (
        <div className="flex flex-col gap-1" role="status">
          <div className="h-2 overflow-hidden rounded-full bg-muted">
            <div className="h-full bg-primary transition-[width]" style={{ width: `${phase.pct}%` }} />
          </div>
          <p className="text-sm text-muted-foreground">Uploading… {phase.pct}%</p>
        </div>
      )}
      {phase.kind === "error" && (
        <p className="text-sm text-destructive" role="alert">
          {phase.message}
        </p>
      )}

      {!inTelegram && file && (
        <button
          type="button"
          onClick={upload}
          disabled={busy}
          className="rounded-xl bg-primary px-4 py-3 font-medium text-primary-foreground disabled:opacity-60"
        >
          {busy ? "Uploading…" : "Upload and analyze"}
        </button>
      )}
      <p className="px-1 text-xs text-muted-foreground">
        Only upload recordings you have the right to use. Files are stored privately in your account.
      </p>
    </div>
  );
}
