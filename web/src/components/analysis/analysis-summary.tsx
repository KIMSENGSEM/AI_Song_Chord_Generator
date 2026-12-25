/**
 * AnalysisSummary — read-only view of one audio analysis (Analysis team).
 *
 * Server-component friendly: no hooks, no client state, no "use client". Render it from the
 * /songs/[id] page with the Prisma rows directly:
 *
 *   const analysis = await db().audioAnalysis.findFirst({
 *     where: { songId }, orderBy: { createdAt: "desc" },
 *     include: { chords: { orderBy: { position: "asc" } }, progressions: { orderBy: { startMs: "asc" } } },
 *   });
 *   {analysis && <AnalysisSummary analysis={analysis} chords={analysis.chords} progressions={analysis.progressions} />}
 *
 * Props
 *   analysis      { keySignature, keyConfidence, bpm, timeSignature, engine?, engineVersion? } — audio_analysis row
 *   chords        detected_chords rows: { symbol, startMs, endMs, confidence, section }
 *   progressions  chord_progressions rows: { section, ordinal, startMs, endMs, chords }
 *   melodyNotes   optional, number of transcribed melody notes (`melodyNoteCount(analysis.rawResult)` from
 *                 ./format); null = no melody from the engine; undefined = do not show the stat
 *   timelineLimit optional, max chords listed in the timeline (default 400; the rest is summarised)
 *   className     optional, applied to the outer wrapper
 *
 * Confidence is shown subtly: lower-confidence chords are muted with a dotted underline, and every
 * chord carries its confidence in the tooltip/aria label. Empty analyses render a short notice.
 */
import { cn } from "cn";
import type { SongSection } from "@/lib/analysis/engine";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { confidenceLevel, formatBpm, formatKey, formatMs, formatPercent, sectionLabel } from "./format";

export interface AnalysisSummaryProps {
  analysis: {
    keySignature: string | null;
    keyConfidence: number | null;
    bpm: number | null;
    timeSignature: string | null;
    engine?: string;
    engineVersion?: string;
  };
  chords: { symbol: string; startMs: number; endMs: number; confidence: number | null; section: SongSection | null }[];
  progressions: { section: SongSection; ordinal: number; startMs: number; endMs: number; chords: string[] }[];
  melodyNotes?: number | null;
  timelineLimit?: number;
  className?: string;
}

const CONFIDENCE_CLASS = {
  high: "",
  medium: "text-foreground/80",
  low: "text-muted-foreground underline decoration-dotted underline-offset-4",
} as const;

function Stat({ label, value, hint }: { label: string; value: string | null; hint?: string | null }) {
  return (
    <div className="flex flex-col gap-0.5 rounded-lg bg-muted/40 px-3 py-2">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="font-heading text-lg font-medium leading-tight">
        {value ?? <span className="text-muted-foreground">—</span>}
        {hint ? <span className="ml-1.5 text-xs font-normal text-muted-foreground">{hint}</span> : null}
      </dd>
    </div>
  );
}

function ChordToken({ symbol, confidence }: { symbol: string; confidence: number | null }) {
  const level = confidenceLevel(confidence);
  const pct = formatPercent(confidence);
  return (
    <span
      className={cn("font-mono font-medium", level ? CONFIDENCE_CLASS[level] : "")}
      title={pct ? `Confidence ${pct}` : undefined}
      aria-label={pct ? `${symbol}, confidence ${pct}` : symbol}
    >
      {symbol}
    </span>
  );
}

export function AnalysisSummary({ analysis, chords, progressions, melodyNotes, timelineLimit = 400, className }: AnalysisSummaryProps) {
  const keyText = formatKey(analysis.keySignature);
  const keyConf = formatPercent(analysis.keyConfidence);
  const occurrences = new Map<SongSection, number>();
  for (const p of progressions) occurrences.set(p.section, (occurrences.get(p.section) ?? 0) + 1);
  const ordered = [...chords].sort((a, b) => a.startMs - b.startMs);
  const shown = ordered.slice(0, Math.max(0, timelineLimit));

  return (
    <div className={cn("flex flex-col gap-4", className)}>
      <Card>
        <CardHeader>
          <CardTitle>Analysis</CardTitle>
          <CardDescription>
            Detected automatically{analysis.engine ? ` by ${analysis.engine}${analysis.engineVersion ? ` ${analysis.engineVersion}` : ""}` : ""}.
            Results can contain mistakes — review the chord sheet before relying on it.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <dl className={cn("grid grid-cols-1 gap-2", melodyNotes === undefined ? "sm:grid-cols-3" : "sm:grid-cols-2 lg:grid-cols-4")}>
            <Stat label="Key" value={keyText} hint={keyText && keyConf ? `${keyConf} sure` : null} />
            <Stat label="Tempo" value={formatBpm(analysis.bpm) ? `${formatBpm(analysis.bpm)} BPM` : null} />
            <Stat label="Time signature" value={analysis.timeSignature} />
            {melodyNotes !== undefined ? (
              <Stat
                label="Melody"
                value={melodyNotes ? `${melodyNotes} notes` : "Not found"}
                hint={melodyNotes ? "automatic, approximate" : null}
              />
            ) : null}
          </dl>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Chord progression</CardTitle>
          <CardDescription>Per section, in order of appearance. Section names are estimated.</CardDescription>
        </CardHeader>
        <CardContent>
          {progressions.length === 0 ? (
            <p className="text-sm text-muted-foreground">No sections were detected.</p>
          ) : (
            <ol className="flex flex-col divide-y divide-border">
              {progressions.map((p, i) => (
                <li key={`${p.section}-${p.ordinal}-${i}`} className="flex flex-col gap-1.5 py-2.5 sm:flex-row sm:items-baseline sm:gap-4">
                  <div className="flex shrink-0 items-center gap-2 sm:w-44">
                    <Badge variant="secondary">{sectionLabel(p.section, p.ordinal, occurrences.get(p.section) ?? 1)}</Badge>
                    <span className="text-xs tabular-nums text-muted-foreground">
                      {formatMs(p.startMs)}–{formatMs(p.endMs)}
                    </span>
                  </div>
                  {p.chords.length ? (
                    <p className="font-mono text-sm leading-relaxed">{p.chords.join("  ·  ")}</p>
                  ) : (
                    <p className="text-sm text-muted-foreground">No chords (instrumental or silence)</p>
                  )}
                </li>
              ))}
            </ol>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Chord timeline</CardTitle>
          <CardDescription>
            {ordered.length} chord{ordered.length === 1 ? "" : "s"}. Faded, underlined chords are less certain.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {ordered.length === 0 ? (
            <p className="text-sm text-muted-foreground">No chords were detected in this recording.</p>
          ) : (
            <>
              <ol className="grid grid-cols-[repeat(auto-fill,minmax(7.5rem,1fr))] gap-1.5">
                {shown.map((c, i) => (
                  <li key={`${c.startMs}-${i}`} className="flex items-baseline justify-between gap-2 rounded-md border border-border/60 px-2 py-1">
                    <time className="text-xs tabular-nums text-muted-foreground" dateTime={`PT${(c.startMs / 1000).toFixed(1)}S`}>
                      {formatMs(c.startMs)}
                    </time>
                    <ChordToken symbol={c.symbol} confidence={c.confidence} />
                  </li>
                ))}
              </ol>
              {ordered.length > shown.length ? (
                <p className="mt-2 text-xs text-muted-foreground">
                  …and {ordered.length - shown.length} more chords until {formatMs(ordered[ordered.length - 1].endMs)}.
                </p>
              ) : null}
            </>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

export default AnalysisSummary;
