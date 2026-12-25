"""Accuracy tests on synthesized audio with known ground truth.

Thresholds are the brief's requirements (≥ 80 % chord-time, BPM ±3 %, exact key) — they are not
tuned down to make weak cases pass; known weaknesses are marked xfail(strict=True) instead.
"""

import numpy as np
import pytest

from app.analysis import NoMusicalContent, analyze_signal
from synth import PCS, SUFFIX, chord_time_accuracy, render_progression


def run(prog, bpm, **kw):
    y, truth = render_progression(prog, bpm, **kw)
    return analyze_signal(y), truth


def assert_bpm(result, bpm):
    assert result["bpm"] == pytest.approx(bpm, rel=0.03)


@pytest.fixture(scope="module")
def dm_bb_f_c():
    # i–VI–III–VII in D minor, resolving to Dm at the end, 96 BPM, 4/4 with click.
    return run([("Dm", 4), ("Bb", 4), ("F", 4), ("C", 4)] * 4 + [("Dm", 4)], 96)


def test_dm_bb_f_c_chords(dm_bb_f_c):
    result, truth = dm_bb_f_c
    assert chord_time_accuracy(result["chords"], truth) >= 0.8
    symbols = {c["symbol"] for c in result["chords"]}
    assert {"Dm", "Bb", "F", "C"} <= symbols  # flat spelling in D minor


def test_dm_bb_f_c_key_tempo_meter(dm_bb_f_c):
    result, _ = dm_bb_f_c
    assert (result["key"]["tonic"], result["key"]["mode"]) == ("D", "minor")
    assert 0 <= result["key"]["confidence"] <= 1
    assert_bpm(result, 96)
    assert result["timeSignature"] == "4/4"


def test_result_shape(dm_bb_f_c):
    result, _ = dm_bb_f_c
    assert result["engine"] == "librosa-hmm"
    assert result["durationMs"] > 0
    beats = result["beatsMs"]
    assert beats == sorted(beats) and len(beats) > 50
    assert set(result["downbeatsMs"]) <= set(beats)
    prev_end = 0
    for c in result["chords"]:
        assert c["startMs"] < c["endMs"] and c["startMs"] >= prev_end
        assert 0 <= c["confidence"] <= 1
        prev_end = c["endMs"]
    confs = {c["confidence"] for c in result["chords"]}
    assert len(confs) > 1  # derived from the model, not a constant
    secs = result["sections"]
    assert secs[0]["startMs"] == 0 and secs[-1]["endMs"] == result["durationMs"]
    for a, b in zip(secs, secs[1:]):
        assert a["endMs"] == b["startMs"]


@pytest.mark.parametrize(
    "prog,bpm,key",
    [
        ([("C", 4), ("Am", 4), ("F", 4), ("G", 4)] * 4 + [("C", 4)], 120, ("C", "major")),
        ([("Am", 4), ("Dm", 4), ("E7", 4), ("Am", 4)] * 4, 90, ("A", "minor")),
        ([("Dm7", 4), ("G7", 4), ("Cmaj7", 8)] * 3, 100, ("C", "major")),
    ],
    ids=["C-Am-F-G", "Am-Dm-E7-Am", "ii-V-I-sevenths"],
)
def test_progressions(prog, bpm, key):
    result, truth = run(prog, bpm)
    assert chord_time_accuracy(result["chords"], truth) >= 0.8
    assert (result["key"]["tonic"], result["key"]["mode"]) == key
    assert_bpm(result, bpm)


def test_waltz_is_three_four():
    result, truth = run([("G", 3), ("C", 3), ("D", 3), ("G", 3)] * 5, 138, beats_per_bar=3)
    assert result["timeSignature"] == "3/4"
    assert chord_time_accuracy(result["chords"], truth) >= 0.8
    assert_bpm(result, 138)
    downbeats = np.diff(result["downbeatsMs"])
    assert np.median(downbeats) == pytest.approx(3 * 60000 / 138, rel=0.03)


@pytest.mark.parametrize("bpm", [72, 128, 160])
def test_tempo_range(bpm):
    result, truth = run([("C", 4), ("Am", 4), ("F", 4), ("G", 4)] * 4, bpm)
    assert_bpm(result, bpm)
    assert chord_time_accuracy(result["chords"], truth) >= 0.8


def test_no_percussion():
    # No click track: tempo must come from harmonic onsets alone.
    result, truth = run([("C", 4), ("Am", 4), ("F", 4), ("G", 4)] * 4, 100, click=False)
    assert_bpm(result, 100)
    assert chord_time_accuracy(result["chords"], truth) >= 0.8


def test_noise_robustness():
    y, truth = render_progression([("C", 4), ("Am", 4), ("F", 4), ("G", 4)] * 4, 110)
    rng = np.random.default_rng(1)
    noise = rng.standard_normal(len(y)) * np.sqrt(np.mean(y**2) / 10)  # 10 dB SNR
    result = analyze_signal((y + noise).astype(np.float32))
    assert chord_time_accuracy(result["chords"], truth) >= 0.8


ROOTS = ["C", "Eb", "E", "G", "A", "Bb"]


@pytest.mark.parametrize("quality", list(SUFFIX))
def test_every_quality_with_bass(quality):
    prog = []
    for r in ROOTS:
        prog += [(r + SUFFIX[quality], 4), ("N", 2)]
    result, truth = run(prog, 110)
    assert chord_time_accuracy(result["chords"], truth) >= 0.8
    # Gaps (click only, no harmony) must not produce chords.
    detected = sum(c["endMs"] - c["startMs"] for c in result["chords"]) / 1000
    expected = sum(e - s for s, e, _, _ in truth)
    assert detected <= expected * 1.1


@pytest.mark.parametrize(
    "quality",
    [
        "MAJOR", "MINOR", "DOMINANT_7", "MAJOR_7", "MINOR_7", "DIMINISHED",
        pytest.param("AUGMENTED", marks=pytest.mark.xfail(strict=True, reason="aug is symmetric: root is unknowable without a bass note")),
        pytest.param("SUS2", marks=pytest.mark.xfail(strict=True, reason="Xsus2 has the same pitch classes as (X+7)sus4")),
        pytest.param("SUS4", marks=pytest.mark.xfail(strict=True, reason="Xsus4 has the same pitch classes as (X+5)sus2")),
    ],
)
def test_every_quality_without_bass(quality):
    prog = [(r + SUFFIX[quality], 4) for r in ROOTS]
    result, truth = run(prog, 110, bass=False)
    assert chord_time_accuracy(result["chords"], truth) >= 0.8


def test_slash_chord():
    # C major triad over an E bass: first inversion → "C/E".
    y, _ = render_progression([("C", 8), ("G", 8)] * 2, 100, bass=False)
    from synth import SR, midi_hz, tone

    spb = 60 / 100
    for i in (0, 2):
        a, b = int(i * 8 * spb * SR), int((i + 1) * 8 * spb * SR)
        y[a:b] += tone(midi_hz(40), b - a, 0.5, n_harm=4).astype(np.float32)  # E2
    result = analyze_signal(y)
    slash = [c for c in result["chords"] if c.get("bass")]
    assert slash and all(c["symbol"] == "C/E" and c["root"] == "C" and c["bass"] == "E" for c in slash)


def test_sections_cover_structured_song():
    """Sections are heuristic; we only assert structural guarantees here (README › Accuracy has
    the measured label accuracy)."""
    intro = [("Am", 4)] * 2
    verse = [("Am", 4), ("F", 4), ("C", 4), ("G", 4)] * 2
    chorus = [("F", 4), ("G", 4), ("C", 4), ("Am", 4)] * 2
    song = intro + verse + chorus + verse + chorus + [("Dm", 4), ("E7", 4)] * 2 + chorus + [("Am", 8)]
    result, truth = run(song, 100)
    assert chord_time_accuracy(result["chords"], truth) >= 0.8
    secs = result["sections"]
    allowed = {"INTRO", "VERSE", "PRE_CHORUS", "CHORUS", "BRIDGE", "SOLO", "OUTRO", "OTHER"}
    assert len(secs) >= 3 and all(s["section"] in allowed for s in secs)
    assert secs[0]["startMs"] == 0 and secs[-1]["endMs"] == result["durationMs"]
    assert all(a["endMs"] == b["startMs"] for a, b in zip(secs, secs[1:]))
    downbeats = set(result["downbeatsMs"])
    assert all(s["startMs"] in downbeats for s in secs[1:])  # boundaries on bar lines


def test_silence_is_rejected():
    with pytest.raises(NoMusicalContent):
        analyze_signal(np.zeros(22050 * 5, dtype=np.float32))


def test_too_short_is_rejected():
    with pytest.raises(NoMusicalContent):
        analyze_signal(np.ones(22050, dtype=np.float32) * 0.1)


def test_pitch_names_cover_roots():
    assert set(PCS.values()) == set(range(12))


def _hiss(y: np.ndarray, snr_db: float, seed: int = 2) -> np.ndarray:
    """Broadband tape-hiss-like noise (white + low rumble) at the given SNR."""
    rng = np.random.default_rng(seed)
    w = rng.standard_normal(len(y))
    n = np.cumsum(w)
    n = n - np.convolve(n, np.ones(2000) / 2000, "same")
    n = 0.5 * n / np.std(n) + 0.5 * w
    return (y + n * np.sqrt(np.mean(y**2) / 10 ** (snr_db / 10)) / np.std(n)).astype(np.float32)


@pytest.mark.parametrize("snr_db", [3, 0, -3])
def test_noisy_old_recording(snr_db):
    # Old/noisy recordings put energy in all pitch classes; without the floor-removal retry the
    # -3 dB case raised NoMusicalContent and 3/0 dB came out as A7/E7/D7.
    y, truth = render_progression([("A", 4), ("E", 4), ("D", 4), ("A", 4)] * 4, 120)
    result = analyze_signal(_hiss(y, snr_db))
    assert chord_time_accuracy(result["chords"], truth) >= 0.85
