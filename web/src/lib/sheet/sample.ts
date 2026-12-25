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

function leadBar(i: number, b: SampleBar, prefix = "ls"): Bar {
  const chords = (b.chords ?? []).map((c) => {
    const [symbol, beat] = c.split("@");
    return { symbol, beat: beat ? Number(beat) : 1 };
  });
  const bar: Bar = { id: `${prefix}${i + 1}`, chords, ...b.extra };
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

/**
 * Demo in the style of the handwritten Khmer lead sheet (second reference, first ~4 systems, melody
 * approximated): one-line header with Khmer labels (arranger · contact note · ♩ = 103 · title · singer),
 * G major, 4/4, two chords per bar, "%" chords and simile bars, cues below the staff ("OR+VIO", "BASS",
 * "VIO"), held chords "G •–", a bar repeat with 1st/2nd endings, segno, coda and empty bars.
 * The arranger, contact note and title are placeholders (not copied from the reference).
 * Used by tests and render checks; never shown to users as analysis output.
 */
export function handwrittenStyleSample(): SheetDocument {
  const bars: SampleBar[] = [
    // System 1
    { chords: ["G"], melody: "G4/4 D4/8 G4/8 B4/4 B4/8 D5/8", extra: { cue: "OR+VIO" } },
    { chords: ["C"], melody: "E5/4 G4/8 B4/8 D5/4 D5/8 E5/8" },
    { chords: ["D7"], melody: "F#5/4 A5/8 G5/8 F#5/8 F#5/8 E5/8 F#5/8" },
    { chords: ["G", "C@3"], melody: "G5/1~" },
    { chords: ["G •–"], melody: "G5/4 r/4 r/2" },
    { chords: ["G", "D7@3"], extra: { repeatStart: true } },
    { chords: ["G", "B7@3"] },
    { chords: ["Em"], melody: "r/4 r/8 B4/8 E5/8 D5/8 E4/8 D4/8" },
    // System 2
    { chords: ["Em"], melody: "E4/1", extra: { cue: "BASS" } },
    { chords: ["C"] },
    { chords: ["D7"] },
    { chords: ["G"], melody: "G4/4. D4/8 B4/4 B4/8 D5/8", extra: { volta: [1] } },
    { chords: ["G •–"], melody: "G4/4 r/4 r/2", extra: { volta: [1], repeatEnd: 2 } },
    { chords: ["G"], melody: "r/4 r/8 B4/8 B4/8 D5/8 D5/8 G4/8", extra: { volta: [2] } },
    { chords: ["G •–"], melody: "G4/4 r/4 r/2", extra: { volta: [2] } },
    { chords: ["G"], extra: { marks: ["segno"] } },
    { chords: ["G", "B7@3"] },
    // System 3
    { chords: ["Em"], melody: "r/4 r/8 B4/8 B4/8 B4/8 G4/8 D5/8" },
    { chords: ["%"], melody: "E5/1" },
    { extra: { simile: true } },
    { chords: ["Em", "A7@3"] },
    { chords: ["D7"], melody: "r/4 C5/8 B4/8 A4/8 A4/8 F#4/8 F#4/8" },
    { chords: ["D •–"], melody: "D4/4 r/4 r/2", extra: { doubleBarEnd: true } },
    { chords: ["G", "D7@3"] },
    { chords: ["G", "B7@3"] },
    { chords: ["Em"] },
    // System 4
    { chords: ["Em"] },
    { chords: ["C"] },
    { chords: ["D7"] },
    { chords: ["G"], melody: "r/4 B4/8 D5/8 D5/8 E5/8 G5/8 A5/8", extra: { marks: ["coda"] } },
    { chords: ["G •–"], melody: "G5/4 D4/4 E4/4 F#4/4", extra: { cue: "VIO" } },
  ];
  return parseSheetDocument({
    schemaVersion: 1,
    title: "ចម្រៀងគំរូ",
    titleLabel: "បទ",
    arranger: "Arranger name",
    arrangerLabel: "សម្រួលតន្ត្រី",
    headerNote: "Tel: 000 000 000",
    singer: "BOL.BEGAIN",
    singerLabel: "ច្រៀង",
    key: { tonic: "G", mode: "major" },
    transpose: 0,
    bpm: 103,
    timeSignature: { beats: 4, beatUnit: 4 },
    layout: {
      orientation: "LANDSCAPE",
      barsPerSystem: 8,
      accidentals: "auto",
      fontScale: 1,
      style: "leadsheet",
      paper: "white",
      header: "line",
      tempoMark: true,
      showMelody: true,
    },
    sections: [{ id: "song", kind: "OTHER", label: "Song", repeat: 1, bars: bars.map((b, i) => leadBar(i, b, "hw")) }],
  });
}

/**
 * Showcase of every symbol in the symbol guide (a symbol demo, not a playable arrangement): repeat section
 * (start/end repeat), 1st/2nd endings, double barline, segno, To Coda, D.S. al Coda, coda, D.S., D.C.,
 * D.C. al Fine, Fine, % (one-bar repeat), 𝄎 (two-bar repeat), fermata (bar mark and note), rests, ♯ ♭ ♮
 * (F major: B4 prints a natural, the later Bb4 a flat), staccato and a tie.
 * Used by tests and render checks; never shown to users as analysis output.
 */
export function symbolsSample(): SheetDocument {
  const bars: SampleBar[] = [
    { chords: ["F"], melody: "F4/4 A4/4 C5/4!stacc C5/4!stacc", extra: { repeatStart: true } },
    { chords: ["Bb"], melody: "D5/2~ D5/4 r/4" },
    { chords: ["C7"], melody: "E4/4 B4/4 Bb4/4 F#4/4" },
    { chords: ["F"], melody: "F4/2 r/2", extra: { volta: [1], repeatEnd: 2 } },
    { chords: ["F"], melody: "A4/1", extra: { volta: [2], doubleBarEnd: true } },
    { chords: ["Dm"], melody: "D5/4 C5/4 A4/2", extra: { marks: ["segno"] } },
    { chords: ["Gm"], extra: { simile: true } },
    { chords: ["C7"], extra: { simile2: true } },
    {},
    { chords: ["F"], melody: "A4/2 G4/2", extra: { marks: ["toCoda"] } },
    { chords: ["Bb"], melody: "Bb4/1", extra: { marks: ["dsAlCoda"], doubleBarEnd: true } },
    { chords: ["F"], melody: "C5/1!ferm", extra: { marks: ["coda"] } },
    { chords: ["C7"], melody: "E4/2 r/2", extra: { marks: ["fine"] } },
    { chords: ["Dm"], melody: "r/1", extra: { marks: ["ds"] } },
    { chords: ["Gm"], melody: "G4/2 r/4 r/4", extra: { marks: ["dc"] } },
    { chords: ["F"], melody: "F4/1", extra: { marks: ["dcAlFine", "fermata"] } },
  ];
  return parseSheetDocument({
    schemaVersion: 1,
    title: "Symbols demo · សញ្ញាភ្លេង",
    composer: "Symbol guide sample",
    tempoText: "Moderato",
    key: { tonic: "F", mode: "major" },
    transpose: 0,
    bpm: 96,
    timeSignature: { beats: 4, beatUnit: 4 },
    layout: { orientation: "PORTRAIT", barsPerSystem: 4, accidentals: "auto", fontScale: 1, style: "leadsheet", paper: "white", tempoMark: true, showMelody: true },
    sections: [{ id: "song", kind: "OTHER", label: "Song", repeat: 1, bars: bars.map((b, i) => leadBar(i, b, "sy")) }],
  });
}
