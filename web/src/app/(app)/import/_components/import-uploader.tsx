"use client";

import { useEffect, useRef, useState } from "react";
import { FileText, ImagePlus, Loader2, RefreshCw, ScanText, Upload, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Progress } from "@/components/ui/progress";
import { ACCEPT_ATTR, IMPORT_LIMITS } from "@/lib/ocr/sniff";

interface Picked {
  id: string;
  file: File;
  kind: "image" | "pdf";
  preview?: string;
}

const MB = 1024 * 1024;
const kindOf = (f: File): Picked["kind"] | null => {
  const name = f.name.toLowerCase();
  if (f.type === "application/pdf" || name.endsWith(".pdf")) return "pdf";
  if (["image/jpeg", "image/png", "image/webp"].includes(f.type) || /\.(jpe?g|png|webp)$/.test(name)) return "image";
  return null;
};
const fmtSize = (n: number) => (n >= MB ? `${(n / MB).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

/** Client-side checks mirror the server's (which also sniffs magic bytes); the server is authoritative. */
function check(files: Picked[]): string | null {
  const pdfs = files.filter((f) => f.kind === "pdf");
  if (pdfs.length && files.length > 1) return "Upload one PDF on its own, or up to 10 images.";
  if (files.length > IMPORT_LIMITS.maxImages) return `Upload at most ${IMPORT_LIMITS.maxImages} images at a time.`;
  for (const f of files) {
    const limit = f.kind === "pdf" ? IMPORT_LIMITS.maxPdfBytes : IMPORT_LIMITS.maxImageBytes;
    if (f.file.size > limit) return `"${f.file.name}" is larger than ${limit / MB} MB.`;
    if (f.file.size === 0) return `"${f.file.name}" is empty.`;
  }
  return null;
}

export function ImportUploader({ onCreated }: { onCreated: (sheetId: string) => void }) {
  const [files, setFiles] = useState<Picked[]>([]);
  const [title, setTitle] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [uploadPct, setUploadPct] = useState<number | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const replaceRef = useRef<HTMLInputElement>(null);
  const replaceTarget = useRef<string | null>(null);
  const xhrRef = useRef<XMLHttpRequest | null>(null);
  const filesRef = useRef(files);
  useEffect(() => {
    filesRef.current = files;
  });
  // Revoke preview URLs on unmount.
  useEffect(() => () => filesRef.current.forEach((f) => f.preview && URL.revokeObjectURL(f.preview)), []);

  const toPicked = (list: FileList | File[]): { picked: Picked[]; rejected: string[] } => {
    const picked: Picked[] = [];
    const rejected: string[] = [];
    for (const file of Array.from(list)) {
      const kind = kindOf(file);
      if (!kind) {
        rejected.push(file.name);
        continue;
      }
      picked.push({ id: crypto.randomUUID(), file, kind, preview: kind === "image" ? URL.createObjectURL(file) : undefined });
    }
    return { picked, rejected };
  };

  const add = (list: FileList | File[]) => {
    const { picked, rejected } = toPicked(list);
    // A PDF replaces everything; images replace a previously chosen PDF.
    const next = picked.some((p) => p.kind === "pdf")
      ? picked.filter((p) => p.kind === "pdf").slice(-1)
      : [...files.filter((f) => f.kind === "image"), ...picked];
    for (const f of files) if (!next.includes(f) && f.preview) URL.revokeObjectURL(f.preview);
    setFiles(next);
    setError(rejected.length ? `Not supported: ${rejected.join(", ")}. Use JPG, PNG, WEBP or PDF.` : check(next));
  };

  const remove = (id: string) => {
    const f = files.find((x) => x.id === id);
    if (f?.preview) URL.revokeObjectURL(f.preview);
    const next = files.filter((x) => x.id !== id);
    setFiles(next);
    setError(check(next));
  };

  const replace = (list: FileList | null) => {
    const target = replaceTarget.current;
    replaceTarget.current = null;
    if (!list?.length || !target) return;
    const { picked, rejected } = toPicked([list[0]]);
    if (rejected.length) return setError(`Not supported: ${rejected[0]}. Use JPG, PNG, WEBP or PDF.`);
    const next = files.map((f) => {
      if (f.id !== target) return f;
      if (f.preview) URL.revokeObjectURL(f.preview);
      return picked[0];
    });
    setFiles(next);
    setError(check(next));
  };

  const submit = () => {
    const problem = check(files) ?? (files.length === 0 ? "Choose at least one image or a PDF." : null);
    if (problem) return setError(problem);
    const form = new FormData();
    for (const f of files) form.append("files", f.file, f.file.name);
    if (title.trim()) form.append("title", title.trim());
    const xhr = new XMLHttpRequest();
    xhrRef.current = xhr;
    setError(null);
    setUploadPct(0);
    xhr.upload.onprogress = (e) => e.lengthComputable && setUploadPct(Math.round((e.loaded / e.total) * 100));
    xhr.onerror = () => {
      setUploadPct(null);
      setError("Upload failed. Check your connection and try again.");
    };
    xhr.onabort = () => setUploadPct(null);
    xhr.onload = () => {
      xhrRef.current = null;
      let body: { chordSheetId?: string; error?: { message?: string } } = {};
      try {
        body = JSON.parse(xhr.responseText);
      } catch {
        // non-JSON error page
      }
      if (xhr.status === 201 && body.chordSheetId) return onCreated(body.chordSheetId);
      setUploadPct(null);
      setError(body.error?.message ?? (xhr.status === 401 ? "Your session has ended. Sign in again." : `Upload failed (${xhr.status}).`));
    };
    xhr.open("POST", "/api/imports");
    xhr.send(form);
  };

  const uploading = uploadPct !== null;
  return (
    <Card>
      <CardContent className="flex flex-col gap-5">
        <div
          role="button"
          tabIndex={0}
          aria-label="Choose images or a PDF to import"
          onClick={() => !uploading && inputRef.current?.click()}
          onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && !uploading && (e.preventDefault(), inputRef.current?.click())}
          onDragOver={(e) => {
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragging(false);
            if (!uploading && e.dataTransfer.files.length) add(e.dataTransfer.files);
          }}
          className={`flex cursor-pointer flex-col items-center gap-3 rounded-xl border-2 border-dashed px-6 py-10 text-center transition-colors outline-none focus-visible:ring-3 focus-visible:ring-ring/50 ${
            dragging ? "border-primary bg-accent" : "border-border hover:bg-muted/50"
          }`}
        >
          <ScanText className="size-8 text-muted-foreground" aria-hidden />
          <div>
            <p className="font-medium">Drop images or a PDF here, or click to browse</p>
            <p className="mt-1 text-sm text-muted-foreground">
              Up to {IMPORT_LIMITS.maxImages} JPG, PNG or WEBP images ({IMPORT_LIMITS.maxImageBytes / MB} MB each), or one PDF up to{" "}
              {IMPORT_LIMITS.maxPdfBytes / MB} MB and {IMPORT_LIMITS.maxPdfPages} pages. Scanned PDFs work too.
            </p>
          </div>
          <input
            ref={inputRef}
            type="file"
            multiple
            accept={ACCEPT_ATTR}
            className="hidden"
            onChange={(e) => {
              if (e.target.files?.length) add(e.target.files);
              e.target.value = "";
            }}
          />
          <input ref={replaceRef} type="file" accept={ACCEPT_ATTR} className="hidden" onChange={(e) => (replace(e.target.files), (e.target.value = ""))} />
        </div>

        {files.length > 0 && (
          <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3" aria-label="Files to import">
            {files.map((f, i) => (
              <li key={f.id} className="flex items-center gap-3 rounded-lg border p-2">
                {f.preview ? (
                  // eslint-disable-next-line @next/next/no-img-element -- local object URL preview
                  <img src={f.preview} alt={`Preview of ${f.file.name}`} className="size-16 shrink-0 rounded object-cover" />
                ) : (
                  <span className="flex size-16 shrink-0 items-center justify-center rounded bg-muted">
                    <FileText className="size-6 text-muted-foreground" aria-hidden />
                  </span>
                )}
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium">{f.kind === "image" ? `${i + 1}. ` : ""}{f.file.name}</p>
                  <p className="text-xs text-muted-foreground">{f.kind === "pdf" ? "PDF" : "Image"} · {fmtSize(f.file.size)}</p>
                </div>
                <div className="flex shrink-0 gap-1">
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    disabled={uploading}
                    aria-label={`Replace ${f.file.name}`}
                    onClick={() => {
                      replaceTarget.current = f.id;
                      replaceRef.current?.click();
                    }}
                  >
                    <RefreshCw />
                  </Button>
                  <Button variant="ghost" size="icon-sm" disabled={uploading} aria-label={`Remove ${f.file.name}`} onClick={() => remove(f.id)}>
                    <X />
                  </Button>
                </div>
              </li>
            ))}
            {files.every((f) => f.kind === "image") && files.length < IMPORT_LIMITS.maxImages && (
              <li>
                <button
                  type="button"
                  disabled={uploading}
                  onClick={() => inputRef.current?.click()}
                  className="flex h-full min-h-20 w-full items-center justify-center gap-2 rounded-lg border border-dashed text-sm text-muted-foreground hover:bg-muted/50"
                >
                  <ImagePlus className="size-4" aria-hidden /> Add page
                </button>
              </li>
            )}
          </ul>
        )}

        <div className="flex flex-col gap-2 sm:max-w-sm">
          <Label htmlFor="import-title">Title (optional)</Label>
          <Input id="import-title" value={title} maxLength={200} disabled={uploading} placeholder="We'll try to read it from the sheet" onChange={(e) => setTitle(e.target.value)} />
        </div>

        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        {uploading && (
          <div className="flex flex-col gap-2" aria-live="polite">
            <div className="flex justify-between text-sm">
              <span>Uploading…</span>
              <span className="tabular-nums text-muted-foreground">{uploadPct}%</span>
            </div>
            <Progress value={uploadPct} aria-label="Upload progress" />
          </div>
        )}
        <div className="flex gap-2">
          <Button size="lg" onClick={submit} disabled={uploading || files.length === 0 || Boolean(check(files))}>
            {uploading ? <Loader2 className="animate-spin" /> : <Upload />} Upload and read chords
          </Button>
          {uploading && (
            <Button size="lg" variant="outline" onClick={() => xhrRef.current?.abort()}>
              Cancel
            </Button>
          )}
        </div>
      </CardContent>
    </Card>
  );
}
