"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import {
  AlertTriangle,
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  Check,
  CloudOff,
  Copy,
  Loader2,
  Minus,
  Plus,
  Printer,
  Redo2,
  Trash2,
  Undo2,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { apiFetch, ApiClientError } from "@/lib/client-api";
import { conventionalKey, formatKey, keyFifths, parseNote, pitchClass, respellSheet, semitonesBetween, transposeSheet } from "@/lib/sheet/chords";
import {
  addBar,
  addSection,
  duplicateSection,
  initHistory,
  moveSection,
  pushHistory,
  redo,
  removeBar,
  removeSection,
  SECTION_LABELS,
  undo,
  updateBar,
  updateSection,
  type History,
  type SectionKind,
} from "@/lib/sheet/edit";
import { SECTION_KINDS, type SheetDocument } from "@/lib/sheet/model";
import { cn } from "@/lib/utils";
import { BarEditor } from "./bar-editor";
import { ExportPanel } from "./export-panel";
import { SheetPreview } from "./sheet-preview";
import { SymbolGuide } from "./symbol-guide";

type SheetMode = "CHORD_SHEET" | "NOTATION" | "IMAGE_IMPORT";
type SaveState = "saved" | "dirty" | "saving" | "conflict" | "error";

export interface EditorSheet {
  id: string;
  version: number;
  mode: SheetMode;
  content: SheetDocument;
  contentValid: boolean;
  originalImageCount: number;
}

const AUTOSAVE_MS = 1200;
const TONICS = ["C", "C#", "Db", "D", "Eb", "E", "F", "F#", "Gb", "G", "Ab", "A", "Bb", "B"];
const selectClass = "h-8 rounded-lg border border-input bg-transparent px-2 text-sm";

export function SheetEditor({ sheet }: { sheet: EditorSheet }) {
  const [history, setHistory] = useState<History>(() => initHistory(sheet.content));
  const doc = history.present;
  const [mode, setMode] = useState<SheetMode>(sheet.mode);
  const [saveState, setSaveState] = useState<SaveState>("saved");
  const [saveError, setSaveError] = useState<string | null>(null);
  const [printGuide, setPrintGuide] = useState(false);
  const [selected, setSelected] = useState<{ s: number; b: number } | null>(null);
  const reduce = useReducedMotion();

  const version = useRef(sheet.version);
  const saved = useRef<{ doc: SheetDocument; mode: SheetMode }>({ doc: sheet.content, mode: sheet.mode });
  const inFlight = useRef<Promise<boolean> | null>(null);
  const latest = useRef({ doc, mode });
  useEffect(() => {
    latest.current = { doc, mode };
  });

  const previewKind = mode === "NOTATION" ? "NOTATION" : "CHORD_ONLY";

  const apply = useCallback((fn: (d: SheetDocument) => SheetDocument, key?: string) => {
    setHistory((h) => pushHistory(h, fn(h.present), key));
  }, []);

  // ── Saving ──
  const save = useCallback(async (opts?: { force?: boolean }): Promise<boolean> => {
    if (inFlight.current) await inFlight.current;
    const { doc: d, mode: m } = latest.current;
    if (!opts?.force && d === saved.current.doc && m === saved.current.mode) return true;
    const run = (async () => {
      setSaveState("saving");
      try {
        const res = await apiFetch<{ version: number }>(`/api/sheets/${sheet.id}`, {
          method: "PUT",
          json: { version: version.current, content: d, ...(m !== "IMAGE_IMPORT" ? { mode: m } : {}) },
        });
        version.current = res.version;
        saved.current = { doc: d, mode: m };
        const stillCurrent = latest.current.doc === d && latest.current.mode === m;
        setSaveState(stillCurrent ? "saved" : "dirty");
        setSaveError(null);
        return true;
      } catch (err) {
        if (err instanceof ApiClientError && err.status === 409) {
          setSaveState("conflict");
          setSaveError(err.message);
        } else {
          setSaveState("error");
          setSaveError(err instanceof Error ? err.message : "Could not save.");
        }
        return false;
      }
    })();
    inFlight.current = run;
    try {
      return await run;
    } finally {
      inFlight.current = null;
    }
  }, [sheet.id]);

  useEffect(() => {
    if (doc === saved.current.doc && mode === saved.current.mode) return;
    if (saveState === "conflict") return; // wait for the user to resolve
    // eslint-disable-next-line react-hooks/set-state-in-effect -- reflects unsaved edits immediately
    setSaveState((s) => (s === "saving" ? s : "dirty"));
    const t = setTimeout(() => void save(), AUTOSAVE_MS);
    return () => clearTimeout(t);
  }, [doc, mode, save, saveState]);

  // Warn before leaving with unsaved edits.
  useEffect(() => {
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (latest.current.doc !== saved.current.doc || latest.current.mode !== saved.current.mode) e.preventDefault();
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, []);

  const reloadLatest = async () => {
    const fresh = await apiFetch<{ version: number; content: SheetDocument; mode: SheetMode }>(`/api/sheets/${sheet.id}`, { cache: "no-store" });
    version.current = fresh.version;
    saved.current = { doc: fresh.content, mode: fresh.mode };
    setHistory(initHistory(fresh.content));
    setMode(fresh.mode);
    setSelected(null);
    setSaveState("saved");
    setSaveError(null);
  };

  const overwrite = async () => {
    const fresh = await apiFetch<{ version: number }>(`/api/sheets/${sheet.id}`, { cache: "no-store" });
    version.current = fresh.version;
    setSaveState("dirty");
    await save({ force: true });
  };

  // ── Undo / redo keyboard shortcuts (outside text fields) ──
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable)) return;
      if (!(e.ctrlKey || e.metaKey)) return;
      const k = e.key.toLowerCase();
      if (k === "z" && !e.shiftKey) {
        e.preventDefault();
        setHistory(undo);
      } else if ((k === "z" && e.shiftKey) || k === "y") {
        e.preventDefault();
        setHistory(redo);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // ── Derived ──
  const measures = useMemo(() => {
    let n = 1;
    return doc.sections.map((s) => s.bars.map(() => n++));
  }, [doc]);
  const keyOptions = useMemo(() => {
    if (!doc.key) return [];
    return Array.from({ length: 12 }, (_, pc) => conventionalKey(pc, doc.key!.mode, keyFifths(doc.key!) > 0 ? "sharps" : "flats"));
  }, [doc.key]);
  const selectedBar = selected ? doc.sections[selected.s]?.bars[selected.b] : undefined;

  const setKey = (tonic: string, keyMode: "major" | "minor") =>
    apply((d) => ({ ...d, key: tonic ? { tonic, mode: keyMode } : undefined }));

  return (
    <div className="mx-auto flex max-w-7xl flex-col gap-6">
      {/* Top bar */}
      <div className="flex flex-wrap items-center gap-3">
        <Link href="/sheets" className={buttonVariants({ variant: "ghost", size: "sm" })}>
          <ArrowLeft aria-hidden /> Sheets
        </Link>
        <h1 className="min-w-0 flex-1 truncate text-xl font-semibold tracking-tight">{doc.title}</h1>
        <SaveIndicator state={saveState} />
        <Button variant="outline" size="icon-sm" onClick={() => setHistory(undo)} disabled={history.past.length === 0} aria-label="Undo" title="Undo (Ctrl+Z)">
          <Undo2 aria-hidden />
        </Button>
        <Button variant="outline" size="icon-sm" onClick={() => setHistory(redo)} disabled={history.future.length === 0} aria-label="Redo" title="Redo (Ctrl+Shift+Z)">
          <Redo2 aria-hidden />
        </Button>
        <a
          href={`/sheets/${sheet.id}/print?kind=${previewKind}${printGuide ? "&guide=1" : ""}`}
          target="_blank"
          rel="noopener"
          className={buttonVariants({ variant: "outline", size: "sm" })}
          onClick={() => void save()}
        >
          <Printer aria-hidden /> Print
        </a>
        <label className="flex items-center gap-1.5 text-xs" title="Add the symbol guide (សញ្ញាភ្លេង) as the last printed page">
          <input type="checkbox" className="accent-primary" checked={printGuide} onChange={(e) => setPrintGuide(e.target.checked)} />
          Print symbol guide
        </label>
      </div>

      {!sheet.contentValid && (
        <p className="flex items-center gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-sm" role="status">
          <AlertTriangle className="size-4 shrink-0" aria-hidden /> The stored sheet could not be read, so a blank sheet is shown. Saving replaces the stored content.
        </p>
      )}
      {(saveState === "conflict" || saveState === "error") && (
        <div className="flex flex-wrap items-center gap-3 rounded-lg border border-destructive/40 bg-destructive/5 p-3 text-sm" role="alert">
          <AlertTriangle className="size-4 shrink-0 text-destructive" aria-hidden />
          <span className="flex-1">{saveError}</span>
          {saveState === "conflict" ? (
            <>
              <Button size="sm" variant="outline" onClick={() => void reloadLatest()}>
                Load latest (discard mine)
              </Button>
              <Button size="sm" variant="destructive" onClick={() => void overwrite()}>
                Keep mine
              </Button>
            </>
          ) : (
            <Button size="sm" variant="outline" onClick={() => void save({ force: true })}>
              Retry
            </Button>
          )}
        </div>
      )}

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.05fr)]">
        {/* ── Left: editing ── */}
        <div className="flex flex-col gap-6">
          <section aria-labelledby="details-heading" className="flex flex-col gap-3 rounded-xl border p-4">
            <h2 id="details-heading" className="text-sm font-semibold">
              Song details
            </h2>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Title" id="title">
                <Input id="title" value={doc.title} maxLength={200} onChange={(e) => apply((d) => ({ ...d, title: e.target.value || " " }), "title")} />
              </Field>
              <Field label="Artist" id="artist">
                <Input id="artist" value={doc.artist ?? ""} maxLength={200} onChange={(e) => apply((d) => ({ ...d, artist: e.target.value || undefined }), "artist")} />
              </Field>
              <Field label="Composer" id="composer">
                <Input
                  id="composer"
                  value={doc.composer ?? ""}
                  maxLength={200}
                  placeholder="Printed under the title, right"
                  onChange={(e) => apply((d) => ({ ...d, composer: e.target.value || undefined }), "composer")}
                />
              </Field>
              <Field label="Tempo / style text" id="tempoText">
                <Input
                  id="tempoText"
                  value={doc.tempoText ?? ""}
                  maxLength={60}
                  placeholder="e.g. Slow, Bolero"
                  onChange={(e) => apply((d) => ({ ...d, tempoText: e.target.value || undefined }), "tempoText")}
                />
              </Field>
              <Field label="Credit line" id="credit" className="sm:col-span-2">
                <Input
                  id="credit"
                  value={doc.credit ?? ""}
                  maxLength={200}
                  placeholder="Printed at the bottom of the last page, e.g. arranger and date"
                  onChange={(e) => apply((d) => ({ ...d, credit: e.target.value || undefined }), "credit")}
                />
              </Field>
              <Field label="Arranger" id="arranger">
                <Input
                  id="arranger"
                  value={doc.arranger ?? ""}
                  maxLength={200}
                  placeholder="Printed in the one-line header"
                  onChange={(e) => apply((d) => ({ ...d, arranger: e.target.value || undefined }), "arranger")}
                />
              </Field>
              <Field label="Arranger label" id="arrangerLabel">
                <Input
                  id="arrangerLabel"
                  value={doc.arrangerLabel ?? ""}
                  maxLength={40}
                  placeholder="Arr. (e.g. សម្រួលតន្ត្រី)"
                  onChange={(e) => apply((d) => ({ ...d, arrangerLabel: e.target.value || undefined }), "arrangerLabel")}
                />
              </Field>
              <Field label="Singer" id="singer">
                <Input
                  id="singer"
                  value={doc.singer ?? ""}
                  maxLength={200}
                  placeholder="Falls back to the artist"
                  onChange={(e) => apply((d) => ({ ...d, singer: e.target.value || undefined }), "singer")}
                />
              </Field>
              <Field label="Singer label" id="singerLabel">
                <Input
                  id="singerLabel"
                  value={doc.singerLabel ?? ""}
                  maxLength={40}
                  placeholder="Singer (e.g. ច្រៀង)"
                  onChange={(e) => apply((d) => ({ ...d, singerLabel: e.target.value || undefined }), "singerLabel")}
                />
              </Field>
              <Field label="Title label" id="titleLabel">
                <Input
                  id="titleLabel"
                  value={doc.titleLabel ?? ""}
                  maxLength={40}
                  placeholder="e.g. បទ (one-line header)"
                  onChange={(e) => apply((d) => ({ ...d, titleLabel: e.target.value || undefined }), "titleLabel")}
                />
              </Field>
              <Field label="Header note" id="headerNote">
                <Input
                  id="headerNote"
                  value={doc.headerNote ?? ""}
                  maxLength={120}
                  placeholder="e.g. a phone number — printed as typed"
                  onChange={(e) => apply((d) => ({ ...d, headerNote: e.target.value || undefined }), "headerNote")}
                />
              </Field>
              <Field label="Tempo (BPM)" id="bpm">
                <Input
                  id="bpm"
                  type="number"
                  min={1}
                  max={400}
                  value={doc.bpm ? Math.round(doc.bpm) : ""}
                  onChange={(e) => {
                    const n = Number(e.target.value);
                    apply((d) => ({ ...d, bpm: n > 0 && n <= 400 ? n : undefined }), "bpm");
                  }}
                />
              </Field>
              <Field label="Time signature" id="beats">
                <div className="flex items-center gap-1">
                  <Input
                    id="beats"
                    type="number"
                    min={1}
                    max={16}
                    className="w-16"
                    value={doc.timeSignature.beats}
                    aria-label="Beats per bar"
                    onChange={(e) => {
                      const n = Math.round(Number(e.target.value));
                      if (n >= 1 && n <= 16) apply((d) => ({ ...d, timeSignature: { ...d.timeSignature, beats: n } }), "beats");
                    }}
                  />
                  <span aria-hidden>/</span>
                  <select
                    aria-label="Beat unit"
                    className={selectClass}
                    value={doc.timeSignature.beatUnit}
                    onChange={(e) => apply((d) => ({ ...d, timeSignature: { ...d.timeSignature, beatUnit: Number(e.target.value) as 2 | 4 | 8 } }))}
                  >
                    {[2, 4, 8].map((u) => (
                      <option key={u} value={u}>
                        {u}
                      </option>
                    ))}
                  </select>
                </div>
              </Field>
              <Field label="Key" id="key-tonic">
                <div className="flex items-center gap-1">
                  <select id="key-tonic" className={selectClass} value={doc.key?.tonic ?? ""} onChange={(e) => setKey(e.target.value, doc.key?.mode ?? "major")}>
                    <option value="">None</option>
                    {TONICS.map((t) => (
                      <option key={t} value={t}>
                        {t}
                      </option>
                    ))}
                  </select>
                  <select
                    aria-label="Mode"
                    className={selectClass}
                    value={doc.key?.mode ?? "major"}
                    disabled={!doc.key}
                    onChange={(e) => doc.key && setKey(doc.key.tonic, e.target.value as "major" | "minor")}
                  >
                    <option value="major">major</option>
                    <option value="minor">minor</option>
                  </select>
                </div>
              </Field>
              <Field label="Accidentals" id="accidentals">
                <select
                  id="accidentals"
                  className={selectClass}
                  value={doc.layout.accidentals}
                  onChange={(e) => apply((d) => respellSheet(d, e.target.value as "auto" | "sharps" | "flats"))}
                >
                  <option value="auto">Follow the key</option>
                  <option value="sharps">Sharps (♯)</option>
                  <option value="flats">Flats (♭)</option>
                </select>
              </Field>
            </div>
          </section>

          <section aria-labelledby="transpose-heading" className="flex flex-wrap items-center gap-3 rounded-xl border p-4">
            <h2 id="transpose-heading" className="text-sm font-semibold">
              Transpose
            </h2>
            <Button variant="outline" size="icon-sm" aria-label="Down a semitone" onClick={() => apply((d) => transposeSheet(d, -1))}>
              <Minus aria-hidden />
            </Button>
            <span className="relative inline-flex min-w-16 justify-center overflow-hidden" aria-live="polite">
              <AnimatePresence mode="popLayout" initial={false}>
                <motion.span
                  key={`${formatKey(doc.key)}${doc.transpose}`}
                  initial={reduce ? false : { y: 10, opacity: 0 }}
                  animate={{ y: 0, opacity: 1 }}
                  exit={reduce ? undefined : { y: -10, opacity: 0 }}
                  transition={{ duration: 0.18 }}
                >
                  <Badge variant="secondary" className="tabular-nums">
                    {doc.key ? formatKey(doc.key) : "—"} ({doc.transpose > 0 ? "+" : ""}
                    {doc.transpose})
                  </Badge>
                </motion.span>
              </AnimatePresence>
            </span>
            <Button variant="outline" size="icon-sm" aria-label="Up a semitone" onClick={() => apply((d) => transposeSheet(d, 1))}>
              <Plus aria-hidden />
            </Button>
            <label className="flex items-center gap-2 text-sm">
              To key
              <select
                className={selectClass}
                disabled={!doc.key}
                value={doc.key ? String(pitchClass(parseNote(doc.key.tonic)!)) : ""}
                title={doc.key ? undefined : "Set the key first"}
                onChange={(e) => {
                  const target = keyOptions[Number(e.target.value)];
                  if (target && doc.key) apply((d) => transposeSheet(d, semitonesBetween(d.key!, target)));
                }}
              >
                {!doc.key && <option value="">Set a key first</option>}
                {keyOptions.map((k, pc) => (
                  <option key={pc} value={pc}>
                    {formatKey(k)}
                  </option>
                ))}
              </select>
            </label>
            {doc.transpose !== 0 && (
              <Button variant="ghost" size="sm" onClick={() => apply((d) => transposeSheet(d, -d.transpose))}>
                Reset
              </Button>
            )}
          </section>

          <section aria-labelledby="sections-heading" className="flex flex-col gap-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 id="sections-heading" className="text-sm font-semibold">
                Sections
              </h2>
              <AddSection onAdd={(kind) => apply((d) => addSection(d, kind))} />
            </div>
            {doc.sections.length === 0 && <p className="rounded-xl border border-dashed p-6 text-center text-sm text-muted-foreground">No sections yet. Add one to start.</p>}
            {doc.sections.map((section, si) => (
              <div key={section.id} className="flex flex-col gap-3 rounded-xl border p-4">
                <div className="flex flex-wrap items-end gap-2">
                  <Field label="Label" id={`label-${section.id}`} className="min-w-32 flex-1">
                    <Input id={`label-${section.id}`} value={section.label} maxLength={60} onChange={(e) => apply((d) => updateSection(d, si, { label: e.target.value || " " }), `label-${section.id}`)} />
                  </Field>
                  <Field label="Type" id={`kind-${section.id}`}>
                    <select id={`kind-${section.id}`} className={selectClass} value={section.kind} onChange={(e) => apply((d) => updateSection(d, si, { kind: e.target.value as SectionKind }))}>
                      {SECTION_KINDS.map((k) => (
                        <option key={k} value={k}>
                          {SECTION_LABELS[k]}
                        </option>
                      ))}
                    </select>
                  </Field>
                  <Field label="Play" id={`repeat-${section.id}`}>
                    <select id={`repeat-${section.id}`} className={selectClass} value={section.repeat} onChange={(e) => apply((d) => updateSection(d, si, { repeat: Number(e.target.value) }))}>
                      {[1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12].map((n) => (
                        <option key={n} value={n}>
                          {n === 1 ? "once" : `${n}×`}
                        </option>
                      ))}
                    </select>
                  </Field>
                  <div className="flex gap-1">
                    <Button variant="ghost" size="icon-sm" aria-label={`Move ${section.label} up`} disabled={si === 0} onClick={() => apply((d) => moveSection(d, si, -1))}>
                      <ArrowUp aria-hidden />
                    </Button>
                    <Button variant="ghost" size="icon-sm" aria-label={`Move ${section.label} down`} disabled={si === doc.sections.length - 1} onClick={() => apply((d) => moveSection(d, si, 1))}>
                      <ArrowDown aria-hidden />
                    </Button>
                    <Button variant="ghost" size="icon-sm" aria-label={`Duplicate ${section.label}`} onClick={() => apply((d) => duplicateSection(d, si))}>
                      <Copy aria-hidden />
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      aria-label={`Delete ${section.label}`}
                      onClick={() => {
                        setSelected(null);
                        apply((d) => removeSection(d, si));
                      }}
                    >
                      <Trash2 aria-hidden />
                    </Button>
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                  {section.bars.map((bar, bi) => {
                    const active = selected?.s === si && selected?.b === bi;
                    return (
                      <button
                        key={bar.id}
                        type="button"
                        onClick={() => setSelected(active ? null : { s: si, b: bi })}
                        aria-pressed={active}
                        aria-label={`Bar ${measures[si][bi]}: ${bar.chords.map((c) => c.symbol).join(", ") || "rest"}`}
                        className={cn(
                          "flex min-h-14 flex-col items-start gap-0.5 rounded-lg border px-2 py-1.5 text-left transition-colors hover:bg-muted",
                          active && "border-primary ring-2 ring-primary/30",
                        )}
                      >
                        <span className="text-[10px] text-muted-foreground tabular-nums">{measures[si][bi]}</span>
                        <span className="text-sm font-semibold">
                          {bar.chords.length ? bar.chords.map((c) => c.symbol).join("  ") : <span className="font-normal text-muted-foreground">rest</span>}
                        </span>
                        {bar.lyrics && <span className="line-clamp-1 text-xs italic text-muted-foreground">{bar.lyrics}</span>}
                        {(bar.melody?.length || bar.volta?.length || bar.repeatStart || bar.repeatEnd || bar.marks?.length || bar.rehearsal) && (
                          <span className="text-[10px] text-muted-foreground">
                            {[
                              bar.melody?.length ? "♪" : null,
                              bar.repeatStart ? "|:" : null,
                              bar.volta?.length ? `${bar.volta.join(",")}.` : null,
                              bar.rehearsal ? `(${bar.rehearsal})` : null,
                              bar.marks?.length ? "𝄋" : null,
                              bar.repeatEnd ? ":|" : null,
                            ]
                              .filter(Boolean)
                              .join(" ")}
                          </span>
                        )}
                      </button>
                    );
                  })}
                  <button
                    type="button"
                    onClick={() => apply((d) => addBar(d, si))}
                    className="flex min-h-14 items-center justify-center gap-1 rounded-lg border border-dashed text-sm text-muted-foreground hover:bg-muted"
                    aria-label={`Add bar to ${section.label}`}
                  >
                    <Plus className="size-4" aria-hidden /> Bar
                  </button>
                </div>
                {selected?.s === si && selectedBar && (
                  <BarEditor
                    key={selectedBar.id}
                    bar={selectedBar}
                    measure={measures[si][selected.b]}
                    beatsPerBar={doc.timeSignature.beats}
                    timeSignature={doc.timeSignature}
                    onApply={(patch) => apply((d) => updateBar(d, si, selected.b, patch))}
                    onClose={() => setSelected(null)}
                    onDelete={() => {
                      apply((d) => removeBar(d, si, selected.b));
                      setSelected(null);
                    }}
                    onInsertAfter={() => {
                      apply((d) => addBar(d, si, selected.b));
                      setSelected({ s: si, b: selected.b + 1 });
                    }}
                  />
                )}
              </div>
            ))}
          </section>
        </div>

        {/* ── Right: preview + layout + export ── */}
        <div className="flex flex-col gap-4 lg:sticky lg:top-20 lg:max-h-[calc(100dvh-6rem)] lg:self-start lg:overflow-y-auto lg:pr-1">
          <div className="flex flex-wrap items-center gap-2 rounded-xl border p-3">
            <div role="radiogroup" aria-label="Preview mode" className="inline-flex rounded-lg border p-0.5">
              {(
                [
                  ["CHORD_SHEET", "Chord sheet"],
                  ["NOTATION", "Notation"],
                ] as const
              ).map(([m, label]) => (
                <button
                  key={m}
                  type="button"
                  role="radio"
                  aria-checked={previewKind === (m === "NOTATION" ? "NOTATION" : "CHORD_ONLY")}
                  onClick={() => setMode(m)}
                  className={cn(
                    "rounded-md px-3 py-1 text-sm",
                    previewKind === (m === "NOTATION" ? "NOTATION" : "CHORD_ONLY") ? "bg-primary text-primary-foreground" : "hover:bg-muted",
                  )}
                >
                  {label}
                </button>
              ))}
            </div>
            <select
              aria-label="Orientation"
              className={selectClass}
              value={doc.layout.orientation}
              onChange={(e) => apply((d) => ({ ...d, layout: { ...d.layout, orientation: e.target.value as "PORTRAIT" | "LANDSCAPE" } }))}
            >
              <option value="PORTRAIT">Portrait</option>
              <option value="LANDSCAPE">Landscape</option>
            </select>
            <select
              aria-label="Bars per line"
              className={selectClass}
              value={doc.layout.barsPerSystem}
              onChange={(e) => apply((d) => ({ ...d, layout: { ...d.layout, barsPerSystem: Number(e.target.value) } }))}
            >
              {[1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12].map((n) => (
                <option key={n} value={n}>
                  {n} bars / line
                </option>
              ))}
            </select>
            <select
              aria-label="Look"
              className={selectClass}
              value={doc.layout.style ?? "leadsheet"}
              onChange={(e) => apply((d) => ({ ...d, layout: { ...d.layout, style: e.target.value as "modern" | "leadsheet" } }))}
            >
              <option value="leadsheet">Lead sheet look</option>
              <option value="modern">Modern look</option>
            </select>
            <select
              aria-label="Header"
              className={selectClass}
              value={doc.layout.header ?? "centered"}
              onChange={(e) => apply((d) => ({ ...d, layout: { ...d.layout, header: e.target.value as "centered" | "line" } }))}
            >
              <option value="centered">Centred title</option>
              <option value="line">One-line header</option>
            </select>
            <select
              aria-label="Bars without melody"
              className={selectClass}
              value={doc.layout.emptyBars ?? "auto"}
              onChange={(e) => apply((d) => ({ ...d, layout: { ...d.layout, emptyBars: e.target.value as "auto" | "rest" | "blank" } }))}
            >
              <option value="auto">Empty bars: auto</option>
              <option value="rest">Empty bars: whole rest</option>
              <option value="blank">Empty bars: blank</option>
            </select>
            <label className="flex items-center gap-1.5 text-sm" title={doc.bpm ? undefined : "Set the tempo (BPM) to print it"}>
              <input
                type="checkbox"
                className="accent-primary"
                checked={doc.layout.tempoMark ?? false}
                onChange={(e) => apply((d) => ({ ...d, layout: { ...d.layout, tempoMark: e.target.checked } }))}
              />
              ♩ = BPM
            </label>
            <select
              aria-label="Paper"
              className={selectClass}
              value={doc.layout.paper ?? "white"}
              onChange={(e) => apply((d) => ({ ...d, layout: { ...d.layout, paper: e.target.value as "white" | "cream" } }))}
            >
              <option value="white">White paper</option>
              <option value="cream">Cream paper</option>
            </select>
            <label className="flex items-center gap-1.5 text-sm">
              <input
                type="checkbox"
                className="accent-primary"
                checked={doc.layout.showMelody ?? true}
                onChange={(e) => apply((d) => ({ ...d, layout: { ...d.layout, showMelody: e.target.checked } }))}
              />
              Melody
            </label>
            <label className="flex items-center gap-2 text-sm">
              Size
              <input
                type="range"
                min={0.6}
                max={2}
                step={0.1}
                value={doc.layout.fontScale}
                onChange={(e) => apply((d) => ({ ...d, layout: { ...d.layout, fontScale: Number(e.target.value) } }), "fontScale")}
                className="w-24 accent-primary"
                aria-valuetext={`${Math.round(doc.layout.fontScale * 100)}%`}
              />
              <span className="w-10 text-xs tabular-nums text-muted-foreground">{Math.round(doc.layout.fontScale * 100)}%</span>
            </label>
          </div>
          <div className="rounded-xl border p-3">
            <ExportPanel sheetId={sheet.id} orientation={doc.layout.orientation} hasImages={sheet.originalImageCount > 0} ensureSaved={() => save()} />
          </div>
          <SheetPreview doc={doc} kind={previewKind} />
          <SymbolGuide />
        </div>
      </div>
    </div>
  );
}

function Field({ label, id, children, className }: { label: string; id: string; children: React.ReactNode; className?: string }) {
  return (
    <div className={cn("flex flex-col gap-1.5", className)}>
      <Label htmlFor={id}>{label}</Label>
      {children}
    </div>
  );
}

function AddSection({ onAdd }: { onAdd: (kind: SectionKind) => void }) {
  const [kind, setKind] = useState<SectionKind>("VERSE");
  return (
    <div className="flex items-center gap-2">
      <select aria-label="Section type to add" className={selectClass} value={kind} onChange={(e) => setKind(e.target.value as SectionKind)}>
        {SECTION_KINDS.map((k) => (
          <option key={k} value={k}>
            {SECTION_LABELS[k]}
          </option>
        ))}
      </select>
      <Button size="sm" variant="outline" onClick={() => onAdd(kind)}>
        <Plus aria-hidden /> Add section
      </Button>
    </div>
  );
}

function SaveIndicator({ state }: { state: SaveState }) {
  const map = {
    saved: { icon: Check, text: "Saved", cls: "text-muted-foreground" },
    dirty: { icon: Loader2, text: "Unsaved changes", cls: "text-muted-foreground" },
    saving: { icon: Loader2, text: "Saving…", cls: "text-muted-foreground" },
    conflict: { icon: AlertTriangle, text: "Conflict", cls: "text-destructive" },
    error: { icon: CloudOff, text: "Not saved", cls: "text-destructive" },
  }[state];
  const Icon = map.icon;
  return (
    <span className={cn("inline-flex items-center gap-1.5 text-xs", map.cls)} role="status" aria-live="polite">
      <Icon className={cn("size-3.5", state === "saving" && "animate-spin")} aria-hidden />
      {map.text}
    </span>
  );
}
