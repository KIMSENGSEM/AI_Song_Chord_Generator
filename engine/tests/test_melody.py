"""Melody (lead line) transcription on synthesized songs with a known melody.

Metric: note-level precision/recall/F1 — a detected note matches a true note when its onset is
within ±100 ms and its pitch within a semitone (see synth.note_f1); one-to-one matching.

Measured on these fixtures (engine 1.1.0, this repo's synth): F1 0.87–1.00 for clean leads over
pads, with or without drums, in 4/4 and 3/4, and ~0.80–0.95 for a quiet lead (≈ pad level).
Thresholds below sit a little under the measured values so they catch regressions without being
flaky. Synthetic leads are far easier than real vocals: real recordings are NOT covered here.
"""

import numpy as np
import pytest

import app.analysis as analysis
from app.analysis import analyze_signal
from app.melody import extract_melody, key_scale, melody_quality, segment_notes, snap_to_scale
from synth import note_f1, render_song_with_melody

DM = [("Dm", 4), ("Bb", 4), ("F", 4), ("C", 4)] * 4
C_POP = [("C", 4), ("Am", 4), ("F", 4), ("G", 4)] * 4

CASES = [
    # id, chords, bpm, tonic pc, minor, synth kwargs, min F1
    ("saw-over-pads", DM, 96, 2, True, dict(lead="saw"), 0.85),
    ("sine-over-pads", DM, 96, 2, True, dict(lead="sine"), 0.85),
    ("saw-with-drums", C_POP, 120, 0, False, dict(lead="saw", drums=True), 0.85),
    ("sine-with-drums", C_POP, 120, 0, False, dict(lead="sine", drums=True), 0.80),
    ("waltz-3-4", [("G", 3), ("C", 3), ("D", 3), ("G", 3)] * 5, 138, 7, False, dict(lead="saw"), 0.85),
    ("quiet-lead", [("Am", 4), ("Dm", 4), ("E7", 4), ("Am", 4)] * 4, 80, 9, True, dict(lead="saw", lead_amp=0.18), 0.75),
    ("low-lead-with-drums", [("F", 4), ("Dm", 4), ("Bb", 4), ("C", 4)] * 4, 100, 5, False,
     dict(lead="saw", drums=True, low=55, high=69), 0.80),
]


@pytest.mark.parametrize("prog,bpm,tonic,minor,kw,min_f1", [c[1:] for c in CASES], ids=[c[0] for c in CASES])
def test_note_accuracy(prog, bpm, tonic, minor, kw, min_f1):
    y, truth, _ = render_song_with_melody(prog, bpm, tonic, minor, seed=11, **kw)
    result = analyze_signal(y)
    melody = result["melody"]
    score = note_f1(melody, truth)
    print(f"P={score['precision']:.3f} R={score['recall']:.3f} F1={score['f1']:.3f} ({score['detected']}/{score['truth']})")
    assert score["f1"] >= min_f1


def test_melody_shape():
    y, _, _ = render_song_with_melody(DM, 96, 2, True, seed=3, drums=True)
    melody = analyze_signal(y)["melody"]
    assert len(melody) > 20
    prev_end = 0
    for n in melody:
        assert set(n) == {"startMs", "endMs", "midi", "confidence"}
        assert all(isinstance(n[k], int) for k in ("startMs", "endMs", "midi"))
        assert 0 <= n["startMs"] < n["endMs"]
        assert n["startMs"] >= prev_end - 1  # monophonic, time-ordered (1 ms rounding slack)
        assert 40 <= n["midi"] <= 96
        assert 0 <= n["confidence"] <= 1
        prev_end = n["endMs"]
    assert len({n["confidence"] for n in melody}) > 1


def test_result_reports_melody_quality():
    y, _, _ = render_song_with_melody(DM, 96, 2, True, seed=3)
    result = analyze_signal(y)
    q = result["raw"]["melodyQuality"]
    assert q["omitted"] is False and q["notes"] == len(result["melody"]) > 20
    assert 0 < q["score"] <= 1 and q["jumpShare"] < 0.2


def _notes(midis, conf=0.8, step=500, length=400):
    return [{"startMs": i * step, "endMs": i * step + length, "midi": m, "confidence": conf} for i, m in enumerate(midis)]


def test_melody_quality_gate():
    good = melody_quality(_notes([69, 71, 73, 71, 69, 66, 64, 66] * 4), duration_s=20, beat_s=0.5)
    assert not good["omitted"] and good["jumpShare"] == 0
    jumpy = melody_quality(_notes([57, 81, 57, 81, 69, 45, 69, 93] * 4), duration_s=20, beat_s=0.5)
    assert jumpy["omitted"] and "octave" in jumpy["reason"]
    weak = melody_quality(_notes([69, 71] * 10, conf=0.2), duration_s=20)
    assert weak["omitted"] and "confidence" in weak["reason"]
    sparse = melody_quality(_notes([69] * 9, step=500, length=100), duration_s=200)
    assert sparse["omitted"] and sparse["reason"] == "almost no lead line"
    assert melody_quality([], 10)["notes"] == 0


def test_chords_only_song_has_little_or_no_melody():
    """Pads without a lead: whatever is reported must not be a dense fake melody on every beat."""
    from synth import render_progression

    y, _ = render_progression(DM, 96, click=False)
    melody = analyze_signal(y).get("melody", [])
    beats = len(DM) * 4
    assert len(melody) < beats / 2


def test_budget_zero_disables_melody():
    y, _, _ = render_song_with_melody(DM, 96, 2, True, seed=1)
    assert "melody" not in analyze_signal(y, melody_budget_s=0)


def test_timeout_omits_melody_but_keeps_analysis():
    y, _, _ = render_song_with_melody(DM, 96, 2, True, seed=1)
    result = analyze_signal(y, melody_budget_s=1e-9)
    assert "melody" not in result
    assert result["chords"] and result["key"]


def test_melody_failure_is_not_fatal(monkeypatch):
    def boom(*_a, **_k):
        raise RuntimeError("synthetic failure")

    monkeypatch.setattr(analysis, "extract_melody", boom)
    y, _, _ = render_song_with_melody(DM, 96, 2, True, seed=1)
    result = analyze_signal(y)
    assert "melody" not in result and result["chords"]


def test_env_budget(monkeypatch):
    monkeypatch.setenv("ENGINE_MELODY_BUDGET_S", "0")
    y, _, _ = render_song_with_melody(DM, 96, 2, True, seed=1)
    assert "melody" not in analyze_signal(y)


def test_silence_gives_no_notes():
    assert extract_melody(np.zeros(22050 * 3, dtype=np.float32), 22050, 512) == []


def test_snap_to_scale():
    d_minor = key_scale(2, "minor")  # D E F G A Bb C (+ C# leading tone)
    assert snap_to_scale(65.0, d_minor) == 65  # F, in scale
    assert snap_to_scale(70.4, d_minor) == 70  # Bb
    assert snap_to_scale(70.6, d_minor) == 70  # measured B-ish but just off Bb → Bb
    assert snap_to_scale(71.0, d_minor) == 71  # a clean B stays B (chromatic note)
    assert snap_to_scale(61.0, d_minor) == 61  # C# leading tone is allowed in minor
    c_major = key_scale(0, "major")
    assert snap_to_scale(66.4, c_major) == 67  # F# leaning toward G → G
    assert snap_to_scale(65.7, c_major) == 65  # F# leaning toward F → F
    assert snap_to_scale(66.05, c_major) == 66  # a clean F# stays F#
    assert snap_to_scale(66.4, None) == 66  # no key → plain rounding


def test_segment_splits_repeated_notes_on_rearticulation():
    hop_s = 512 / 22050
    n = 60
    midi = np.full(n, 69.0)
    s = np.ones(n)
    s[28:31] = 0.3  # dip, then the same pitch is struck again at frame 31
    notes = segment_notes(midi, s, np.arange(n) * hop_s, hop_s, None)
    assert [x["midi"] for x in notes] == [69, 69]
    assert abs(notes[1]["startMs"] - 31 * hop_s * 1000) <= hop_s * 1000 * 2
