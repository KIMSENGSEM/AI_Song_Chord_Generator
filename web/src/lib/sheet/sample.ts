/**
 * A realistic demo document (32 bars, Dm–Bb–F–C) used by tests and by render checks.
 * Not used at runtime and never shown to users as analysis output.
 */
import { parseMelodyText } from "./melody";
import { parseSheetDocument, type Bar, type SheetDocument } from "./model";

const loop = ["Dm", "Bb", "F", "C"];

function bars(prefix: string, count: number, chords: (i: number) => { symbol: string; beat: number }[], lyrics?: string[]) {
  return Array.from({ length: count }, (_, i) => ({
    id: `${prefix}${i + 1}`,
    chords: chords(i),
    ...(lyrics?.[i] ? { lyrics: lyrics[i] } : {}),
  }));
}

export function sampleSheet(): SheetDocument {
  return parseSheetDocument({
    schemaVersion: 1,
    title: "Northern Lights",
    artist: "Demo Band",
    key: { tonic: "D", mode: "minor" },
    transpose: 0,
    bpm: 96,
    timeSignature: { beats: 4, beatUnit: 4 },
    layout: { orientation: "PORTRAIT", barsPerSystem: 4, accidentals: "auto", fontScale: 1 },
    sections: [
      { id: "intro", kind: "INTRO", label: "Intro", repeat: 1, bars: bars("i", 4, (i) => [{ symbol: loop[i], beat: 1 }]) },
      {
        id: "verse",
        kind: "VERSE",
        label: "Verse",
        repeat: 2,
        bars: bars(
          "v",
          8,
          (i) => (i === 7 ? [{ symbol: "C", beat: 1 }, { symbol: "C/E", beat: 3 }] : [{ symbol: loop[i % 4], beat: 1 }]),
          ["Walking out", "under the", "northern", "sky", "", "", "", ""],
        ),
      },
      {
        id: "chorus",
        kind: "CHORUS",
        label: "Chorus",
        repeat: 1,
        bars: bars("c", 8, (i) =>
          i % 2 === 0
            ? [{ symbol: ["Bb", "F", "Gm7", "Asus4"][i / 2], beat: 1 }, { symbol: ["C", "Dm", "Bbmaj7", "A7"][i / 2], beat: 3 }]
            : [{ symbol: ["F/A", "C", "F", "Dm"][(i - 1) / 2], beat: 1 }],
        ),
      },
      { id: "bridge", kind: "BRIDGE", label: "Bridge", repeat: 1, bars: bars("b", 8, (i) => (i === 3 ? [] : [{ symbol: ["Gm", "Dm", "Eb", "", "Gm", "Dm", "Em7b5", "A7"][i], beat: 1 }])) },
      { id: "outro", kind: "OUTRO", label: "Outro", repeat: 1, bars: bars("o", 4, (i) => [{ symbol: loop[i], beat: 1 }]) },
    ],
  });
}

/** One bar of the lead-sheet sample: chords "Sym@beat", melody in the bar editor's text syntax. */
interface SampleBar {
  chords?: string[];
  melody?: string;
  extra?: Partial<Bar>;
}

function leadBar(i: number, b: SampleBar): Bar {
  const chords = (b.chords ?? []).map((c) => {
    const [symbol, beat] = c.split("@");
    return { symbol, beat: beat ? Number(beat) : 1 };
  });
  const bar: Bar = { id: `ls${i + 1}`, chords, ...b.extra };
  if (b.melody) {
    const parsed = parseMelodyText(b.melody);
    if (!parsed.ok) throw new Error(`Sample bar ${i + 1}: ${parsed.issues[0].message}`);
    bar.melody = parsed.melody;
  }
  return bar;
}

/**
 * Demo lead sheet modelled on docs/reference/leadsheet-sample.jpg (first 24 bars, melody approximated):
 * Khmer title/composer/lyric syllables, "Slow", D minor (1 flat), common time, melody with beams/ties/dots,
 * a bar-level repeat with 1st/2nd endings, segno, coda, rehearsal marks, fermata, credit line, cream paper.
 * Used by tests and render checks without audio; never shown to users as analysis output.
 */
export function leadSheetSample(): SheetDocument {
  const bars: SampleBar[] = [
    { melody: "r/8 A4/8:ខ្ញុំ Bb4/8 D5/8 E4/8 E4/8 F4/8 G4/8" },
    { chords: ["F", "Dm@3"], melody: "A4/4 Bb4/8 D5/8 F4/8 F4/8 G4/8 A4/8" },
    { chords: ["Gm", "Am@3"], melody: "Bb4/4. A4/8 Bb4/8 A4/8 G4/8 F4/8" },
    { chords: ["Dm"], melody: "D4/1~" },
    { chords: ["Dm"], melody: "D4/4 r/4 r/2" },
    { chords: ["Dm", "Bb@3"], extra: { repeatStart: true, text: "Ch" } },
    { chords: ["Gm", "F@3"] },
    { chords: ["Gm", "C7@3"], melody: "r/8 C5/8 A4/8 G4/8 G4/2" },
    { chords: ["F", "A@3"] },
    { chords: ["Dm", "C7@3"] },
    { chords: ["F", "Am@3"], extra: { volta: [1] } },
    { chords: ["A"], melody: "r/4 A4/8 C#5/8 E5/8 G5/8 F5/8 E5/8", extra: { volta: [1] } },
    { chords: ["Dm"], melody: "D5/4!acc r/4 r/2", extra: { volta: [1], repeatEnd: 2 } },
    { chords: ["F", "A@3"], extra: { volta: [2] } },
    { chords: ["Dm"], melody: "r/8 D5/8 E5/8 D5/8 C5/8 A4/8 G4/8 E4/8", extra: { volta: [2] } },
    { chords: ["F6"], melody: "D4/2 r/2", extra: { rehearsal: "R", marks: ["segno"] } },
    { chords: ["Dm", "C7@3"] },
    { chords: ["Am"] },
    { chords: ["Dm", "C@3"] },
    { chords: ["F"], melody: "C5/4.:ខ្ញុំ D5/8 C5/8 B4/8 A4/8 G4/8" },
    { chords: ["Dm7"], melody: "A4/1" },
    { chords: ["Dm"], melody: "C5/4. D5/8 C5/8 B4/8 A4/8 G4/8", extra: { marks: ["coda"] } },
    { chords: ["F"], melody: "A4/2!acc r/2", extra: { rehearsal: "3" } },
    { chords: ["Dm"], melody: "D4/1", extra: { marks: ["fermata"] } },
  ];
  return parseSheetDocument({
    schemaVersion: 1,
    title: "កន្សែងអូនប៉ាក់ជូនបងយោធា",
    composer: "ម៉េង កែវពេជ្ជតា",
    credit: "Sok Vannak .10.10.2025",
    tempoText: "Slow",
    key: { tonic: "D", mode: "minor" },
    transpose: 0,
    timeSignature: { beats: 4, beatUnit: 4 },
    layout: { orientation: "LANDSCAPE", barsPerSystem: 8, accidentals: "auto", fontScale: 1, style: "leadsheet", paper: "cream", showMelody: true },
    sections: [{ id: "song", kind: "OTHER", label: "Song", repeat: 1, bars: bars.map((b, i) => leadBar(i, b)) }],
  });
}
