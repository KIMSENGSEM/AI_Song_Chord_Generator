import type { AnalysisSummary } from "./types";

/** Escape text for Telegram's HTML parse mode. */
export function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

const SECTION_LABEL: Record<string, string> = {
  INTRO: "Intro",
  VERSE: "Verse",
  PRE_CHORUS: "Pre-chorus",
  CHORUS: "Chorus",
  BRIDGE: "Bridge",
  SOLO: "Solo",
  OUTRO: "Outro",
  OTHER: "Section",
};

/** Collapse consecutive repeats: [C, C, G, G, Am] → [C, G, Am]. */
export function dedupeConsecutive(chords: string[]): string[] {
  return chords.filter((c, i) => i === 0 || c !== chords[i - 1]);
}

/** Multi-line HTML summary of an analysis: key, tempo, meter and the main progressions. */
export function formatAnalysisSummary(title: string, s: AnalysisSummary): string {
  const lines = [`🎵 <b>${escapeHtml(title)}</b> is ready.`, ""];
  if (s.keySignature) lines.push(`Key: <b>${escapeHtml(s.keySignature)}</b>`);
  if (s.bpm != null) lines.push(`Tempo: <b>${Math.round(s.bpm)} BPM</b>`);
  if (s.timeSignature) lines.push(`Time: <b>${escapeHtml(s.timeSignature)}</b>`);

  const seen = new Set<string>();
  const progressions: string[] = [];
  for (const p of s.progressions) {
    const chords = dedupeConsecutive(p.chords).slice(0, 12).join(" ");
    if (!chords) continue;
    const label = `${SECTION_LABEL[p.section] ?? "Section"}${p.ordinal > 1 ? ` ${p.ordinal}` : ""}`;
    const sig = `${p.section}:${chords}`;
    if (seen.has(sig)) continue; // repeated chorus etc.
    seen.add(sig);
    progressions.push(`${escapeHtml(label)}: <code>${escapeHtml(chords)}</code>`);
    if (progressions.length >= 5) break;
  }
  if (progressions.length) {
    lines.push("", "<b>Progression</b>", ...progressions);
  } else if (s.chords.length) {
    lines.push("", `<b>Chords</b>: <code>${escapeHtml(dedupeConsecutive(s.chords).slice(0, 16).join(" "))}</code>`);
  }
  if (!s.keySignature && s.bpm == null && !progressions.length && !s.chords.length) {
    lines.push("No chords were detected in this recording.");
  }
  return lines.join("\n");
}
