"""Pure music-information-retrieval pipeline: mono float32 samples in, `AnalysisResult` dict out.

No HTTP, no file I/O except `decode_audio` (which shells out to the bundled ffmpeg). Everything
here is deterministic and unit-testable with synthesized audio (see engine/tests/).

Pipeline (all at 22 050 Hz, hop 512 ≈ 23 ms):
  1. Onset envelope → dynamic-programming beat tracker → beats; BPM from a least-squares fit of the
     beat times (finer than the tempogram's lag quantisation).
  2. HPSS → harmonic part → CQT chroma (36 bins/oct, tuning-corrected) for treble (C2..) and a
     separate low-register chroma for the bass. Both are aggregated per beat (median).
  3. Chord recognition: cosine similarity of each beat's chroma with harmonic-weighted templates
     for 9 qualities × 12 roots, plus a "no chord" state → log-emission scores → HMM with a
     self-transition prior, decoded with Viterbi; per-chord confidence from forward–backward
     posteriors combined with the emission margin.
  4. Key: Krumhansl–Schmuckler profile correlation on the whole-track chroma, with a small bonus
     for the tonic chord's share of the decoded chords; confidence from the margin to the runner-up.
  5. Metre (3/4 vs 4/4) from beat-level accent and chord-change periodicity; downbeats follow.
  6. Sections: per-bar chroma+MFCC features → agglomerative segmentation → segments grouped by
     similarity → heuristic labels (see `label_sections`).
"""

from __future__ import annotations

import logging
import math
import os
import subprocess
import time
from dataclasses import dataclass

import librosa
import numpy as np
from scipy.cluster.hierarchy import fcluster, linkage

from . import ENGINE_ID, ENGINE_VERSION
from .melody import MelodyTimeout, extract_melody, melody_quality

log = logging.getLogger("engine.analysis")

SR = 22050
HOP = 512

SHARP_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"]
FLAT_NAMES = ["C", "Db", "D", "Eb", "E", "F", "Gb", "G", "Ab", "A", "Bb", "B"]
MAJOR_KEY_NAMES = ["C", "Db", "D", "Eb", "E", "F", "F#", "G", "Ab", "A", "Bb", "B"]
MINOR_KEY_NAMES = ["C", "C#", "D", "Eb", "E", "F", "F#", "G", "G#", "A", "Bb", "B"]
# Keys whose signature uses sharps; every other key (incl. C major / A minor) is spelled with flats.
SHARP_MAJOR_TONICS = {7, 2, 9, 4, 11, 6}  # G D A E B F#
SHARP_MINOR_TONICS = {4, 11, 6, 1, 8}  # E B F# C# G#


@dataclass(frozen=True)
class Quality:
    code: str  # ChordQuality enum value in the contract
    suffix: str  # symbol suffix, e.g. "m7"
    intervals: tuple[int, ...]
    log_prior: float  # prefer simpler chords when the evidence is ambiguous


QUALITIES: tuple[Quality, ...] = (
    Quality("MAJOR", "", (0, 4, 7), 0.0),
    Quality("MINOR", "m", (0, 3, 7), 0.0),
    Quality("DOMINANT_7", "7", (0, 4, 7, 10), -0.3),
    Quality("MAJOR_7", "maj7", (0, 4, 7, 11), -0.3),
    Quality("MINOR_7", "m7", (0, 3, 7, 10), -0.3),
    Quality("DIMINISHED", "dim", (0, 3, 6), -1.0),
    Quality("AUGMENTED", "aug", (0, 4, 8), -1.0),
    Quality("SUS2", "sus2", (0, 2, 7), -1.0),
    Quality("SUS4", "sus4", (0, 5, 7), -1.0),
)
N_CHORDS = 12 * len(QUALITIES)
NO_CHORD = N_CHORDS  # index of the "N" state

# Krumhansl–Kessler key profiles (C major / C minor).
KK_MAJOR = np.array([6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88])
KK_MINOR = np.array([6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17])

# Model parameters (tuned on synthetic audio; see README › Accuracy).
EMISSION_BETA = 30.0  # sharpness of exp(beta * cosine)
SELF_TRANSITION = 0.85  # per-beat probability of keeping the same chord
NOISY_RETRY_BELOW = 0.5  # retry chord decoding with noise-floor removal when fewer voiced beats get a chord
NOISY_FLATNESS = 0.85  # median chroma–flat cosine above this = noisy recording (clean ≈ 0.7)
NOISY_EXTRA_PENALTY = 3.0  # extra log-penalty for non-triad chords on the noisy-recording retry
NOISE_FLOOR_PCT = 25  # per-beat percentile of the 12 chroma bins treated as the noise floor
SILENCE_DB = -35.0  # beats whose harmonic energy is this far below the loudest beat are "no chord"
SECTION_PARAMS: dict = {}  # overrides for section_boundaries (tuning)
MIN_BPM = 55.0  # slower pulses are treated as a tempo-octave error and subdivided
HARMONIC_DECAY = 0.6  # amplitude of harmonic h is decay**(h-1) in the templates


class NoMusicalContent(Exception):
    """The signal has no detectable pitched content (silence, noise, drums only)."""


class DecodeError(Exception):
    """ffmpeg could not decode the input."""


class TooLong(Exception):
    """Decoded audio exceeds the configured maximum duration."""


# ───────────────────────────── decoding ─────────────────────────────


def ffmpeg_exe() -> str:
    import imageio_ffmpeg

    return imageio_ffmpeg.get_ffmpeg_exe()


def decode_audio(path: str, max_duration_s: float, timeout_s: float = 180.0) -> np.ndarray:
    """Decode any ffmpeg-readable file (MP3/WAV/M4A/FLAC/AAC/…) to mono float32 at 22 050 Hz.

    Decodes at most `max_duration_s + 1` seconds and raises TooLong if the file is longer, so a
    huge file never gets fully decoded into memory.
    """
    cmd = [
        ffmpeg_exe(), "-nostdin", "-hide_banner", "-v", "error",
        "-i", path,
        "-t", f"{max_duration_s + 1:.3f}",
        "-vn", "-ac", "1", "-ar", str(SR), "-f", "f32le", "-acodec", "pcm_f32le", "pipe:1",
    ]
    try:
        proc = subprocess.run(cmd, capture_output=True, timeout=timeout_s, check=False)
    except subprocess.TimeoutExpired as e:
        raise DecodeError("ffmpeg timed out") from e
    if proc.returncode != 0:
        raise DecodeError(proc.stderr.decode("utf-8", "replace")[-500:])
    y = np.frombuffer(proc.stdout, dtype=np.float32).copy()
    if y.size == 0:
        raise DecodeError("no audio stream")
    if y.size / SR > max_duration_s:
        raise TooLong()
    return y


# ───────────────────────────── helpers ─────────────────────────────


def _l2(x: np.ndarray, axis: int = 0) -> np.ndarray:
    n = np.linalg.norm(x, axis=axis, keepdims=True)
    return x / np.maximum(n, 1e-9)


def chord_templates(decay: float = HARMONIC_DECAY) -> np.ndarray:
    """(N_CHORDS, 12) L2-normalised templates. Each chord tone contributes its first 6 harmonics
    (pitch classes +0, +12, +19, +24, +28, +31 semitones) with geometric decay, so the template
    resembles what a real (or additively synthesised) instrument produces in a chroma vector.
    Without this, harmonics of a plain triad look like a maj7 (the 3rd harmonic of the 3rd is the 7th)."""
    harmonic_pcs = [0, 0, 7, 0, 4, 7]
    note = np.zeros(12)
    for h, pc in enumerate(harmonic_pcs):
        note[pc] += decay**h
    out = np.zeros((N_CHORDS, 12))
    for qi, q in enumerate(QUALITIES):
        base = np.zeros(12)
        for iv in q.intervals:
            base += np.roll(note, iv)
        for root in range(12):
            out[qi * 12 + root] = np.roll(base, root)
    return _l2(out, axis=1)


def _beat_bounds(beats: np.ndarray, n_frames: int) -> np.ndarray:
    b = np.concatenate([[0], beats[(beats > 0) & (beats < n_frames)], [n_frames]])
    return np.unique(b.astype(int))


def _sync(feat: np.ndarray, bounds: np.ndarray, agg=np.median) -> np.ndarray:
    out = np.zeros((feat.shape[0], len(bounds) - 1))
    for i in range(len(bounds) - 1):
        a, b = bounds[i], max(bounds[i + 1], bounds[i] + 1)
        out[:, i] = agg(feat[:, a:b], axis=1)
    return out


def spell(pc: int, flats: bool) -> str:
    return (FLAT_NAMES if flats else SHARP_NAMES)[pc % 12]


# ───────────────────────────── chords (HMM) ─────────────────────────────


def emission_logprob(chroma_beats: np.ndarray, bass_beats: np.ndarray, energy_db: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """Return (log-emission (n_states, T), cosine scores (n_states, T))."""
    T = chroma_beats.shape[1]
    tmpl = chord_templates()
    c = _l2(chroma_beats)
    scores = np.zeros((N_CHORDS + 1, T))
    scores[:N_CHORDS] = tmpl @ c
    # Bass evidence: a small bonus when the bass register's strongest pitch class is the root.
    # Kept small so inversions (C/E) are still recognised by their upper structure.
    bass = bass_beats / np.maximum(bass_beats.max(axis=0, keepdims=True), 1e-9)
    roots = np.tile(np.arange(12), len(QUALITIES))
    scores[:N_CHORDS] += 0.08 * bass[roots]
    # No-chord: similarity to a flat chroma (noise/drums), forced for near-silent beats.
    flat = np.ones(12) / math.sqrt(12)
    scores[NO_CHORD] = 0.15 + 0.75 * (flat @ c)
    silent = energy_db < SILENCE_DB
    scores[:N_CHORDS, silent] = 0.0
    scores[NO_CHORD, silent] = 1.0
    priors = np.concatenate([np.repeat([q.log_prior for q in QUALITIES], 12), [0.0]])
    logp = EMISSION_BETA * scores + priors[:, None]
    return logp, scores


def viterbi_loop(logB: np.ndarray, p_self: float = SELF_TRANSITION) -> np.ndarray:
    """Viterbi for a 'loop' transition matrix (p_self on the diagonal, uniform elsewhere) in O(N·T)."""
    S, T = logB.shape
    l_self, l_off = math.log(p_self), math.log((1 - p_self) / (S - 1))
    delta = logB[:, 0] - math.log(S)
    bp = np.zeros((S, T), dtype=np.int32)
    for t in range(1, T):
        best = int(np.argmax(delta))
        stay = delta + l_self
        switch = delta[best] + l_off
        take_switch = switch > stay
        bp[:, t] = np.where(take_switch, best, np.arange(S))
        delta = np.where(take_switch, switch, stay) + logB[:, t]
    path = np.zeros(T, dtype=np.int32)
    path[-1] = int(np.argmax(delta))
    for t in range(T - 1, 0, -1):
        path[t - 1] = bp[path[t], t]
    return path


def posteriors_loop(logB: np.ndarray, p_self: float = SELF_TRANSITION) -> np.ndarray:
    """Forward–backward state posteriors (S, T) for the same loop transition matrix (scaled)."""
    S, T = logB.shape
    off = (1 - p_self) / (S - 1)
    B = np.exp(logB - logB.max(axis=0, keepdims=True))
    alpha = np.zeros((S, T))
    a = B[:, 0] / S
    alpha[:, 0] = a / a.sum()
    for t in range(1, T):
        prev = alpha[:, t - 1]
        a = B[:, t] * (p_self * prev + off * (prev.sum() - prev))
        alpha[:, t] = a / max(a.sum(), 1e-300)
    beta = np.ones((S, T))
    for t in range(T - 2, -1, -1):
        x = B[:, t + 1] * beta[:, t + 1]
        b = p_self * x + off * (x.sum() - x)
        beta[:, t] = b / max(b.sum(), 1e-300)
    g = alpha * beta
    return g / np.maximum(g.sum(axis=0, keepdims=True), 1e-300)


# ───────────────────────────── key ─────────────────────────────


def estimate_key(
    chroma_total: np.ndarray, chord_time: dict[int, float], first: int | None = None, last: int | None = None
) -> tuple[int, str, float]:
    """Krumhansl–Schmuckler. Returns (tonic pc, mode, confidence).

    `chord_time` maps decoded chord state → seconds; the tonic chord's share of chord time adds a
    small bonus (≤ 0.15), and the first/last chord being the tonic chord adds 0.03/0.05. These cues
    only matter when correlations are close — mainly relative major/minor (F major vs D minor share
    a key signature and nearly the same pitch-class histogram).
    Confidence = margin / (margin + 0.1) × max(best correlation, 0), where margin is the gap between
    the best and second-best combined score: 0 when two keys tie, → 1 for a clear winner."""
    x = chroma_total / max(chroma_total.sum(), 1e-9)
    total_chord_time = max(sum(chord_time.values()), 1e-9)
    scored: list[tuple[float, float, int, str]] = []
    for mode, prof, triad_q in (("major", KK_MAJOR, 0), ("minor", KK_MINOR, 1)):
        for tonic in range(12):
            r = float(np.corrcoef(x, np.roll(prof, tonic))[0, 1])
            # Tonic chord share: count the triad and its 7th variants on the tonic.
            fam = (0, 2, 3) if mode == "major" else (1, 4)
            tonic_states = {q * 12 + tonic for q in fam}
            share = sum(chord_time.get(s, 0.0) for s in tonic_states) / total_chord_time
            bonus = 0.15 * share + 0.03 * (first in tonic_states) + 0.05 * (last in tonic_states)
            scored.append((r + bonus, r, tonic, mode))
    scored.sort(reverse=True)
    best, second = scored[0], scored[1]
    margin = max(best[0] - second[0], 0.0)
    conf = margin / (margin + 0.1) * max(best[1], 0.0)
    return best[2], best[3], float(np.clip(conf, 0.0, 1.0))


# ───────────────────────────── metre ─────────────────────────────


def estimate_meter(accent: np.ndarray, changes: np.ndarray) -> tuple[int, int]:
    """Choose 3 or 4 beats per bar and the downbeat phase.

    Evidence per candidate metre m and phase p:
      - chord changes: fraction of chord changes on beats ≡ p (mod m), minus chance (1/m);
        harmony tends to change on downbeats.
      - accent: mean onset strength at phase p relative to all beats (z-scored); downbeats are
        usually louder (kick/bass).
    4/4 wins ties (it is by far the most common metre). 6/8 is not emitted: at beat level it looks
    like 3/4 (or 2/4 at the dotted-quarter level) and telling them apart needs sub-beat accent
    patterns we do not model reliably.
    """
    T = len(accent)
    if T < 12:
        return 4, 0
    acc = (accent - accent.mean()) / (accent.std() + 1e-9)
    ch_idx = np.flatnonzero(changes)
    best: dict[int, tuple[float, int]] = {}
    for m in (3, 4):
        scores = []
        for p in range(m):
            frac = float(np.mean(ch_idx % m == p)) if len(ch_idx) >= 3 else 1.0 / m
            a = float(acc[p::m].mean())
            scores.append((frac - 1.0 / m) + 0.25 * a)
        p_best = int(np.argmax(scores))
        best[m] = (scores[p_best], p_best)
    if best[3][0] > best[4][0] + 0.05:
        return 3, best[3][1]
    return 4, best[4][1]


# ───────────────────────────── sections ─────────────────────────────


def label_sections(groups: list[int], lengths: list[int], energies: list[float]) -> list[str]:
    """Heuristic section names — there is no trained structure model here.

    - the most repeated group (≥ 2 occurrences; ties → louder group) → CHORUS
    - first segment → INTRO if it is short (≤ 15 % of the bars and ≤ 8 bars) and its material does
      not come back in the middle of the song (it may come back as the ending)
    - last segment → OUTRO by the same rule
    - other repeated groups → VERSE; non-repeated segments in the middle → BRIDGE
    - if nothing repeats at all, everything is VERSE.
    """
    n = len(groups)
    if n == 0:
        return []
    counts: dict[int, int] = {}
    energy: dict[int, list[float]] = {}
    for g, e in zip(groups, energies):
        counts[g] = counts.get(g, 0) + 1
        energy.setdefault(g, []).append(e)
    middle = set(groups[1:-1])
    total = sum(lengths)

    def is_edge(i: int) -> bool:
        return n > 1 and lengths[i] <= min(0.15 * total, 8) and groups[i] not in middle

    intro = is_edge(0)
    outro = n > 2 and is_edge(n - 1)
    core = [g for i, g in enumerate(groups) if not ((i == 0 and intro) or (i == n - 1 and outro))]
    core_counts: dict[int, int] = {}
    for g in core:
        core_counts[g] = core_counts.get(g, 0) + 1
    repeated = [g for g, c in core_counts.items() if c >= 2]
    chorus = None
    if repeated and len(core_counts) > 1:
        chorus = max(repeated, key=lambda g: (core_counts[g], float(np.mean(energy[g]))))
    labels = []
    for i, g in enumerate(groups):
        if i == 0 and intro:
            labels.append("INTRO")
        elif i == n - 1 and outro:
            labels.append("OUTRO")
        elif g == chorus:
            labels.append("CHORUS")
        elif core_counts.get(g, 0) >= 2:
            labels.append("VERSE")
        elif 0 < i < n - 1 and repeated:
            labels.append("BRIDGE")
        else:
            labels.append("VERSE")
    return labels


def _aligned_similarity(F: np.ndarray, a: tuple[int, int], b: tuple[int, int]) -> float:
    """Mean bar-by-bar cosine similarity of two segments, aligned at their starts. Unlike comparing
    mean chroma, this distinguishes a verse and chorus that use the same chords in another order."""
    L = min(a[1] - a[0], b[1] - b[0])
    x, y = F[:, a[0] : a[0] + L], F[:, b[0] : b[0] + L]
    return float(np.mean(np.sum(x * y, axis=0)))


def section_boundaries(F: np.ndarray, embed: int = 2, sigma: float = 1.0, thr: float = 0.2, sep: int = 2) -> list[int]:
    """Bar indices where a new section starts (always includes 0), from structure features
    (Serrà et al. 2014): recurrence matrix of time-delay-embedded bar features → circular time-lag
    matrix → smoothed along time → novelty between consecutive bars → peaks.
    Inside a looping section the *lags* at which bars recur stay the same, so the novelty is low;
    at a section change the repetition pattern changes."""
    n = F.shape[1]
    E = _l2(librosa.feature.stack_memory(F, n_steps=embed, delay=-1, mode="edge"))
    S = E.T @ E
    k = int(np.clip(round(0.1 * n), 3, 16))
    # Mutual k-nearest-neighbour recurrence (excluding the diagonal), weighted by similarity.
    S_off = S - 2.0 * np.eye(n)
    kth = np.sort(S_off, axis=1)[:, -k][:, None]
    R = (S_off >= kth) & (S_off >= kth.T) & (S_off > 0.5)
    lag = np.zeros((n, n))
    idx = np.arange(n)
    for l in range(n):
        lag[:, l] = R[idx, (idx + l) % n]
    from scipy.ndimage import gaussian_filter1d

    P = gaussian_filter1d(lag, sigma=sigma, axis=0, mode="nearest")
    nov = np.zeros(n)
    nov[1:] = np.sum(np.diff(P, axis=0) ** 2, axis=1)
    if nov.max() <= 0:
        return [0]
    nov /= nov.max()
    peaks = [i for i in range(1, n) if nov[i] >= thr and nov[i] == nov[max(1, i - sep) : i + sep + 1].max()]
    return [0] + peaks


def segment_sections(bar_feats: np.ndarray, bar_energy: np.ndarray) -> list[tuple[int, int, str]]:
    """bar_feats: (d, n_bars). Returns [(first_bar, end_bar_exclusive, label)] covering all bars.

    1. Boundaries from self-similarity structure features (`section_boundaries`).
    2. Agglomerative (average-linkage) clustering of the segments by aligned bar-by-bar similarity,
       so repeated sections (verse 1 / verse 2) end up in one group.
    3. Merge adjacent segments of the same group, then label heuristically (`label_sections`).
    """
    n = bar_feats.shape[1]
    if n < 6:
        return [(0, n, "VERSE")] if n else []
    F = _l2(bar_feats)
    bounds = section_boundaries(F, **SECTION_PARAMS) + [n]
    segs = [(bounds[i], bounds[i + 1]) for i in range(len(bounds) - 1) if bounds[i + 1] > bounds[i]]
    if len(segs) > 1:
        m = len(segs)
        dist = [1.0 - _aligned_similarity(F, segs[i], segs[j]) for i in range(m) for j in range(i + 1, m)]
        Z = linkage(np.clip(np.asarray(dist), 0.0, None), method="average")
        groups = [int(g) for g in fcluster(Z, t=0.15, criterion="distance")]
    else:
        groups = [1]
    merged_segs: list[list[int]] = []  # [start, end, group]
    for (a, b), g in zip(segs, groups):
        if merged_segs and merged_segs[-1][2] == g:
            merged_segs[-1][1] = b
        else:
            merged_segs.append([a, b, g])
    labels = label_sections(
        [g for _, _, g in merged_segs],
        [b - a for a, b, _ in merged_segs],
        [float(bar_energy[a:b].mean()) for a, b, _ in merged_segs],
    )
    out: list[tuple[int, int, str]] = []
    for (a, b, _), lab in zip(merged_segs, labels):
        if out and out[-1][2] == lab and lab not in ("CHORUS", "VERSE"):
            out[-1] = (out[-1][0], b, lab)
        else:
            out.append((a, b, lab))
    return out


def _extend_beats(beats: np.ndarray, y: np.ndarray) -> np.ndarray:
    """The beat tracker trims weak leading/trailing beats (e.g. a soft intro without drums).
    Extrapolate the grid with the median period over the non-silent part of the track so the
    first and last chords get their own beat segments."""
    if len(beats) < 4:
        return beats
    period = float(np.median(np.diff(beats)))
    rms = librosa.feature.rms(y=y, hop_length=HOP)[0]
    loud = np.flatnonzero(rms > rms.max() * 10 ** (-50 / 20))
    if len(loud) == 0:
        return beats
    first, last = int(loud[0]), int(loud[-1])
    pre, post = [], []
    b = beats[0] - period
    while b >= first - period / 2 and b >= 0:
        pre.append(int(round(b)))
        b -= period
    b = beats[-1] + period
    while b <= last - period / 2:
        post.append(int(round(b)))
        b += period
    return np.asarray(pre[::-1] + list(beats) + post, dtype=int)


# ───────────────────────────── main entry ─────────────────────────────


def _env_float(name: str, default: float) -> float:
    try:
        return float(os.environ.get(name, "") or default)
    except ValueError:
        return default


def _melody(y_harm: np.ndarray, tuning: float, tonic: int, mode: str, budget_s: float) -> list[dict] | None:
    """Melody notes, or None when disabled, over budget or failed (never fails the analysis)."""
    if budget_s <= 0:
        return None
    t0 = time.monotonic()
    try:
        notes = extract_melody(y_harm, SR, HOP, tuning=tuning, tonic_pc=tonic, mode=mode, deadline=t0 + budget_s)
    except MelodyTimeout:
        log.warning("melody extraction exceeded its %.0fs budget; omitted", budget_s)
        return None
    except Exception:  # noqa: BLE001 — melody is optional; chords/key/tempo must still be returned
        log.exception("melody extraction failed; omitted")
        return None
    log.info("melody: %d notes in %.1fs", len(notes), time.monotonic() - t0)
    return notes


def analyze_signal(y: np.ndarray, sr: int = SR, melody_budget_s: float | None = None) -> dict:
    """Analyze mono float audio. Returns a dict shaped like `AnalysisResult` (camelCase).

    `melody_budget_s` (default env ENGINE_MELODY_BUDGET_S or 60; 0 disables) bounds the optional
    melody transcription: if it runs longer, the result simply has no `melody`."""
    if sr != SR:
        y = librosa.resample(y, orig_sr=sr, target_sr=SR)
    y = np.asarray(y, dtype=np.float32)
    duration_s = len(y) / SR
    if duration_s < 2.0 or not np.isfinite(y).all() or float(np.max(np.abs(y))) < 1e-4:
        raise NoMusicalContent()

    # 1. Beats and tempo.
    onset_env = librosa.onset.onset_strength(y=y, sr=SR, hop_length=HOP, aggregate=np.median)
    tempo, beats = librosa.beat.beat_track(onset_envelope=onset_env, sr=SR, hop_length=HOP, units="frames")
    beats = np.asarray(beats, dtype=int)
    # Without percussion the tracker can lock onto the chord-change rate (one "beat" per bar).
    # Below MIN_BPM we halve the beat period by inserting midpoints — a tempo-octave heuristic.
    while len(beats) >= 2 and 60.0 / (np.median(np.diff(beats)) * HOP / SR) < MIN_BPM:
        mids = (beats[:-1] + beats[1:]) // 2
        beats = np.sort(np.concatenate([beats, mids]))
    beats = _extend_beats(beats, y)
    beat_times = librosa.frames_to_time(beats, sr=SR, hop_length=HOP)
    bpm = None
    if len(beats) >= 4:
        idx = np.arange(len(beat_times))
        slope = float(np.polyfit(idx, beat_times, 1)[0])  # seconds per beat, least squares
        if slope > 0:
            bpm = 60.0 / slope
    elif np.size(tempo) and float(np.atleast_1d(tempo)[0]) > 0:
        bpm = float(np.atleast_1d(tempo)[0])
        while bpm < MIN_BPM:
            bpm *= 2

    # 2. Harmonic chroma (treble + bass), per beat.
    y_harm, _ = librosa.effects.hpss(y)
    tuning = librosa.estimate_tuning(y=y_harm, sr=SR)
    chroma = librosa.feature.chroma_cqt(
        y=y_harm, sr=SR, hop_length=HOP, fmin=librosa.note_to_hz("C2"), n_octaves=6,
        bins_per_octave=36, norm=None, tuning=tuning,
    )
    bass = librosa.feature.chroma_cqt(
        y=y_harm, sr=SR, hop_length=HOP, fmin=librosa.note_to_hz("E1"), n_octaves=2,
        bins_per_octave=36, norm=None, tuning=tuning,
    )
    n_frames = min(chroma.shape[1], bass.shape[1], len(onset_env))
    chroma, bass = chroma[:, :n_frames], bass[:, :n_frames]
    if len(beats) < 2:
        # No pulse found: fall back to a fixed 0.5 s grid so chords are still reported.
        step = max(1, int(round(0.5 * SR / HOP)))
        bounds = np.arange(0, n_frames + step, step).clip(max=n_frames)
        bounds = np.unique(bounds)
    else:
        bounds = _beat_bounds(beats, n_frames)
    rms = librosa.feature.rms(y=y, hop_length=HOP)[0][:n_frames]
    # "No chord" is judged on the *harmonic* energy so drums/clicks alone do not produce chords.
    rms_h = librosa.feature.rms(y=y_harm, hop_length=HOP)[0][:n_frames]
    seg_rms = _sync(rms_h[None, :], bounds, agg=np.mean)[0]
    energy_db = 20 * np.log10(np.maximum(seg_rms, 1e-10) / max(seg_rms.max(), 1e-10))
    cb_raw = _sync(chroma, bounds)
    bb = _sync(bass, bounds)
    # Log compression reduces the dominance of a single loud partial.
    cb = np.log1p(100.0 * cb_raw / max(cb_raw.max(), 1e-9))
    bb = np.log1p(100.0 * bb / max(bb.max(), 1e-9))

    # 3. Chords.
    logB, scores = emission_logprob(cb, bb, energy_db)
    path = viterbi_loop(logB)
    voiced_beats = energy_db >= SILENCE_DB
    flatness = float(np.median(np.ones(12) / math.sqrt(12) @ _l2(cb[:, voiced_beats]))) if voiced_beats.any() else 0.0
    coverage = float(np.mean(path[voiced_beats] != NO_CHORD)) if voiced_beats.any() else 0.0
    if voiced_beats.any() and (coverage < NOISY_RETRY_BELOW or flatness > NOISY_FLATNESS):
        # Dense, noisy or old (often mono, tape-hiss) recordings put similar energy in all 12 pitch
        # classes, so beats look like "no chord" (or pick up false 7ths). Retry once with each beat's noise floor
        # removed and gentler compression; keep it only if it finds chords on more beats.
        floor = np.percentile(cb_raw, NOISE_FLOOR_PCT, axis=0, keepdims=True)
        cb_f = np.maximum(cb_raw - floor, 0.0)
        cb_f = np.log1p(10.0 * cb_f / max(cb_f.max(), 1e-9))
        logB_f, scores_f = emission_logprob(cb_f, bb, energy_db)
        # Floor removal exaggerates faint partials (a 7th or 4th from reverb or harmonics), so on
        # this pass favour plain triads unless the evidence for richer chords is strong.
        logB_f[2 * 12 : N_CHORDS] -= NOISY_EXTRA_PENALTY
        path_f = viterbi_loop(logB_f)
        coverage_f = float(np.mean(path_f[voiced_beats] != NO_CHORD))
        if coverage_f > coverage or (flatness > NOISY_FLATNESS and coverage_f >= coverage):
            log.info("chords: noisy-recording retry used (flatness %.3f, coverage %.2f -> %.2f)", flatness, coverage, coverage_f)
            cb, logB, scores, path = cb_f, logB_f, scores_f, path_f
    post = posteriors_loop(logB)
    seg_times = librosa.frames_to_time(bounds, sr=SR, hop_length=HOP)
    seg_times[-1] = duration_s

    runs: list[tuple[int, int, int]] = []  # (state, first_seg, last_seg_exclusive)
    for t, s in enumerate(path):
        if runs and runs[-1][0] == s:
            runs[-1] = (s, runs[-1][1], t + 1)
        else:
            runs.append((int(s), t, t + 1))

    chord_time: dict[int, float] = {}
    for s, a, b in runs:
        if s != NO_CHORD:
            chord_time[s] = chord_time.get(s, 0.0) + float(seg_times[b] - seg_times[a])
    if not chord_time:
        raise NoMusicalContent()

    # 4. Key (needed first for enharmonic spelling).
    voiced = energy_db >= SILENCE_DB
    chroma_total = (cb_raw[:, voiced] if voiced.any() else cb_raw).sum(axis=1)
    voiced_runs = [s for s, _, _ in runs if s != NO_CHORD]
    tonic, mode, key_conf = estimate_key(chroma_total, chord_time, voiced_runs[0], voiced_runs[-1])
    flats = not ((mode == "major" and tonic in SHARP_MAJOR_TONICS) or (mode == "minor" and tonic in SHARP_MINOR_TONICS))
    key_name = (MAJOR_KEY_NAMES if mode == "major" else MINOR_KEY_NAMES)[tonic]
    flats = flats if "#" not in key_name else False

    bass_ref = float(np.percentile(bb.max(axis=0), 90))
    chords = []
    for s, a, b in runs:
        if s == NO_CHORD:
            continue
        q = QUALITIES[s // 12]
        root = s % 12
        seg_post = float(post[s, a:b].mean())
        top2 = np.sort(scores[:, a:b].mean(axis=1))[-2:]
        margin = float(top2[1] - top2[0])
        # Confidence: HMM posterior of the chosen chord, damped when the best and second-best
        # template scores are close (margin 0.1 in cosine ≈ clearly separated).
        conf = seg_post * min(1.0, 0.5 + margin / 0.2)
        root_name = spell(root, flats)
        item = {
            "symbol": root_name + q.suffix,
            "root": root_name,
            "quality": q.code,
            "startMs": int(round(seg_times[a] * 1000)),
            "endMs": int(round(seg_times[b] * 1000)),
            "confidence": round(float(np.clip(conf, 0.0, 1.0)), 3),
        }
        # Slash chord: the bass register is clearly dominated by a chord tone other than the root.
        bvec = bb[:, a:b].mean(axis=1)
        bpc = int(np.argmax(bvec))
        tones = {(root + iv) % 12 for iv in q.intervals}
        # Requires real bass energy (≥ half the track's typical strong bass level), not leakage of
        # upper voices into the low register.
        if (
            bpc != root and bpc in tones and bvec[bpc] > 1.5 * bvec[root]
            and bvec[bpc] >= 0.5 * bass_ref and voiced[a:b].all()
        ):
            item["bass"] = spell(bpc, flats)
            item["symbol"] += "/" + item["bass"]
        chords.append(item)

    # 5. Metre and downbeats.
    acc_beats = []
    for f in beats:
        lo, hi = max(0, f - 2), min(len(onset_env), f + 3)
        acc_beats.append(float(onset_env[lo:hi].max()) if hi > lo else 0.0)
    acc_beats = np.asarray(acc_beats)
    # Chord-change indicator per *beat* (segment i+1 starts at beat i when bounds[0]==0 < beats[0]).
    beat_seg = {int(f): i for i, f in enumerate(bounds[:-1])}
    changes = np.zeros(len(beats), dtype=bool)
    for bi, f in enumerate(beats):
        si = beat_seg.get(int(f))
        if si is not None and si > 0 and path[si] != path[si - 1] and path[si] != NO_CHORD:
            changes[bi] = True
    beats_per_bar, phase = estimate_meter(acc_beats, changes) if len(beats) else (4, 0)
    downbeat_idx = np.arange(phase, len(beats), beats_per_bar)
    downbeat_times = beat_times[downbeat_idx] if len(beats) else np.array([])

    # 6. Sections from per-bar features.
    sections = []
    if len(downbeat_times) >= 2:
        bar_frames = np.concatenate([[0], beats[downbeat_idx][1:], [n_frames]]).astype(int)
        bar_frames = np.unique(bar_frames)
        mfcc = librosa.feature.mfcc(y=y, sr=SR, hop_length=HOP, n_mfcc=13)[:, :n_frames]
        mfcc = (mfcc - mfcc.mean(axis=1, keepdims=True)) / (mfcc.std(axis=1, keepdims=True) + 1e-9)
        ch_n = _l2(np.log1p(100.0 * chroma / max(chroma.max(), 1e-9)))
        feats = np.vstack([_sync(ch_n, bar_frames, agg=np.mean), 0.15 * _sync(mfcc, bar_frames, agg=np.mean)])
        bar_energy = _sync(rms[None, :], bar_frames, agg=np.mean)[0]
        bar_t = librosa.frames_to_time(bar_frames, sr=SR, hop_length=HOP)
        bar_t[0], bar_t[-1] = 0.0, duration_s
        for a, b, lab in segment_sections(feats, bar_energy):
            sections.append({"section": lab, "startMs": int(round(bar_t[a] * 1000)), "endMs": int(round(bar_t[b] * 1000))})
    if not sections:
        sections = [{"section": "VERSE", "startMs": 0, "endMs": int(round(duration_s * 1000))}]

    budget = _env_float("ENGINE_MELODY_BUDGET_S", 60.0) if melody_budget_s is None else melody_budget_s
    melody = _melody(y_harm, float(tuning), tonic, mode, budget)
    mel_quality = None
    if melody is not None:
        beat_s = 60.0 / bpm if bpm else None
        mel_quality = melody_quality(melody, duration_s, beat_s)
        if mel_quality["omitted"] and melody:
            # Ran, but the line is clearly unreliable: report "no lead found" rather than a wrong melody.
            log.info("melody omitted (%s): %s", mel_quality["reason"], mel_quality)
            melody = []

    out = {
        "engine": ENGINE_ID,
        "engineVersion": ENGINE_VERSION,
        "durationMs": int(round(duration_s * 1000)),
        "key": {"tonic": key_name, "mode": mode, "confidence": round(key_conf, 3)},
        "bpm": round(bpm, 2) if bpm else None,
        "timeSignature": f"{beats_per_bar}/4",
        "beatsMs": [int(round(t * 1000)) for t in beat_times],
        "downbeatsMs": [int(round(t * 1000)) for t in downbeat_times],
        "chords": chords,
        "sections": sections,
    }
    if melody is not None:
        out["melody"] = melody
        out["raw"] = {"melodyQuality": mel_quality}
    return out
