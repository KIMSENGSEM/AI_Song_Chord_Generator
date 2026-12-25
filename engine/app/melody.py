"""Automatic lead-line (melody) transcription from a full mix. Approximate by nature.

Method (salience-based predominant-f0, in the spirit of Salamon & Gómez 2012, much simplified):
  1. CQT (36 bins/octave, tuning-corrected) of the harmonic part (HPSS) from C3 upward.
  2. Pitch salience per frame: weighted harmonic summation over 6 harmonics, for f0 candidates in a
     lead/vocal range (E3..C6). A ±1-bin max filter tolerates vibrato.
  3. Tracking: Viterbi over the candidates + an "unvoiced" state. Emissions favour the salient peak;
     transitions favour small intervals and staying put. Voicing compares the frame's best salience
     with the track's typical lead level, so sustained accompaniment alone stays unvoiced.
  4. Notes: the voiced pitch contour is median-filtered, split where the rounded pitch changes
     stably or where the salience at the tracked pitch jumps (re-articulated repeated notes).
     Very short / weak notes are dropped. Pitches that land just off the key's scale are snapped
     to the nearest scale tone when the measured pitch is within a small tolerance.

Everything is vectorised numpy (+ librosa's numba Viterbi); a 4-minute song takes a few seconds.
A deadline is checked between stages: past it, `MelodyTimeout` is raised and the caller omits the
melody rather than failing the analysis.
"""

from __future__ import annotations

import time

import librosa
import numpy as np
from scipy.ndimage import binary_closing, maximum_filter1d, median_filter

BPO = 36  # CQT bins per octave (3 per semitone)
FMIN_MIDI = 48  # C3: lowest CQT bin
N_OCT = 6  # up to C9 (8.4 kHz) — below Nyquist at 22.05 kHz
CAND_LO = 52  # E3: lowest melody candidate
CAND_HI = 84  # C6: highest melody candidate
N_HARM = 6
HARM_DECAY = 0.5
COMPRESS = 0.7  # magnitude exponent before summation
VOICING_RATIO = 0.6  # voiced when salience ≥ this × the track's 90th-percentile peak
EMISSION_POWER = 3.0
LEAP_FLOOR = 0.01
HEIGHT_BIAS = 0.0  # extra weight per octave above CAND_LO (the lead is usually on top)
MIN_NOTE_S = 0.09
MAX_NOTES = 5000


class MelodyTimeout(Exception):
    """The time budget ran out; the caller should omit the melody."""


MAJOR = (0, 2, 4, 5, 7, 9, 11)
# Natural minor plus the raised 7th (leading tone of harmonic minor), both common in minor melodies.
MINOR = (0, 2, 3, 5, 7, 8, 10, 11)


def _check(deadline: float | None) -> None:
    if deadline is not None and time.monotonic() > deadline:
        raise MelodyTimeout()


def salience(C: np.ndarray) -> np.ndarray:
    """C: |CQT| (bins × frames) from FMIN_MIDI at BPO → salience (candidates × frames) for
    CAND_LO..CAND_HI at BPO resolution."""
    # librosa's scaled CQT gives a sinusoid a magnitude ∝ 1/sqrt(f) (longer filters at low f);
    # undo that so equal-amplitude partials weigh the same at every height.
    C = C * (2.0 ** (np.arange(C.shape[0]) / (2.0 * BPO)))[:, None]
    S = (C / max(float(C.max()), 1e-12)) ** COMPRESS  # compress: a loud partial should not dominate
    # Higher harmonics get a ±1-bin max filter (vibrato / slight inharmonicity); the fundamental
    # does not, so the salience peak is not biased toward the lower edge of a plateau.
    S_wide = maximum_filter1d(S, size=3, axis=0)
    lo = (CAND_LO - FMIN_MIDI) * BPO // 12
    hi = (CAND_HI - FMIN_MIDI) * BPO // 12 + 1
    out = np.zeros((hi - lo, S.shape[1]), dtype=np.float32)
    for h in range(1, N_HARM + 1):
        off = int(round(BPO * np.log2(h)))
        a, b = lo + off, hi + off
        if a >= S.shape[0]:
            break
        b = min(b, S.shape[0])
        out[: b - a] += (HARM_DECAY ** (h - 1)) * (S if h == 1 else S_wide)[a:b]
    if HEIGHT_BIAS:
        out *= (1.0 + HEIGHT_BIAS * np.arange(hi - lo) / BPO)[:, None]
    return out


def _cand_midi(n: int) -> np.ndarray:
    return CAND_LO + np.arange(n) * 12.0 / BPO


def track(sal: np.ndarray, voicing_ratio: float | None = None) -> tuple[np.ndarray, np.ndarray]:
    """Pitch path by Viterbi over the salience candidates (continuity prior), then voicing by
    threshold on the salience along the path. Returns (candidate index per frame or -1 when
    unvoiced, salience at the path)."""
    n_c, n_t = sal.shape
    if n_t == 0:
        return np.zeros(0, dtype=int), np.zeros(0)
    peak = sal.max(axis=0)
    ref = float(np.percentile(peak, 90))
    if not np.isfinite(ref) or ref <= 0:
        return np.full(n_t, -1), np.zeros(n_t)
    prob = np.clip(sal / ref, 1e-6, None) ** EMISSION_POWER
    prob = prob / prob.sum(axis=0, keepdims=True)
    # Transitions: Gaussian in interval (σ ≈ 1.3 semitones) plus a floor so leaps stay possible.
    idx = np.arange(n_c)
    d = np.abs(idx[:, None] - idx[None, :])
    T = np.exp(-0.5 * (d / 4.0) ** 2) + LEAP_FLOOR
    T = T / T.sum(axis=1, keepdims=True)
    path = librosa.sequence.viterbi(prob, T)
    s_at = sal[path, np.arange(n_t)]
    voiced = s_at >= (VOICING_RATIO if voicing_ratio is None else voicing_ratio) * ref
    # Close 1–2 frame dropouts inside notes.
    voiced = binary_closing(voiced, structure=np.ones(3, dtype=bool)) | voiced
    return np.where(voiced, path, -1), np.where(voiced, s_at, 0.0)


def key_scale(tonic_pc: int | None, mode: str | None) -> set[int] | None:
    if tonic_pc is None or mode not in ("major", "minor"):
        return None
    return {(tonic_pc + iv) % 12 for iv in (MAJOR if mode == "major" else MINOR)}


def snap_to_scale(midi_f: float, scale: set[int] | None, tol: float = 0.35) -> int:
    """Round to the nearest semitone. If that note is off the key's scale, the measurement leans
    toward a neighbouring scale tone (by ≥ 0.5 − tol semitones from the rounded note), snap to it."""
    r = int(round(midi_f))
    if scale is None or r % 12 in scale:
        return r
    dev = midi_f - r
    nb = r + (1 if dev > 0 else -1)
    if abs(dev) >= 0.5 - tol and nb % 12 in scale:
        return nb
    return r


def segment_notes(
    midi: np.ndarray,
    s_at: np.ndarray,
    times: np.ndarray,
    hop_s: float,
    scale: set[int] | None,
) -> list[dict]:
    """midi: fractional MIDI per frame (nan = unvoiced); s_at: salience at the track; times: frame
    start times (s). → [{startMs, endMs, midi, confidence}]."""
    n = len(midi)
    voiced = np.isfinite(midi)
    if not voiced.any():
        return []
    # Median-filter the voiced contour (unvoiced frames carry their neighbours' value only inside
    # the filter; voicing itself is kept).
    filled = np.where(voiced, midi, 0.0)
    sm = median_filter(filled, size=5, mode="nearest")
    sm = np.where(voiced, np.where(sm > 0, sm, midi), np.nan)
    rounded = np.where(voiced, np.round(np.nan_to_num(sm)), -1).astype(int)

    # Re-articulation: salience at the tracked pitch rises sharply after a dip.
    log_s = np.log(np.maximum(s_at, 1e-6))
    rise = np.zeros(n)
    k = 3
    if n > k:
        rise[k:] = log_s[k:] - np.minimum.reduce([log_s[k - j : n - j] for j in range(1, k + 1)])
    onset = (rise > 0.35) & voiced
    # Keep only local maxima of `rise` among onset frames.
    if n > 2:
        lm = np.zeros(n, dtype=bool)
        lm[1:-1] = (rise[1:-1] >= rise[:-2]) & (rise[1:-1] > rise[2:])
        onset &= lm

    min_frames = max(1, int(round(MIN_NOTE_S / hop_s)))
    segs: list[tuple[int, int]] = []
    start: int | None = None
    for i in range(n):
        if not voiced[i]:
            if start is not None:
                segs.append((start, i))
                start = None
            continue
        if start is None:
            start = i
            continue
        # Split on a pitch change that persists for ≥ 3 frames, or a re-articulated same pitch.
        split = False
        if rounded[i] != rounded[i - 1]:
            split = bool(np.all(rounded[i : i + 3] == rounded[i]))
        elif onset[i] and i - start >= min_frames:
            split = True
        if split:
            segs.append((start, i))
            start = i
    if start is not None:
        segs.append((start, n))

    ref = float(np.percentile(s_at[voiced], 90)) if voiced.any() else 1.0
    notes: list[dict] = []
    for a, b in segs:
        if b - a < min_frames:
            continue
        seg = sm[a:b]
        seg = seg[np.isfinite(seg)]
        if not len(seg):
            continue
        m_f = float(np.median(seg))
        pitch = snap_to_scale(m_f, scale)
        stability = float(np.mean(np.abs(seg - m_f) < 0.5))
        strength = float(np.clip(np.mean(s_at[a:b]) / max(ref, 1e-9), 0, 1))
        conf = strength * (0.5 + 0.5 * stability)
        if conf < 0.25:
            continue
        start_s = float(times[a])
        end_s = float(times[b - 1] + hop_s)
        # Merge with the previous note when it is the same pitch, adjacent, and no onset separates them.
        if notes and notes[-1]["midi"] == pitch and start_s - notes[-1]["_end"] < 0.035 and not onset[a]:
            notes[-1]["_end"] = end_s
            notes[-1]["endMs"] = int(round(end_s * 1000))
            continue
        notes.append({
            "startMs": int(round(start_s * 1000)),
            "endMs": int(round(end_s * 1000)),
            "midi": int(pitch),
            "confidence": round(conf, 3),
            "_end": end_s,
        })
        if len(notes) >= MAX_NOTES:
            break
    for nt in notes:
        nt.pop("_end", None)
    return notes


def extract_melody(
    y_harm: np.ndarray,
    sr: int,
    hop: int,
    tuning: float = 0.0,
    tonic_pc: int | None = None,
    mode: str | None = None,
    deadline: float | None = None,
) -> list[dict]:
    """Predominant melody notes of a mix's harmonic part. Raises MelodyTimeout past `deadline`."""
    _check(deadline)
    C = np.abs(
        librosa.cqt(
            y_harm, sr=sr, hop_length=hop, fmin=librosa.midi_to_hz(FMIN_MIDI), n_bins=BPO * N_OCT,
            bins_per_octave=BPO, tuning=tuning,
        )
    )
    _check(deadline)
    sal = salience(C)
    del C
    _check(deadline)
    path, s_at = track(sal)
    _check(deadline)
    cand = _cand_midi(sal.shape[0])
    # Sub-bin refinement: parabolic interpolation of salience around the chosen bin.
    n_c, n_t = sal.shape
    midi = np.full(n_t, np.nan)
    v = path >= 0
    if v.any():
        p = path[v]
        cols = np.nonzero(v)[0]
        l = sal[np.clip(p - 1, 0, n_c - 1), cols]
        c = sal[p, cols]
        r = sal[np.clip(p + 1, 0, n_c - 1), cols]
        den = l - 2 * c + r
        shift = np.where(np.abs(den) > 1e-12, 0.5 * (l - r) / np.where(np.abs(den) > 1e-12, den, 1), 0.0)
        midi[v] = cand[p] + np.clip(shift, -0.5, 0.5) * 12.0 / BPO
    times = librosa.frames_to_time(np.arange(n_t), sr=sr, hop_length=hop)
    return segment_notes(midi, s_at, times, hop / sr, key_scale(tonic_pc, mode))


# Whole-melody gate (conservative: Node applies a stricter, re-runnable gate on the stored notes).
GATE_MIN_NOTES = 8
GATE_MIN_MEDIAN_CONF = 0.35
GATE_MAX_JUMP_SHARE = 0.45
GATE_MIN_COVERAGE = 0.05


def melody_quality(notes: list[dict], duration_s: float, beat_s: float | None = None) -> dict:
    """Reliability summary of a transcribed melody, with a verdict.

    coverage: share of the song covered by notes; notesPerBeat: notes per beat over the melody's
    span; shortShare: notes shorter than 120 ms; jumpShare: consecutive notes (< 1 s apart) that
    leap ≥ 10 semitones (octave errors); medianConfidence. `omitted` is True with a `reason` when
    the melody is clearly unreliable — the caller then reports no notes.
    """
    n = len(notes)
    q: dict = {"notes": n, "omitted": False, "reason": None}
    if n == 0:
        q.update(score=0.0, coverage=0.0, notesPerBeat=0.0, shortShare=0.0, jumpShare=0.0, medianConfidence=None)
        return q
    dur = np.array([(x["endMs"] - x["startMs"]) / 1000.0 for x in notes])
    conf = np.array([x.get("confidence", 0.0) for x in notes], dtype=float)
    span = max((notes[-1]["endMs"] - notes[0]["startMs"]) / 1000.0, 1e-6)
    pairs = jumps = 0
    for a, b in zip(notes, notes[1:]):
        if b["startMs"] - a["endMs"] > 1000:
            continue
        pairs += 1
        jumps += abs(b["midi"] - a["midi"]) >= 10
    jump_share = jumps / pairs if pairs else 0.0
    coverage = float(dur.sum() / max(duration_s, 1e-6))
    med_conf = float(np.median(conf))
    q.update(
        coverage=round(coverage, 3),
        notesPerBeat=round(n / (span / beat_s), 3) if beat_s else None,
        shortShare=round(float(np.mean(dur < 0.12)), 3),
        jumpShare=round(jump_share, 3),
        medianConfidence=round(med_conf, 3),
        score=round(float(np.clip(med_conf * (1 - jump_share) * min(1.0, coverage / 0.25), 0, 1)), 3),
    )
    reason = None
    if n < GATE_MIN_NOTES:
        reason = "too few notes"
    elif coverage < GATE_MIN_COVERAGE:
        reason = "almost no lead line"
    elif med_conf < GATE_MIN_MEDIAN_CONF:
        reason = "low pitch confidence"
    elif pairs >= 8 and jump_share > GATE_MAX_JUMP_SHARE:
        reason = "unstable pitch track (many octave jumps)"
    if reason:
        q["omitted"] = True
        q["reason"] = reason
    return q
