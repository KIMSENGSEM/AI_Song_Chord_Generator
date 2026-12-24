"use client";

import { useMemo, useRef, useState } from "react";
import Link from "next/link";
import { AlertTriangle, Check, FileMusic, Loader2, MousePointerClick, Plus, Trash2, Wand2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { apiFetch, ApiClientError } from "@/lib/client-api";
import { parseChordToken } from "@/lib/ocr/chords";
import { recognitionToSheet } from "@/lib/ocr/to-sheet";
import { LOW_CONFIDENCE, type BBox, type RecognitionPage, type RecognizedChord } from "@/lib/ocr/types";
import type { ImportViewDto } from "./types";

interface EditableChord {
  id: string;
  symbol: string;
  bbox: BBox;
  confidence: number;
  edited?: boolean;
}

interface PageState {
  pageNumber: number;
  url: string;
  width: number;
  height: number;
  base: RecognitionPage;
  chords: EditableChord[];
}

const normalize = (symbol: string) => (symbol.trim() === "%" ? "%" : parseChordToken(symbol.trim())?.normalized ?? null);
const pct = (v: number, of: number) => `${(v / of) * 100}%`;

function toRecognized(c: EditableChord): RecognizedChord | null {
  const normalized = normalize(c.symbol);
  return normalized ? { id: c.id, symbol: c.symbol, normalized, bbox: c.bbox, confidence: c.confidence, ...(c.edited ? { edited: true } : {}) } : null;
}

export function ImportReview({ view }: { view: ImportViewDto }) {
  const first = view.pages[0]?.ocr;
  const [title, setTitle] = useState(view.sheet.title || first?.title || "");
  const [artist, setArtist] = useState(view.sheet.artist ?? first?.artist ?? "");
  const [pages, setPages] = useState<PageState[]>(() =>
    view.pages.map((p) => ({
      pageNumber: p.pageNumber,
      url: p.url,
      width: p.ocr!.page.width,
      height: p.ocr!.page.height,
      base: p.ocr!.page,
      chords: p.ocr!.page.chords.map((c) => ({ id: c.id, symbol: c.normalized === "%" ? "%" : c.symbol, bbox: c.bbox, confidence: c.confidence, edited: c.edited })),
    })),
  );
  const [pageIdx, setPageIdx] = useState(0);
  const [selected, setSelected] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [isNew, setIsNew] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saved, setSaved] = useState<{ href: string; chords: number } | null>(null);
  const [version, setVersion] = useState(view.sheet.version);
  const inputRef = useRef<HTMLInputElement>(null);
  const page = pages[pageIdx];
  const warnings = first?.warnings ?? [];
  const meta = first?.meta;

  const selectedChord = page?.chords.find((c) => c.id === selected) ?? null;
  const invalidCount = pages.reduce((n, p) => n + p.chords.filter((c) => !normalize(c.symbol)).length, 0);
  const lowCount = pages.reduce((n, p) => n + p.chords.filter((c) => !c.edited && c.confidence < LOW_CONFIDENCE).length, 0);

  const preview = useMemo(() => {
    try {
      return recognitionToSheet(
        { meta, pages: pages.map((p) => ({ ...p.base, chords: p.chords.map(toRecognized).filter((c): c is RecognizedChord => c !== null) })) },
        { title: title || "Untitled", artist },
      );
    } catch {
      return null;
    }
  }, [pages, title, artist, meta]);

  const updatePage = (fn: (p: PageState) => PageState) => setPages((all) => all.map((p, i) => (i === pageIdx ? fn(p) : p)));
  const select = (c: EditableChord | null, fresh = false) => {
    setSelected(c?.id ?? null);
    setDraft(c?.symbol ?? "");
    setIsNew(fresh);
    setSaved(null);
    if (c) requestAnimationFrame(() => inputRef.current?.focus());
  };
  const commit = () => {
    if (!selectedChord) return;
    const text = draft.trim();
    if (!text) return remove();
    if (!normalize(text)) return; // keep editing; error is shown
    updatePage((p) => ({ ...p, chords: p.chords.map((c) => (c.id === selectedChord.id ? { ...c, symbol: text, edited: true, confidence: 1 } : c)) }));
    select(null);
  };
  const cancel = () => {
    if (isNew && selectedChord) updatePage((p) => ({ ...p, chords: p.chords.filter((c) => c.id !== selectedChord.id) }));
    select(null);
  };
  const remove = () => {
    if (!selectedChord) return;
    updatePage((p) => ({ ...p, chords: p.chords.filter((c) => c.id !== selectedChord.id) }));
    select(null);
  };

  const addAt = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!page || e.target !== e.currentTarget.querySelector("img")) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const x = ((e.clientX - rect.left) / rect.width) * page.width;
    const y = ((e.clientY - rect.top) / rect.height) * page.height;
    const hs = page.chords.map((c) => c.bbox.y1 - c.bbox.y0).sort((a, b) => a - b);
    const h = hs.length ? hs[hs.length >> 1] : Math.round(page.height * 0.02);
    const w = Math.round(h * 1.4);
    const chord: EditableChord = {
      id: `u${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`,
      symbol: "",
      bbox: { x0: Math.max(0, x - w / 2), y0: Math.max(0, y - h / 2), x1: Math.min(page.width, x + w / 2), y1: Math.min(page.height, y + h / 2) },
      confidence: 1,
      edited: true,
    };
    if (selectedChord && isNew && !draft.trim()) {
      updatePage((p) => ({ ...p, chords: [...p.chords.filter((c) => c.id !== selectedChord.id), chord] }));
    } else {
      updatePage((p) => ({ ...p, chords: [...p.chords, chord] }));
    }
    select(chord, true);
  };

  const convert = async () => {
    setSaving(true);
    setSaveError(null);
    try {
      const res = await apiFetch<{ href: string; chords: number; version: number }>(`/api/imports/${encodeURIComponent(view.sheet.id)}`, {
        method: "PUT",
        json: {
          title: title.trim() || "Imported sheet",
          artist: artist.trim() || undefined,
          version,
          pages: pages.map((p) => ({
            pageNumber: p.pageNumber,
            chords: p.chords.filter((c) => c.symbol.trim()).map((c) => ({ id: c.id, symbol: c.symbol.trim(), bbox: c.bbox, confidence: c.confidence, ...(c.edited ? { edited: true } : {}) })),
          })),
        },
      });
      setVersion(res.version);
      setSaved({ href: res.href, chords: res.chords });
    } catch (err) {
      setSaveError(err instanceof ApiClientError ? err.message : "Saving failed. Try again.");
    } finally {
      setSaving(false);
    }
  };

  if (!page) return null;
  const draftNorm = draft.trim() ? normalize(draft) : null;

  return (
    <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_22rem]">
      <div className="flex min-w-0 flex-col gap-3">
        {pages.length > 1 && (
          <div className="flex flex-wrap gap-1" role="tablist" aria-label="Pages">
            {pages.map((p, i) => (
              <Button key={p.pageNumber} role="tab" aria-selected={i === pageIdx} size="sm" variant={i === pageIdx ? "default" : "outline"} onClick={() => (select(null), setPageIdx(i))}>
                Page {p.pageNumber}
                <span className="text-xs opacity-70">· {p.chords.length}</span>
              </Button>
            ))}
          </div>
        )}
        <p className="flex items-center gap-2 text-sm text-muted-foreground">
          <MousePointerClick className="size-4" aria-hidden /> Click a box to fix or delete a chord. Click anywhere else on the page to add one.
        </p>
        {/* The overlay uses the working image's pixel space, so boxes line up at any display size. */}
        <div className="relative w-full cursor-crosshair overflow-hidden rounded-lg border bg-white" onClick={addAt}>
          {/* eslint-disable-next-line @next/next/no-img-element -- short-lived signed URL, not optimizable */}
          <img src={page.url} alt={`Page ${page.pageNumber} of the imported sheet`} width={page.width} height={page.height} className="block h-auto w-full select-none" draggable={false} />
          {page.base.staves.length > 0 &&
            page.base.staves.map((s, i) => (
              <div
                key={`staff${i}`}
                aria-hidden
                className="pointer-events-none absolute border-y border-sky-400/40 bg-sky-400/5"
                style={{ left: pct(s.left, page.width), top: pct(s.top, page.height), width: pct(s.right - s.left, page.width), height: pct(s.bottom - s.top, page.height) }}
              />
            ))}
          {page.chords.map((c) => {
            const valid = Boolean(normalize(c.symbol));
            const low = !c.edited && c.confidence < LOW_CONFIDENCE;
            const isSel = c.id === selected;
            const tone = !valid && c.symbol ? "border-red-600 bg-red-500/20" : low ? "border-amber-500 bg-amber-400/25" : c.edited ? "border-emerald-600 bg-emerald-500/15" : "border-primary bg-primary/10";
            return (
              <button
                key={c.id}
                type="button"
                onClick={(e) => (e.stopPropagation(), select(c))}
                aria-label={`Chord ${c.symbol || "(new)"}${low ? ", low confidence" : ""}${!valid && c.symbol ? ", not a valid chord" : ""}`}
                aria-pressed={isSel}
                className={`absolute rounded-sm border-2 outline-none transition-shadow focus-visible:ring-3 focus-visible:ring-ring/60 ${tone} ${isSel ? "ring-3 ring-ring/70" : ""}`}
                style={{ left: pct(c.bbox.x0 - 3, page.width), top: pct(c.bbox.y0 - 3, page.height), width: pct(c.bbox.x1 - c.bbox.x0 + 6, page.width), height: pct(c.bbox.y1 - c.bbox.y0 + 6, page.height) }}
              >
                <span className="absolute -top-5 left-0 rounded bg-foreground px-1 text-[10px] leading-4 font-semibold whitespace-nowrap text-background">
                  {(c.symbol && normalize(c.symbol)) || c.symbol || "?"}
                  {low ? ` ${Math.round(c.confidence * 100)}%` : ""}
                </span>
              </button>
            );
          })}
        </div>
        <div className="flex flex-wrap gap-3 text-xs text-muted-foreground" aria-label="Legend">
          <span className="flex items-center gap-1"><span className="size-3 rounded-sm border-2 border-primary bg-primary/10" /> Recognized</span>
          <span className="flex items-center gap-1"><span className="size-3 rounded-sm border-2 border-amber-500 bg-amber-400/25" /> Low confidence — please check</span>
          <span className="flex items-center gap-1"><span className="size-3 rounded-sm border-2 border-emerald-600 bg-emerald-500/15" /> Edited by you</span>
          {page.base.staves.length > 0 && <span className="flex items-center gap-1"><span className="size-3 border-y border-sky-400 bg-sky-400/10" /> Staff ({page.base.staves.length})</span>}
        </div>
      </div>

      <div className="flex flex-col gap-4">
        <Card>
          <CardHeader>
            <CardTitle>Song details</CardTitle>
            <CardDescription>Read from the sheet — correct them if needed.</CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-3">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="rv-title">Title</Label>
              <Input id="rv-title" value={title} maxLength={200} onChange={(e) => (setTitle(e.target.value), setSaved(null))} />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="rv-artist">Artist</Label>
              <Input id="rv-artist" value={artist} maxLength={200} placeholder="Unknown" onChange={(e) => (setArtist(e.target.value), setSaved(null))} />
            </div>
            {preview?.key && <p className="text-xs text-muted-foreground">Key {preview.key.tonic} {preview.key.mode}{preview.bpm ? ` · ${preview.bpm} BPM` : ""}</p>}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>{selectedChord ? (isNew ? "Add chord" : "Edit chord") : "Chords"}</CardTitle>
            <CardDescription>
              {selectedChord
                ? `Was read as “${selectedChord.symbol || "—"}”${!selectedChord.edited ? ` (${Math.round(selectedChord.confidence * 100)}% sure)` : ""}.`
                : `${pages.reduce((n, p) => n + p.chords.length, 0)} chords on ${pages.length} page${pages.length === 1 ? "" : "s"}.`}
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-3">
            {selectedChord ? (
              <form
                className="flex flex-col gap-2"
                onSubmit={(e) => {
                  e.preventDefault();
                  commit();
                }}
                onKeyDown={(e) => e.key === "Escape" && (e.preventDefault(), cancel())}
              >
                <Label htmlFor="rv-chord">Chord symbol</Label>
                <Input
                  id="rv-chord"
                  ref={inputRef}
                  value={draft}
                  maxLength={16}
                  autoComplete="off"
                  placeholder="e.g. Am7, F/A, Bbmaj7"
                  aria-invalid={Boolean(draft.trim()) && !draftNorm}
                  aria-describedby="rv-chord-hint"
                  onChange={(e) => setDraft(e.target.value)}
                />
                <p id="rv-chord-hint" className={`text-xs ${draft.trim() && !draftNorm ? "text-destructive" : "text-muted-foreground"}`}>
                  {!draft.trim() ? "Type a chord, or leave empty to remove." : draftNorm ? `Saved as ${draftNorm}` : "Not a valid chord symbol."}
                </p>
                <div className="flex gap-2">
                  <Button type="submit" size="sm" disabled={Boolean(draft.trim()) && !draftNorm}>
                    <Check /> Apply
                  </Button>
                  {!isNew && (
                    <Button type="button" size="sm" variant="destructive" onClick={remove}>
                      <Trash2 /> Delete
                    </Button>
                  )}
                  <Button type="button" size="sm" variant="ghost" onClick={cancel}>
                    Cancel
                  </Button>
                </div>
              </form>
            ) : (
              <>
                {lowCount > 0 && (
                  <p className="flex items-start gap-2 text-sm text-amber-700 dark:text-amber-400">
                    <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden /> {lowCount} chord{lowCount === 1 ? "" : "s"} read with low confidence.
                  </p>
                )}
                {invalidCount > 0 && <p className="text-sm text-destructive">{invalidCount} box{invalidCount === 1 ? " has" : "es have"} an invalid chord.</p>}
                {warnings.filter((w) => !/low confidence/.test(w)).map((w) => (
                  <p key={w} className="text-sm text-muted-foreground">{w}</p>
                ))}
                <div className="flex flex-wrap gap-1">
                  {page.chords.map((c) => (
                    <Badge
                      key={c.id}
                      variant={!c.edited && c.confidence < LOW_CONFIDENCE ? "destructive" : "secondary"}
                      render={<button type="button" onClick={() => select(c)} />}
                    >
                      {normalize(c.symbol) ?? (c.symbol || "?")}
                    </Badge>
                  ))}
                  {page.chords.length === 0 && <p className="text-sm text-muted-foreground"><Plus className="inline size-3.5" aria-hidden /> No chords on this page yet — click the page to add some.</p>}
                </div>
              </>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Sheet preview</CardTitle>
            <CardDescription>How the chords will be grouped into sections and bars.</CardDescription>
          </CardHeader>
          <CardContent className="flex max-h-72 flex-col gap-3 overflow-auto font-mono text-sm">
            {preview && preview.sections.length > 0 ? (
              preview.sections.map((s) => (
                <div key={s.id}>
                  <p className="font-sans text-xs font-semibold text-muted-foreground uppercase">{s.label}</p>
                  <p className="break-words">| {s.bars.map((b) => b.chords.map((c) => c.symbol).join(" ") || "–").join(" | ")} |</p>
                </div>
              ))
            ) : (
              <p className="font-sans text-muted-foreground">No chords yet.</p>
            )}
          </CardContent>
        </Card>

        {saveError && <p role="alert" className="text-sm text-destructive">{saveError}</p>}
        {saved ? (
          <Card>
            <CardContent className="flex flex-col gap-3">
              <p className="flex items-center gap-2 font-medium"><Check className="size-4 text-emerald-600" aria-hidden /> Saved as an editable sheet ({saved.chords} chords).</p>
              <div className="flex flex-wrap gap-2">
                <Link href={saved.href} className={buttonVariants({})}>
                  <FileMusic /> Open in the editor
                </Link>
                <Button variant="outline" onClick={convert} disabled={saving}>Save again</Button>
              </div>
              <p className="text-xs text-muted-foreground">Export as a new PDF or as the original images from the editor&apos;s export menu.</p>
            </CardContent>
          </Card>
        ) : (
          <Button size="lg" className="h-10" onClick={convert} disabled={saving || invalidCount > 0 || Boolean(selectedChord && isNew)}>
            {saving ? <Loader2 className="animate-spin" /> : <Wand2 />} Convert to editable sheet
          </Button>
        )}
      </div>
    </div>
  );
}
