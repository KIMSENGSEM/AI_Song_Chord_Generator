import { describe, expect, it } from "vitest";
import { melodyNoteSchema, type MelodyNote } from "@/lib/sheet/model";
import type { MelodyEventResult } from "./engine";
import {
  chooseOctaveShift,
  placeOctaves,
  transcribeMelody,
  keyAccidentals,
  melodyUnits,
  quantizeMelody,
  quantizePosition,
  spellMidi,
  splitIntoValues,
} from "./melody-quantize";

// 120 BPM: beat 500 ms, 16th = 125 ms; 4/4 bar = 2000 ms.
const S16 = 125;
const grid44 = (bars = 8) => ({ barStarts: Array.from({ length: bars }, (_, i) => i * 2000), barLen: 2000, unitsPerBar: 16 });
const grid34 = (bars = 8) => ({ barStarts: Array.from({ length: bars }, (_, i) => i * 1500), barLen: 1500, unitsPerBar: 12 });
const ev = (start16: number, len16: number, midi: number): MelodyEventResult => ({
  startMs: start16 * S16,
  endMs: (start16 + len16) * S16,
  midi,
});
const fmt = (notes: MelodyNote[]) =>
  notes.map((n) => `${n.pitch ?? "r"}/${n.duration}${".".repeat(n.dots)}${n.tie ? "~" : ""}`).join(" ");

/** Deterministic PRNG (mulberry32) so the property test is reproducible. */
function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe("quantizePosition", () => {
  it("snaps to 16ths but prefers 8ths when ambiguous", () => {
    expect(quantizePosition(0.1)).toBe(0);
    expect(quantizePosition(0.6)).toBe(0); // between 0 and 1: 8th wins
    expect(quantizePosition(0.7)).toBe(1); // clearly on the 16th
    expect(quantizePosition(1.0)).toBe(1);
    expect(quantizePosition(1.4)).toBe(2);
    expect(quantizePosition(2.9)).toBe(3);
  });
});

describe("splitIntoValues", () => {
  it("uses single standard values where possible", () => {
    expect(splitIntoValues(0, 16).map((v) => v.duration + ".".repeat(v.dots))).toEqual(["1"]);
    expect(splitIntoValues(0, 12).map((v) => v.duration + ".".repeat(v.dots))).toEqual(["2."]);
    expect(splitIntoValues(4, 6).map((v) => v.duration + ".".repeat(v.dots))).toEqual(["4."]);
    expect(splitIntoValues(2, 16 - 2).map((v) => v.units)).toEqual([6, 8]); // syncopated dotted quarter, then beat 3
    expect(splitIntoValues(1, 15).map((v) => v.units)).toEqual([3, 12]); // off-8th start is realigned at beat 2
  });

  it("always sums to the requested length", () => {
    for (let pos = 0; pos < 16; pos++) for (let len = 1; pos + len <= 16; len++) {
      expect(splitIntoValues(pos, len).reduce((s, v) => s + v.units, 0)).toBe(len);
    }
  });
});

describe("spelling", () => {
  it("follows the key signature", () => {
    expect(spellMidi(70, { tonic: "F", mode: "major" })).toBe("Bb4");
    expect(spellMidi(70, { tonic: "D", mode: "minor" })).toBe("Bb4");
    expect(spellMidi(66, { tonic: "G", mode: "major" })).toBe("F#4");
    expect(spellMidi(66, { tonic: "E", mode: "minor" })).toBe("F#4");
    expect(spellMidi(63, { tonic: "Bb", mode: "major" })).toBe("Eb4");
    expect(spellMidi(61, { tonic: "A", mode: "major" })).toBe("C#4");
    expect(spellMidi(60, { tonic: "C", mode: "major" })).toBe("C4");
    expect(spellMidi(74, undefined)).toBe("D5");
  });

  it("spells the minor leading tone as a sharp", () => {
    expect(spellMidi(61, { tonic: "D", mode: "minor" })).toBe("C#4");
    expect(spellMidi(66, { tonic: "G", mode: "minor" })).toBe("F#4");
    expect(spellMidi(68, { tonic: "A", mode: "minor" })).toBe("G#4");
  });

  it("classifies keys", () => {
    expect(keyAccidentals({ tonic: "C", mode: "major" })).toBe("neutral");
    expect(keyAccidentals({ tonic: "A", mode: "minor" })).toBe("neutral");
    expect(keyAccidentals({ tonic: "G", mode: "minor" })).toBe("flats");
    expect(keyAccidentals({ tonic: "B", mode: "minor" })).toBe("sharps");
    expect(keyAccidentals({ tonic: "F#", mode: "major" })).toBe("sharps");
    expect(keyAccidentals({ tonic: "Eb", mode: "major" })).toBe("flats");
  });
});

describe("chooseOctaveShift", () => {
  it("keeps a melody that is mostly in D4–G5", () => {
    expect(chooseOctaveShift([62, 65, 69, 74, 50])).toBe(0);
  });
  it("moves a low (male) melody up an octave and a very high one down", () => {
    expect(chooseOctaveShift([50, 53, 55, 57, 60])).toBe(12);
    expect(chooseOctaveShift([86, 88, 91, 84])).toBe(-12);
  });
});

describe("quantizeMelody", () => {
  it("writes a simple 4/4 bar exactly", () => {
    const events = [ev(0, 4, 74), ev(4, 2, 72), ev(6, 2, 70), ev(8, 8, 69)];
    const bars = quantizeMelody(events, grid44(), { tonic: "D", mode: "minor" });
    expect(fmt(bars.get(0)!)).toBe("D5/4 C5/8 Bb4/8 A4/2");
  });

  it("ties a note across the barline", () => {
    const bars = quantizeMelody([ev(12, 8, 72), ev(20, 12, 74)], grid44(), { tonic: "C", mode: "major" });
    expect(fmt(bars.get(0)!)).toBe("r/2 r/4 C5/4~");
    expect(fmt(bars.get(1)!)).toBe("C5/4 D5/2.");
  });

  it("detailed mode: absorbs a one-16th gap into the previous note, an 8th gap stays a rest", () => {
    // Note ends one 16th early (typical of transcription) → legato; a real 8th gap stays a rest.
    const bars = quantizeMelody([ev(0, 3, 67), ev(4, 2, 69), ev(8, 4, 71)], grid44(), { tonic: "C", mode: "major" }, { resolution: 16 });
    expect(fmt(bars.get(0)!)).toBe("G4/4 A4/8 r/8 B4/4 r/4");
  });

  it("readable mode: an 8th gap between sung notes is absorbed (no 8th rests inside a phrase)", () => {
    const bars = quantizeMelody([ev(0, 3, 67), ev(4, 2, 69), ev(8, 4, 71)], grid44(), { tonic: "C", mode: "major" });
    expect(fmt(bars.get(0)!)).toBe("G4/4 A4/4 B4/4 r/4");
  });

  it("gives no melody to bars before the first note and after the last note's bar", () => {
    const bars = quantizeMelody([ev(16 * 2 + 4, 4, 72)], grid44(), undefined);
    expect([...bars.keys()]).toEqual([2]);
    expect(fmt(bars.get(2)!)).toBe("r/4 C5/4 r/2");
  });

  it("writes a whole-bar rest inside the melody", () => {
    const bars = quantizeMelody([ev(0, 16, 72), ev(32, 16, 74)], grid44(), undefined);
    expect(fmt(bars.get(1)!)).toBe("r/1");
  });

  it("handles 3/4", () => {
    const bars = quantizeMelody([ev(0, 4, 67), ev(4, 8, 69), ev(12, 12, 71)], grid34(), { tonic: "G", mode: "major" });
    expect(fmt(bars.get(0)!)).toBe("G4/4 A4/2");
    expect(fmt(bars.get(1)!)).toBe("B4/2.");
    for (const notes of bars.values()) expect(melodyUnits(notes)).toBe(12);
  });

  it("quantizes jittered times onto the grid and prefers 8ths", () => {
    // ~40 ms early/late onsets at 120 BPM.
    const events = [
      { startMs: 30, endMs: 480, midi: 72 },
      { startMs: 540, endMs: 760, midi: 74 }, // 8th on beat 2
      { startMs: 735, endMs: 990, midi: 76 }, // ambiguous between 16th 6 and 8th → 8th "and"
      { startMs: 1010, endMs: 1960, midi: 77 },
    ];
    const bars = quantizeMelody(events, { ...grid44(), barStarts: [0, 2000] }, { tonic: "C", mode: "major" });
    expect(fmt(bars.get(0)!)).toBe("C5/4 D5/8 E5/8 F5/2");
  });

  it("follows a drifting bar grid (bar lengths from downbeats)", () => {
    const grid = { barStarts: [0, 2000, 4200], barLen: 2100, unitsPerBar: 16 };
    // Second bar is 2200 ms long: beat 3 of bar 2 is at 2000 + 1100.
    const bars = quantizeMelody([{ startMs: 2000, endMs: 3100, midi: 72 }, { startMs: 3100, endMs: 4200, midi: 74 }], grid, undefined);
    expect(fmt(bars.get(1)!)).toBe("C5/2 D5/2");
  });

  it("makes overlapping events monophonic and drops duplicates on the same slot", () => {
    const bars = quantizeMelody([ev(0, 8, 72), ev(0, 4, 60), ev(4, 4, 74)], grid44(), undefined);
    expect(fmt(bars.get(0)!)).toBe("C5/4 D5/4 r/2");
  });

  it("shifts a low melody into the treble range", () => {
    const bars = quantizeMelody([ev(0, 8, 50), ev(8, 8, 53)], grid44(), { tonic: "D", mode: "minor" });
    expect(fmt(bars.get(0)!)).toBe("D4/2 F4/2");
  });

  it("ignores invalid events", () => {
    const bars = quantizeMelody(
      [{ startMs: NaN, endMs: 100, midi: 60 }, { startMs: 500, endMs: 400, midi: 60 }, ev(0, 4, 72)],
      grid44(),
      undefined,
    );
    expect(fmt(bars.get(0)!)).toBe("C5/4 r/4 r/2");
  });

  it("property: every bar sums exactly to the bar length, notes are schema-valid, ties join equal pitches", () => {
    const random = rng(12345);
    for (let trial = 0; trial < 300; trial++) {
      const three = random() < 0.3;
      const U = three ? 12 : 16;
      const nBars = 2 + Math.floor(random() * 6);
      const barLen = 1200 + random() * 1500;
      const barStarts: number[] = [];
      let t = random() * 500;
      for (let i = 0; i < nBars; i++) {
        barStarts.push(t);
        t += barLen * (0.9 + random() * 0.2); // tempo drift
      }
      const events: MelodyEventResult[] = [];
      let cur = barStarts[0] + random() * barLen;
      while (cur < t + barLen) {
        const dur = 40 + random() * barLen * 0.6;
        events.push({ startMs: cur, endMs: cur + dur, midi: 40 + Math.floor(random() * 50) });
        cur += dur * (random() < 0.2 ? 0.7 : 1) + (random() < 0.3 ? random() * 400 : 0);
      }
      const resolution = random() < 0.5 ? 8 : 16;
      const bars = quantizeMelody(events, { barStarts, barLen, unitsPerBar: U }, random() < 0.5 ? { tonic: "F", mode: "major" } : undefined, {
        resolution,
        gate: false,
      });
      expect(bars.size).toBeGreaterThan(0);
      const keys = [...bars.keys()];
      for (let i = 1; i < keys.length; i++) expect(keys[i]).toBe(keys[i - 1] + 1); // contiguous
      const flat: MelodyNote[] = [];
      for (const notes of bars.values()) {
        expect(melodyUnits(notes)).toBe(U);
        expect(notes.length).toBeLessThanOrEqual(64);
        for (const n of notes) {
          expect(() => melodyNoteSchema.parse(n)).not.toThrow();
          if (resolution === 8) expect(n.duration).not.toBe("16");
        }
        flat.push(...notes);
      }
      flat.forEach((n, i) => {
        if (n.tie) {
          expect(n.pitch).not.toBeNull();
          expect(flat[i + 1]?.pitch).toBe(n.pitch);
        }
      });
      expect(flat[flat.length - 1].tie).toBeFalsy();
    }
  });
});

describe("readable transcription of a real-world-like melody", () => {
  const mk = (startMs: number, endMs: number, midi: number, confidence = 0.7): MelodyEventResult => ({ startMs, endMs, midi, confidence });

  it("places octaves: a riff an octave below the vocal and single octave errors are folded onto the staff", () => {
    // Riff around E3–A3 (sounding), then a vocal phrase around A4 with two octave errors (E3, C#6).
    const riff = [52, 54, 56, 57, 56, 54, 52, 54].map((m, i) => mk(i * 500, i * 500 + 400, m));
    const vocal = [69, 71, 73, 57, 71, 69, 85, 69].map((m, i) => mk(6000 + i * 500, 6000 + i * 500 + 400, m));
    const placed = placeOctaves([...riff, ...vocal]);
    expect(placed.slice(0, 8)).toEqual([64, 66, 68, 69, 68, 66, 64, 66]);
    expect(placed.slice(8)).toEqual([69, 71, 73, 69, 71, 69, 73, 69]);
  });

  it("writes fragmented, jittery input as plain 8ths/quarters without 16ths or 8th rests", () => {
    // 120 BPM. Quarter notes sung as two fragments each, ending early, with ±40 ms jitter and blips.
    const events: MelodyEventResult[] = [];
    const pitches = [69, 71, 73, 71, 69, 66, 64, 66];
    pitches.forEach((m, i) => {
      const t = i * 500 + (i % 2 ? 35 : -30);
      events.push(mk(Math.max(0, t), t + 180, m), mk(t + 210, t + 380, m));
      if (i % 3 === 0) events.push(mk(t + 400, t + 450, m + 5, 0.5)); // 50 ms blip
    });
    const t = transcribeMelody(events, grid44(4), { tonic: "A", mode: "major" });
    expect(t.quality.ok).toBe(true);
    expect(fmt(t.bars.get(0)!)).toBe("A4/4 B4/4 C#5/4 B4/4");
    expect(fmt(t.bars.get(1)!)).toBe("A4/4 F#4/4 E4/4 F#4/4");
  });

  it("holds a note that ends on an off-beat 8th to the beat, and starts rests on beats", () => {
    const bars = quantizeMelody([ev(0, 2, 72), ev(12, 4, 74)], grid44(), undefined);
    expect(fmt(bars.get(0)!)).toBe("C5/4 r/4 r/4 D5/4");
    const bars2 = quantizeMelody([ev(2, 2, 72)], grid44(), undefined, { gate: false }); // a lone short note would be gated
    expect(fmt(bars2.get(0)!)).toBe("r/8 C5/8 r/4 r/2");
  });

  it("leaves out a dense, low-confidence bar but keeps its neighbours", () => {
    const events: MelodyEventResult[] = [mk(0, 1900, 69, 0.9)];
    for (let i = 0; i < 8; i++) events.push(mk(2000 + i * 250, 2000 + i * 250 + 200, i % 2 ? 64 : 71, 0.5)); // 8 jittery 8ths
    events.push(mk(4000, 5900, 71, 0.9));
    const t = transcribeMelody(events, grid44(4), undefined);
    expect(t.quality.gatedBars).toBe(1);
    expect(t.bars.has(1)).toBe(false);
    expect(fmt(t.bars.get(0)!)).toBe("A4/1");
    expect(fmt(t.bars.get(2)!)).toBe("B4/1");
  });

  it("omits the whole melody when it is unreliable, with a reason", () => {
    const events = Array.from({ length: 24 }, (_, i) => mk(i * 500, i * 500 + 400, 60 + ((i * 7) % 12), 0.32));
    const t = transcribeMelody(events, grid44(8), undefined);
    expect(t.quality.ok).toBe(false);
    expect(t.quality.reason).toMatch(/confidence/);
    expect(t.bars.size).toBe(0);
    // Without gates the bars are still produced (for inspection), the verdict stays.
    expect(transcribeMelody(events, grid44(8), undefined, { gate: false }).bars.size).toBeGreaterThan(0);
  });

  it("property (gated): bars still sum to the bar length and ties stay valid", () => {
    const random = rng(777);
    for (let trial = 0; trial < 200; trial++) {
      const barStarts = Array.from({ length: 8 }, (_, i) => i * 2000);
      const events: MelodyEventResult[] = [];
      let cur = random() * 500;
      while (cur < 16000) {
        const dur = 60 + random() * 700;
        events.push(mk(cur, cur + dur, 55 + Math.floor(random() * 25), 0.3 + random() * 0.7));
        cur += dur + (random() < 0.4 ? random() * 600 : 0);
      }
      const bars = quantizeMelody(events, { barStarts, barLen: 2000, unitsPerBar: 16 }, undefined);
      const keys = [...bars.keys()];
      for (let i = 0; i < keys.length; i++) {
        const notes = bars.get(keys[i])!;
        expect(melodyUnits(notes)).toBe(16);
        notes.forEach((n, j) => {
          expect(n.duration).not.toBe("16");
          if (!n.tie) return;
          const next = j + 1 < notes.length ? notes[j + 1] : bars.get(keys[i] + 1)?.[0];
          expect(next?.pitch).toBe(n.pitch);
        });
      }
    }
  });
});
