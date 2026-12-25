"use client";

import { useState } from "react";
import { Check, Plus, Trash2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { validateBarChords, type BarPatch, type ChordInputIssue } from "@/lib/sheet/edit";
import { formatMelodyText, melodyFit, parseMelodyText } from "@/lib/sheet/melody";
import { BAR_MARKS, type Bar, type BarMark, type SheetDocument } from "@/lib/sheet/model";
import { MARK_LABELS } from "@/lib/sheet/symbols";

interface Row {
  symbol: string;
  beat: string;
}


const selectClass = "h-8 rounded-lg border border-input bg-transparent px-2 text-sm";

/** Parse "1" / "1, 2" into volta numbers; null when invalid. */
function parseVolta(text: string): number[] | null {
  const t = text.trim();
  if (!t) return [];
  const nums = t.split(/[\s,.]+/).filter(Boolean).map(Number);
  if (nums.length > 4 || nums.some((n) => !Number.isInteger(n) || n < 1 || n > 8)) return null;
  return nums;
}

/** Edit one bar: chords (symbol + beat), melody, lyric line and lead-sheet marks. Commits only valid input. */
export function BarEditor({
  bar,
  measure,
  beatsPerBar,
  timeSignature,
  onApply,
  onClose,
  onDelete,
  onInsertAfter,
}: {
  bar: Bar;
  measure: number;
  beatsPerBar: number;
  timeSignature: SheetDocument["timeSignature"];
  onApply: (patch: BarPatch) => void;
  onClose: () => void;
  onDelete: () => void;
  onInsertAfter: () => void;
}) {
  const [rows, setRows] = useState<Row[]>(() => bar.chords.map((c) => ({ symbol: c.symbol, beat: String(c.beat) })));
  const [lyrics, setLyrics] = useState(bar.lyrics ?? "");
  const [issues, setIssues] = useState<ChordInputIssue[]>([]);
  const [melody, setMelody] = useState(() => formatMelodyText(bar.melody));
  const [melodyError, setMelodyError] = useState<string | null>(null);
  const [marks, setMarks] = useState<BarMark[]>(bar.marks ?? []);
  const [volta, setVolta] = useState((bar.volta ?? []).join(", "));
  const [rehearsal, setRehearsal] = useState(bar.rehearsal ?? "");
  const [text, setText] = useState(bar.text ?? "");
  const [cue, setCue] = useState(bar.cue ?? "");
  const [simile, setSimile] = useState(Boolean(bar.simile));
  const [simile2, setSimile2] = useState(Boolean(bar.simile2));
  const [doubleBarEnd, setDoubleBarEnd] = useState(Boolean(bar.doubleBarEnd));
  const [repeatStart, setRepeatStart] = useState(Boolean(bar.repeatStart));
  const [repeatEnd, setRepeatEnd] = useState(bar.repeatEnd ?? 0);

  const parsedMelody = melody.trim() ? parseMelodyText(melody) : null;
  const fit = parsedMelody?.ok ? melodyFit(parsedMelody.melody, timeSignature) : null;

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
    if (parsedMelody && !parsedMelody.ok) {
      setMelodyError(parsedMelody.issues.map((x) => x.message).join(" "));
      return;
    }
    const voltaNums = parseVolta(volta);
    if (voltaNums === null) {
      setMelodyError("Ending numbers must be 1–8, e.g. 1 or 1, 2.");
      return;
    }
    setMelodyError(null);
    setRows(res.chords.map((c) => ({ symbol: c.symbol, beat: String(c.beat) })));
    onApply({
      chords: res.chords,
      lyrics,
      melody: parsedMelody?.ok ? parsedMelody.melody : null,
      marks,
      volta: voltaNums,
      rehearsal: rehearsal.trim() || null,
      text: text.trim() || null,
      cue: cue.trim() || null,
      simile,
      simile2,
      doubleBarEnd,
      repeatStart,
      repeatEnd: repeatEnd >= 2 ? repeatEnd : null,
    });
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
        <Label htmlFor="bar-melody">Melody (optional)</Label>
        <Input
          id="bar-melody"
          value={melody}
          autoComplete="off"
          spellCheck={false}
          placeholder="e.g. D5/8 F5/8 A5/4 r/2"
          className="font-mono"
          aria-invalid={Boolean(parsedMelody && !parsedMelody.ok)}
          aria-describedby="bar-melody-help"
          onChange={(e) => {
            setMelody(e.target.value);
            setMelodyError(null);
          }}
        />
        <p id="bar-melody-help" className="text-xs text-muted-foreground">
          Notes separated by spaces: <code>pitch/length</code>. Pitch C2–B6 with # or b (<code>Bb4</code>, <code>F#5</code>) or <code>r</code> for a rest.
          Length <code>1</code> whole, <code>2</code> half, <code>4</code> quarter, <code>8</code> eighth, <code>16</code> sixteenth. Add <code>.</code> for a dot,{" "}
          <code>~</code> to tie to the next note, <code>!acc</code> <code>!stacc</code> (staccato) <code>!ten</code> <code>!ferm</code> (fermata) for articulations and{" "}
          <code>:word</code> for a lyric syllable (use _ for spaces). Example: <code>A4/4.:ខ្ញុំ Bb4/8 D5/2~</code>. Write the pitch you play: ♯ ♭ ♮ are printed against the key automatically (B4 in F major prints B♮).
        </p>
        {parsedMelody && !parsedMelody.ok && (
          <p className="text-xs text-destructive" role="alert">
            {parsedMelody.issues[0].message}
          </p>
        )}
        {fit && !fit.ok && (
          <p className="text-xs text-amber-600 dark:text-amber-400" role="status">
            The notes add up to {fit.actual} quarter beats; this bar holds {fit.expected}. It still prints, but check the rhythm.
          </p>
        )}
        {melodyError && (
          <p className="text-xs text-destructive" role="alert">
            {melodyError}
          </p>
        )}
      </div>
      <fieldset className="flex flex-col gap-2 rounded-lg border p-3">
        <legend className="px-1 text-xs font-medium">Lead-sheet marks</legend>
        <div className="grid grid-cols-2 gap-x-3 gap-y-1.5 sm:grid-cols-4">
          {BAR_MARKS.map((m) => (
            <label key={m} className="flex items-center gap-1.5 text-xs">
              <input
                type="checkbox"
                className="accent-primary"
                checked={marks.includes(m)}
                disabled={!marks.includes(m) && marks.length >= 4}
                onChange={(e) => setMarks((ms) => (e.target.checked ? [...ms, m] : ms.filter((x) => x !== m)))}
              />
              {MARK_LABELS[m]}
            </label>
          ))}
        </div>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
          <div className="flex flex-col gap-1">
            <Label htmlFor="bar-volta" className="text-xs">
              Ending (volta)
            </Label>
            <Input id="bar-volta" value={volta} placeholder="1 or 1, 2" maxLength={12} onChange={(e) => setVolta(e.target.value)} />
          </div>
          <div className="flex flex-col gap-1">
            <Label htmlFor="bar-rehearsal" className="text-xs">
              Rehearsal mark
            </Label>
            <Input id="bar-rehearsal" value={rehearsal} placeholder="A, B, 3…" maxLength={4} onChange={(e) => setRehearsal(e.target.value)} />
          </div>
          <div className="flex flex-col gap-1">
            <Label htmlFor="bar-text" className="text-xs">
              Text above staff
            </Label>
            <Input id="bar-text" value={text} placeholder="Ch, Solo, rit." maxLength={40} onChange={(e) => setText(e.target.value)} />
          </div>
          <div className="flex flex-col gap-1">
            <Label htmlFor="bar-cue" className="text-xs">
              Cue below staff
            </Label>
            <Input id="bar-cue" value={cue} placeholder="OR+VIO, BASS" maxLength={40} onChange={(e) => setCue(e.target.value)} />
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-4 text-xs">
          <label className="flex items-center gap-1.5">
            <input type="checkbox" className="accent-primary" checked={repeatStart} onChange={(e) => setRepeatStart(e.target.checked)} />
            Repeat starts here
          </label>
          <label className="flex items-center gap-1.5">
            <input
              type="checkbox"
              className="accent-primary"
              checked={simile}
              onChange={(e) => {
                setSimile(e.target.checked);
                if (e.target.checked) setSimile2(false);
              }}
              aria-describedby="bar-simile-help"
            />
            Repeat previous bar (%)
          </label>
          <label className="flex items-center gap-1.5">
            <input
              type="checkbox"
              className="accent-primary"
              checked={simile2}
              onChange={(e) => {
                setSimile2(e.target.checked);
                if (e.target.checked) setSimile(false);
              }}
              aria-describedby="bar-simile-help"
            />
            Repeat previous 2 bars (𝄎, this bar + next)
          </label>
          <label className="flex items-center gap-1.5">
            <input type="checkbox" className="accent-primary" checked={doubleBarEnd} onChange={(e) => setDoubleBarEnd(e.target.checked)} />
            Double barline at the end
          </label>
          <label className="flex items-center gap-1.5">
            Repeat ends here
            <select className={selectClass} value={repeatEnd} onChange={(e) => setRepeatEnd(Number(e.target.value))}>
              <option value={0}>no</option>
              {[2, 3, 4, 5, 6, 7, 8].map((n) => (
                <option key={n} value={n}>
                  play {n}×
                </option>
              ))}
            </select>
          </label>
        </div>
        <p className="text-xs text-muted-foreground">Consecutive bars with the same ending number share one bracket.</p>
        <p id="bar-simile-help" className="text-xs text-muted-foreground">
          “Repeat previous bar” prints the % sign in the staff instead of notes; chords above still print. A chord can also be written as % or held as “G •–”.
        </p>
      </fieldset>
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
