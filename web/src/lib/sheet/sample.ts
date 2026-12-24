/**
 * A realistic demo document (32 bars, Dm–Bb–F–C) used by tests and by render checks.
 * Not used at runtime and never shown to users as analysis output.
 */
import { parseSheetDocument, type SheetDocument } from "./model";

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
