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


# ───────────────────────────── melody (lead line) fixtures ─────────────────────────────

MAJOR_SCALE = (0, 2, 4, 5, 7, 9, 11)
MINOR_SCALE = (0, 2, 3, 5, 7, 8, 10)


def make_melody(
    total_beats: float,
    tonic: int,
    minor: bool,
    seed: int = 0,
    low: int = 62,
    high: int = 79,
    lead_in_beats: float = 0.0,
) -> list[tuple[float, float, int]]:
    """Random but singable melody on the key's scale: steps mostly, some leaps and repeated notes,
    note values 1/2..2 beats (occasionally 1/4), some rests. Returns [(start_beat, beats, midi)]."""
    rng = np.random.default_rng(seed)
    scale = MINOR_SCALE if minor else MAJOR_SCALE
    pitches = [m for m in range(low, high + 1) if (m - tonic) % 12 in scale]
    idx = len(pitches) // 2
    notes = []
    t = lead_in_beats
    while t < total_beats - 0.5:
        dur = float(rng.choice([0.5, 0.5, 1.0, 1.0, 1.0, 1.5, 2.0, 0.25], p=[0.2, 0.15, 0.2, 0.15, 0.1, 0.08, 0.07, 0.05]))
        dur = min(dur, total_beats - t)
        if rng.random() < 0.08 and notes:  # rest
            t += dur
            continue
        step = int(rng.choice([0, -1, 1, -2, 2, -3, 3, -4, 4], p=[0.15, 0.22, 0.22, 0.12, 0.12, 0.06, 0.06, 0.025, 0.025]))
        idx = int(np.clip(idx + step, 0, len(pitches) - 1))
        notes.append((t, dur, pitches[idx]))
        t += dur
    return notes


def lead_tone(midi: float, n: int, amp: float, kind: str = "saw", vibrato: bool = True, rng=None) -> np.ndarray:
    """A lead voice: saw-like (8 harmonics, 1/h) or near-sine, with 5.5 Hz ±25-cent vibrato, 15 ms
    attack, gentle decay and 25 ms release."""
    t = np.arange(n) / SR
    f0 = midi_hz(midi)
    cents = (25.0 * np.sin(2 * np.pi * 5.5 * t + (rng.uniform(0, 6.28) if rng is not None else 0.0))) if vibrato else 0.0
    inst = f0 * 2 ** (np.asarray(cents) / 1200.0) * np.ones(n)
    phase = 2 * np.pi * np.cumsum(inst) / SR
    out = np.zeros(n)
    harms = range(1, 9) if kind == "saw" else range(1, 4)
    for h in harms:
        if f0 * h > SR / 2 - 500:
            break
        w = 1.0 / h if kind == "saw" else (1.0, 0.25, 0.08)[h - 1]
        out += w * np.sin(h * phase)
    env = np.minimum(1.0, t / 0.015) * np.exp(-t * 0.35)
    rel = min(n, int(0.025 * SR))
    if rel:
        env[-rel:] *= np.linspace(1, 0, rel)
    return amp * out * env


def drum_track(total_beats: int, bpm: float, n_total: int, seed: int = 0) -> np.ndarray:
    """Kick on 1 and 3, snare on 2 and 4, closed hi-hat on 8ths."""
    rng = np.random.default_rng(seed)
    spb = 60.0 / bpm
    y = np.zeros(n_total)
    nk = int(0.15 * SR)
    tk = np.arange(nk) / SR
    kick = np.sin(2 * np.pi * np.cumsum(50 + 70 * np.exp(-tk * 30)) / SR) * np.exp(-tk * 18)
    ns = int(0.12 * SR)
    ts = np.arange(ns) / SR
    snare = (rng.standard_normal(ns) * 0.7 + 0.5 * np.sin(2 * np.pi * 190 * ts)) * np.exp(-ts * 25)
    nh = int(0.04 * SR)
    th = np.arange(nh) / SR
    hat = np.diff(rng.standard_normal(nh + 1)) * np.exp(-th * 90)  # differentiated noise ≈ high-passed
    for i in range(int(total_beats) * 2):
        a = int(i * spb / 2 * SR)
        beat = i // 2
        parts = [(hat, 0.12)]
        if i % 2 == 0:
            parts.append((kick, 0.6) if beat % 2 == 0 else (snare, 0.35))
        for s, amp in parts:
            seg = s[: max(0, min(len(s), n_total - a))]
            y[a : a + len(seg)] += amp * seg
    return y


def render_song_with_melody(
    chords: list[tuple[str, float]],
    bpm: float,
    tonic: int,
    minor: bool,
    seed: int = 0,
    lead: str = "saw",
    lead_amp: float = 0.32,
    drums: bool = False,
    click: bool = False,
    lead_in_beats: int = 0,
    low: int = 62,
    high: int = 79,
) -> tuple[np.ndarray, list[tuple[float, float, int]], list]:
    """Chords (pads + bass) with a known lead melody on top. Returns (samples, melody_truth, chord_truth)
    with melody_truth = [(start_s, end_s, midi)]."""
    total_beats = lead_in_beats + sum(b for _, b in chords)
    y, chord_truth = render_progression(chords, bpm, click=click, seed=seed, lead_in_beats=lead_in_beats)
    y = y.astype(np.float64)
    rng = np.random.default_rng(seed + 100)
    spb = 60.0 / bpm
    notes = make_melody(total_beats, tonic, minor, seed=seed, low=low, high=high, lead_in_beats=lead_in_beats)
    truth = []
    for sb, nb, m in notes:
        a, b = int(sb * spb * SR), int((sb + nb) * spb * SR)
        b = min(b, len(y))
        y[a:b] += lead_tone(m, b - a, lead_amp, kind=lead, rng=rng)
        truth.append((sb * spb, (sb + nb) * spb, m))
    if drums:
        y += drum_track(int(total_beats), bpm, len(y), seed=seed)
    y /= max(1.0, np.abs(y).max() / 0.9)
    return y.astype(np.float32), truth, chord_truth


def note_f1(
    detected: list[dict], truth: list[tuple[float, float, int]], onset_tol: float = 0.1, pitch_tol: float = 1.0
) -> dict:
    """Note-level precision/recall/F1: a detected note matches a (not yet matched) true note when its
    onset is within ±onset_tol s and |Δmidi| ≤ pitch_tol. Greedy one-to-one by onset distance."""
    used = set()
    hits = 0
    for d in sorted(detected, key=lambda n: n["startMs"]):
        ds = d["startMs"] / 1000
        best, best_dt = None, None
        for i, (s, _e, m) in enumerate(truth):
            if i in used or abs(d["midi"] - m) > pitch_tol + 1e-9:
                continue
            dt = abs(ds - s)
            if dt <= onset_tol and (best_dt is None or dt < best_dt):
                best, best_dt = i, dt
        if best is not None:
            used.add(best)
            hits += 1
    p = hits / max(len(detected), 1)
    r = hits / max(len(truth), 1)
    f = 2 * p * r / max(p + r, 1e-9)
    return {"precision": p, "recall": r, "f1": f, "detected": len(detected), "truth": len(truth)}
