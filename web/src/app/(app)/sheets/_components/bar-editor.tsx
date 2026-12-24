"use client";

import { useState } from "react";
import { Check, Plus, Trash2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { validateBarChords, type ChordInputIssue } from "@/lib/sheet/edit";
import type { Bar, ChordPlacement } from "@/lib/sheet/model";

interface Row {
  symbol: string;
  beat: string;
}

/** Edit the chords (symbol + beat) and lyric line of one bar. Commits only valid input. */
export function BarEditor({
  bar,
  measure,
  beatsPerBar,
  onApply,
  onClose,
  onDelete,
  onInsertAfter,
}: {
  bar: Bar;
  measure: number;
  beatsPerBar: number;
  onApply: (chords: ChordPlacement[], lyrics: string) => void;
  onClose: () => void;
  onDelete: () => void;
  onInsertAfter: () => void;
}) {
  const [rows, setRows] = useState<Row[]>(() => bar.chords.map((c) => ({ symbol: c.symbol, beat: String(c.beat) })));
  const [lyrics, setLyrics] = useState(bar.lyrics ?? "");
  const [issues, setIssues] = useState<ChordInputIssue[]>([]);

  const apply = () => {
    const filled = rows.filter((r) => r.symbol.trim() !== "");
    const res = validateBarChords(
      filled.map((r) => ({ symbol: r.symbol, beat: Number(r.beat) })),
      beatsPerBar,
    );
    if (!res.ok) {
      // Map issue indexes back to the visible rows.
      const map = rows.map((r, i) => (r.symbol.trim() !== "" ? i : -1)).filter((i) => i >= 0);
      setIssues(res.issues.map((x) => ({ ...x, index: map[x.index] })));
      return;
    }
    setIssues([]);
    setRows(res.chords.map((c) => ({ symbol: c.symbol, beat: String(c.beat) })));
    onApply(res.chords, lyrics);
  };

  const nextFreeBeat = () => {
    const used = new Set(rows.map((r) => Number(r.beat)));
    for (let b = 1; b <= beatsPerBar; b++) if (!used.has(b)) return b;
    return beatsPerBar;
  };

  return (
    <form
      className="flex flex-col gap-3 rounded-xl border bg-card p-4"
      onSubmit={(e) => {
        e.preventDefault();
        apply();
      }}
      aria-label={`Edit bar ${measure}`}
    >
      <div className="flex items-center justify-between">
        <h3 className="text-sm font-semibold">Bar {measure}</h3>
        <Button type="button" variant="ghost" size="icon-xs" onClick={onClose} aria-label="Close bar editor">
          <X aria-hidden />
        </Button>
      </div>
      {rows.length === 0 && <p className="text-xs text-muted-foreground">No chords: the bar prints as a rest. Add a chord to fill it.</p>}
      <ul className="flex flex-col gap-2">
        {rows.map((r, i) => {
          const issue = issues.find((x) => x.index === i);
          return (
            <li key={i} className="flex flex-col gap-1">
              <div className="flex items-end gap-2">
                <div className="flex flex-1 flex-col gap-1">
                  {i === 0 && <Label htmlFor={`chord-${i}`}>Chord</Label>}
                  <Input
                    id={`chord-${i}`}
                    value={r.symbol}
                    maxLength={16}
                    autoComplete="off"
                    spellCheck={false}
                    placeholder="e.g. Am7, C/E"
                    aria-invalid={Boolean(issue)}
                    aria-describedby={issue ? `chord-err-${i}` : undefined}
                    onChange={(e) => setRows((rs) => rs.map((x, j) => (j === i ? { ...x, symbol: e.target.value } : x)))}
                  />
                </div>
                <div className="flex w-20 flex-col gap-1">
                  {i === 0 && <Label htmlFor={`beat-${i}`}>Beat</Label>}
                  <Input
                    id={`beat-${i}`}
                    type="number"
                    min={1}
                    max={beatsPerBar + 0.5}
                    step={0.5}
                    value={r.beat}
                    onChange={(e) => setRows((rs) => rs.map((x, j) => (j === i ? { ...x, beat: e.target.value } : x)))}
                  />
                </div>
                <Button type="button" variant="ghost" size="icon-sm" aria-label="Remove chord" onClick={() => setRows((rs) => rs.filter((_, j) => j !== i))}>
                  <Trash2 aria-hidden />
                </Button>
              </div>
              {issue && (
                <p id={`chord-err-${i}`} className="text-xs text-destructive">
                  {issue.message}
                </p>
              )}
            </li>
          );
        })}
      </ul>
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="self-start"
        disabled={rows.length >= beatsPerBar * 2}
        onClick={() => setRows((rs) => [...rs, { symbol: "", beat: String(nextFreeBeat()) }])}
      >
        <Plus aria-hidden /> Add chord
      </Button>
      <div className="flex flex-col gap-1">
        <Label htmlFor="bar-lyrics">Lyrics (optional)</Label>
        <Input id="bar-lyrics" value={lyrics} maxLength={500} onChange={(e) => setLyrics(e.target.value)} />
        <p className="text-xs text-muted-foreground">Only add lyrics you have the right to print.</p>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" size="sm">
          <Check aria-hidden /> Apply
        </Button>
        <Button type="button" variant="outline" size="sm" onClick={onInsertAfter}>
          Insert bar after
        </Button>
        <Button type="button" variant="destructive" size="sm" onClick={onDelete}>
          Delete bar
        </Button>
      </div>
    </form>
  );
}
