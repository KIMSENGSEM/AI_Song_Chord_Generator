"""Additive synthesis of chord progressions with known ground truth (test fixtures only)."""

from __future__ import annotations

import numpy as np

SR = 22050
PCS = {"C": 0, "C#": 1, "Db": 1, "D": 2, "D#": 3, "Eb": 3, "E": 4, "F": 5, "F#": 6, "Gb": 6,
       "G": 7, "G#": 8, "Ab": 8, "A": 9, "A#": 10, "Bb": 10, "B": 11}
QUALITY_INTERVALS = {
    "MAJOR": (0, 4, 7), "MINOR": (0, 3, 7), "DOMINANT_7": (0, 4, 7, 10), "MAJOR_7": (0, 4, 7, 11),
    "MINOR_7": (0, 3, 7, 10), "DIMINISHED": (0, 3, 6), "AUGMENTED": (0, 4, 8), "SUS2": (0, 2, 7),
    "SUS4": (0, 5, 7),
}
SUFFIX = {"MAJOR": "", "MINOR": "m", "DOMINANT_7": "7", "MAJOR_7": "maj7", "MINOR_7": "m7",
          "DIMINISHED": "dim", "AUGMENTED": "aug", "SUS2": "sus2", "SUS4": "sus4"}


def parse(symbol: str) -> tuple[int, str]:
    root = symbol[:2] if len(symbol) > 1 and symbol[1] in "#b" else symbol[:1]
    suffix = symbol[len(root):]
    quality = {v: k for k, v in SUFFIX.items()}[suffix]
    return PCS[root], quality


def tone(freq: float, n: int, amp: float, n_harm: int = 6, rng: np.random.Generator | None = None) -> np.ndarray:
    t = np.arange(n) / SR
    out = np.zeros(n)
    for h in range(1, n_harm + 1):
        if freq * h > SR / 2 - 500:
            break
        phase = rng.uniform(0, 2 * np.pi) if rng is not None else 0.0
        out += (1.0 / h) * np.sin(2 * np.pi * freq * h * t + phase)
    # attack/release envelope to avoid clicks; slow decay like a plucked/struck string
    env = np.minimum(1.0, t / 0.01) * np.exp(-t * 0.6)
    rel = int(0.03 * SR)
    if n > rel:
        env[-rel:] *= np.linspace(1, 0, rel)
    return amp * out * env


def midi_hz(m: float) -> float:
    return 440.0 * 2 ** ((m - 69) / 12)


def render_progression(
    chords: list[tuple[str, float]],
    bpm: float,
    beats_per_bar: int = 4,
    click: bool = True,
    bass: bool = True,
    seed: int = 0,
    lead_in_beats: int = 0,
) -> tuple[np.ndarray, list[tuple[float, float, int, str]]]:
    """chords: [(symbol, beats)], e.g. [("Dm", 4), ("Bb", 4)]. Use "N" for silence.

    Chord tones are voiced around C4 (root position, close voicing), plus a bass note on the root
    in octave 2 and an optional click track (downbeats louder). Returns (samples, truth) where
    truth = [(start_s, end_s, root_pc, quality)]."""
    rng = np.random.default_rng(seed)
    spb = 60.0 / bpm
    total_beats = lead_in_beats + sum(b for _, b in chords)
    n_total = int((total_beats * spb + 1.0) * SR)
    y = np.zeros(n_total)
    truth = []
    t0 = lead_in_beats * spb
    for sym, nb in chords:
        start, end = t0, t0 + nb * spb
        t0 = end
        if sym == "N":
            continue
        root, quality = parse(sym)
        truth.append((start, end, root, quality))
        a, b = int(start * SR), int(end * SR)
        base = 60 + root if root <= 6 else 48 + root  # keep voicings between ~C4..F#4 / G3..B3
        for iv in QUALITY_INTERVALS[quality]:
            y[a:b] += tone(midi_hz(base + iv), b - a, 0.18, rng=rng)
        if bass:
            y[a:b] += tone(midi_hz(36 + root), b - a, 0.25, n_harm=4, rng=rng)
    if click:
        n_click = int(0.03 * SR)
        tc = np.arange(n_click) / SR
        burst = np.sin(2 * np.pi * 2000 * tc) * np.exp(-tc * 150)
        noise = rng.standard_normal(n_click) * np.exp(-tc * 200)
        for i in range(int(total_beats)):
            a = int(i * spb * SR)
            amp = 0.5 if i % beats_per_bar == 0 else 0.22
            seg = (burst + 0.3 * noise)[: max(0, min(n_click, n_total - a))]
            y[a : a + len(seg)] += amp * seg
    y /= max(1.0, np.abs(y).max() / 0.9)
    return y.astype(np.float32), truth


def chord_time_accuracy(detected: list[dict], truth: list[tuple[float, float, int, str]], step: float = 0.01) -> float:
    """Fraction of ground-truth chord time where the detected chord has the same root and quality."""
    names = {n: pc for n, pc in PCS.items()}
    det = [(c["startMs"] / 1000, c["endMs"] / 1000, names[c["root"]], c["quality"]) for c in detected]
    ok = total = 0
    for s, e, r, q in truth:
        for t in np.arange(s, e, step):
            total += 1
            for ds, de, dr, dq in det:
                if ds <= t < de:
                    ok += int(dr == r and dq == q)
                    break
    return ok / max(total, 1)
