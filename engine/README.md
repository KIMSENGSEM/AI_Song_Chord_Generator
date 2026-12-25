# Chord analysis engine (reference implementation)

A small FastAPI service that implements [`docs/contracts/engine-api.md`](../docs/contracts/engine-api.md).
The Node app talks to it only through that contract (`web/src/lib/analysis/http-engine.ts`), so the
engine can be swapped for any other implementation (a trained model, a hosted MIR API…).

- `app/analysis.py` — the pure MIR pipeline (no HTTP): decode → beats/tempo → chroma → chord HMM → key → metre → sections.
- `app/main.py` — HTTP layer: auth, download limits, decoding, error mapping.
- `tests/` — pytest suite using **synthesized audio with known ground truth** (`tests/synth.py`) plus HTTP contract tests against a real local file server.

## Run (Windows, from `engine/`)

```powershell
$env:ENGINE_TOKEN = "<long random secret>"          # must equal ANALYSIS_ENGINE_TOKEN in web/.env
$env:ENGINE_ALLOW_PRIVATE_URLS = "1"                # dev only: the local storage driver signs http://localhost URLs
.venv/Scripts/python -m uvicorn app.main:app --port 8001
```

Then in `web/.env`: `ANALYSIS_ENGINE_URL=http://localhost:8001` and `ANALYSIS_ENGINE_TOKEN=<same secret>`.

Tests: `.venv/Scripts/python -m pytest -q` (≈ 3 min; the first analysis pays ~15 s of numba JIT warm-up).

Docker: `docker build -t chord-engine engine/ && docker run -p 8001:8001 -e ENGINE_TOKEN=… -e ENGINE_ALLOWED_HOSTS=<bucket host> chord-engine`
(the Dockerfile has not been built in this environment — Docker is not installed here).

## Configuration

| Env var | Default | Meaning |
| --- | --- | --- |
| `ENGINE_TOKEN` | — (required) | Bearer token, compared in constant time. If unset, **every** request gets 401. |
| `ENGINE_MAX_BYTES` | 104857600 (100 MB) | Download limit → `413 too_large` (checked on `Content-Length` and while streaming). |
| `ENGINE_DOWNLOAD_TIMEOUT_S` | 60 | Wall-clock download limit → `502 download_failed`. |
| `ENGINE_MAX_DURATION_S` | 1200 (20 min) | Longer audio → `413 too_large` (only `max+1` s are ever decoded). |
| `ENGINE_MAX_CONCURRENCY` | 2 | Concurrent analyses per process; extra requests get `503 busy` (retryable). |
| `ENGINE_ALLOWED_HOSTS` | (any) | Comma-separated hostnames allowed in `audio_url`. **Set this in production** (your bucket host). |
| `ENGINE_ALLOW_PRIVATE_URLS` | off | `1` allows loopback/private IPs (needed for the local storage driver in dev). Off = SSRF protection. |
| `ENGINE_MELODY_BUDGET_S` | 60 | Time budget for the optional melody transcription. Over budget → the response has no `melody` (analysis still succeeds). `0` disables melody. |
| `ENGINE_LOG_LEVEL` | INFO | Python log level. URLs and tokens are never logged. |

Security: only `http`/`https` URLs; redirects (max 3) are re-validated hop by hop; the request body is
validated by pydantic (`400 bad_request`); decoding runs the bundled ffmpeg (`imageio_ffmpeg`) as a
subprocess with a timeout, reading from a private temp dir that is deleted after each request.

## Pipeline

All at 22 050 Hz mono, hop 512 (≈ 23 ms).

1. **Beats / tempo** — onset envelope → librosa's dynamic-programming beat tracker. The beat grid is
   extrapolated over the non-silent part of the track (the tracker trims weak beats at the edges), and
   halved while the period is slower than 55 BPM (without drums the tracker can lock onto the
   chord-change rate). BPM = 60 / slope of a least-squares fit of beat times (finer than the
   tempogram's lag quantisation).
2. **Chroma** — HPSS, then CQT chroma (36 bins/octave, tuning-corrected) of the harmonic part for the
   treble (C2 upward) and separately for the bass register (E1–E3); median per beat; log compression.
3. **Chords** — 9 qualities (maj, min, 7, maj7, m7, dim, aug, sus2, sus4) × 12 roots + "no chord".
   Templates include each chord tone's first 6 harmonics with 0.6 decay (otherwise a plain triad's
   harmonics look like a maj7). Emission = exp(30 · cosine) + small bass-root bonus + a log-prior
   favouring triads (7ths −0.3, dim/aug/sus −1.0). "No chord" is forced when the **harmonic** energy
   of a beat is > 35 dB below the loudest beat (so drums/clicks alone do not yield chords).
   HMM with self-transition 0.85 per beat, Viterbi decoding; consecutive equal beats merged.
   Confidence = mean forward–backward posterior of the chosen chord × a factor that drops when the
   best and second-best template scores are within 0.1. Slash chords (`C/E`) are emitted when the bass
   register is clearly dominated by a chord tone other than the root.
4. **Key** — Krumhansl–Schmuckler correlation on the whole-track chroma, plus small bonuses for the
   tonic chord's share of chord time and for the first/last chord being the tonic (this mainly
   resolves relative major/minor). Confidence = margin/(margin+0.1) × best correlation, where margin
   is the gap to the runner-up key — low values mean "relative major/minor is almost as likely".
5. **Metre** — 3/4 vs 4/4 from beat-level evidence: where chord changes fall (mod 3 vs mod 4) and
   onset accents per beat phase; ties go to 4/4. Downbeats = every 3rd/4th beat from the best phase.
   **6/8 is not emitted**: at beat level it is indistinguishable from 3/4 (or 2/4 at the dotted-quarter
   level) without a model of sub-beat accent patterns.
6. **Sections** — per-bar chroma + MFCC features → Serrà-style structure features (recurrence of
   2-bar embedded features → circular time-lag matrix → novelty) for boundaries → average-linkage
   clustering of segments by aligned bar-by-bar similarity → **heuristic labels**: the most repeated
   group is CHORUS (ties → louder), a short non-recurring first/last segment is INTRO/OUTRO, other
   repeated groups VERSE, non-repeated middle segments BRIDGE. There is no trained structure model;
   PRE_CHORUS and SOLO are never emitted.
7. **Melody** (`app/melody.py`, optional) — predominant-f0 by harmonic salience, much simplified from
   Salamon & Gómez (2012): CQT of the HPSS harmonic part (36 bins/octave from C3, tuning-corrected,
   re-weighted so equal-amplitude partials weigh the same at every height) → magnitude^0.7 →
   weighted sum of 6 harmonics (decay 0.5; ±1-bin tolerance above the fundamental) for candidates
   E3–C6 → Viterbi over candidates with a Gaussian interval prior (σ ≈ 1.3 semitones + leap floor)
   → voiced where salience on the path ≥ 0.6 × its 90th percentile → median-filtered contour →
   notes split on stable pitch changes and on salience re-attacks (repeated notes) → notes < 90 ms or
   weak dropped → pitch rounded, snapped to the key's scale only when it leans ≥ 15 cents toward a
   scale neighbour. ~1 s for a 4-minute song; a deadline is checked between stages and any failure
   only omits `melody`. No new dependencies.

## Accuracy (measured on the synthetic test material, not on real recordings)

Synthetic material = additive-synthesis chords (6 harmonics, close voicing around C4) with a bass
note on the root and a click track, rendered by `tests/synth.py`. "Chord-time accuracy" = fraction of
ground-truth chord time where root **and** quality are right.

| Case | Chord-time accuracy | Key | BPM (true → detected) | Metre |
| --- | --- | --- | --- | --- |
| Dm–Bb–F–C ×4 + Dm, 96 BPM | 0.988 | D minor ✔ (conf 0.40) | 96 → 96.00 | 4/4 ✔ |
| C–Am–F–G ×4 + C, 120 BPM | 0.986 | C major ✔ | 120 → 119.98 | 4/4 ✔ |
| Dm7–G7–Cmaj7 ×3, 100 BPM | 0.992 | C major ✔ | 100 → 99.95 | 4/4 ✔ |
| Am–Dm–E7–Am ×4, 90 BPM | 0.976 | A minor ✔ | 90 → 90.00 | 4/4 ✔ |
| G–C–D–G waltz, 138 BPM | 0.968 | G major ✔ | 138 → 138.01 | 3/4 ✔ |
| Each of the 9 qualities on 6 roots, with bass | 0.989 each | — | — | — |
| Same, **without bass**: maj, min, 7, maj7, m7, dim | 0.948 each | — | — | — |
| Same, without bass: aug / sus2 / sus4 | 0.33 / 0.16 / 0.16 ✘ | — | — | — |
| C–Am–F–G at 72/85/100/128/140/160 BPM | 0.93–0.99 | — | all within 0.1 % | — |
| No percussion at all (72 / 100 BPM) | 0.986 / 0.963 | — | 71.97 / 99.98 | — |
| White noise at 10 dB SNR | 0.979 | C major ✔ | — | — |
| Section labels on 3 synthetic songs (intro/verse/chorus/verse/chorus/bridge/chorus/outro) | 0.62 / 0.51 / 0.71 label-time accuracy | — | — | — |

### Melody (note level; onset ±100 ms and pitch within a semitone, one-to-one matching)

Songs from `render_song_with_melody` in `tests/synth.py`: pad chords + bass, a lead with 5.5 Hz
±25-cent vibrato ("saw" = 8 harmonics, "sine" = near-sine like a flute), a random singable melody
(steps, leaps, repeated notes, 16ths to half notes, rests), optional kick/snare/hi-hat. Seed 11:

| Case | Precision | Recall | F1 | Exact-pitch F1 | pytest threshold |
| --- | --- | --- | --- | --- | --- |
| saw lead over pads, Dm–Bb–F–C 96 BPM | 1.00 | 1.00 | 1.00 | 1.00 | 0.85 |
| sine lead over pads | 0.94 | 0.98 | 0.96 | 0.96 | 0.85 |
| saw lead + drums, C–Am–F–G 120 BPM | 0.92 | 0.90 | 0.91 | 0.91 | 0.85 |
| sine lead + drums | 0.90 | 0.85 | 0.87 | 0.87 | 0.80 |
| 3/4 waltz 138 BPM, saw | 0.98 | 0.93 | 0.96 | 0.96 | 0.85 |
| quiet lead (≈ pad level), 80 BPM | 0.91 | 1.00 | 0.95 | 0.95 | 0.75 |
| low lead (G3–A4) + drums | 0.97 | 0.92 | 0.94 | 0.94 | 0.80 |

Other seeds land at F1 0.80–0.97 for the same setups. Main misses: very short notes (16ths) and
legato repeated notes of the same pitch, which are often merged into one longer note.
**Real recordings (vocals with consonants, breath, reverb, doubled voices, Khmer songs with flute
and ornaments) are untested and will be clearly worse.**

**Chords with a loud lead:** on these same melody songs chord-time accuracy drops to 0.43–0.80
(vs ≥ 0.95 on chords alone) and the key can flip to the relative major — the lead's non-chord tones
leak into the chroma (e.g. Dsus4, Bb7 instead of Dm, Bb). This is a limitation of the chord model
that real songs with vocals will show too; it is not covered by the chord tests above.

The remaining ~1–3 % chord error is boundary placement (chords change on the detected beat, a few
tens of ms off). The pytest suite asserts ≥ 80 % chord-time accuracy, exact key and BPM ± 3 % on
these cases; the three no-bass failures are `xfail(strict=True)` so they stay visible.

## Known limitations

- **Real mixed recordings will score far lower than the table above.** Vocals, distorted guitars,
  drums bleeding into the harmonic part, inversions, extended/altered chords (9ths, 11ths, 13ths, 6ths,
  add9, 7♭9…) are not modelled; template + HMM systems like this one are known to do markedly worse on
  real recordings than on clean synthetic audio. No real-music evaluation was done here (no licensed,
  annotated dataset was available), so there is **no measured accuracy for real songs**.
- **aug, sus2, sus4 need a bass note.** Augmented triads are symmetric (Caug = Eaug = G#aug) and
  Xsus2 has the same pitch classes as (X+7)sus4; without a bass line the root is a guess.
- Chords shorter than about one beat are usually absorbed (HMM self-transition prior).
- Key: relative major/minor is the main error mode; the confidence value reflects it (0.1–0.4 when ambiguous).
- Metre: only 3/4 and 4/4; tempo changes and rubato are not handled (one global grid).
- Melody: synthetic-only evaluation (see above); one predominant line, no lyrics, octave errors
  possible on real voices; legato repeated notes merge; ornaments/glides become extra short notes or
  are dropped. Treat it as a draft to correct in the editor.
- Sections: heuristic, ~50–70 % label accuracy even on clean synthetic songs whose verse and chorus
  use the same chords; boundaries are often ±1 bar. Treat section names as suggestions.
- CPU only. Measured on the development laptop for a 1 min 52 s track: 8.7–17.6 s per request once
  warm, 29.7 s for the first request (numba JIT warm-up). One analysis uses one core; scale with
  `ENGINE_MAX_CONCURRENCY` and more processes.
