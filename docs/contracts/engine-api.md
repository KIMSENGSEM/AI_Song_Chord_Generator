# Chord analysis engine — HTTP contract (v1)

The Node app talks to the engine only through this API (`src/lib/analysis/http-engine.ts`), so the
reference Python service in `engine/` can be replaced by any other implementation.

Auth: `Authorization: Bearer <ANALYSIS_ENGINE_TOKEN>` on every request (constant-time compared).

## GET /v1/health
`200 {"ok": true, "engine": "librosa-hmm", "version": "1.1.0"}`

## POST /v1/analyze
Request (JSON):
```json
{ "audio_url": "https://… short-lived signed URL", "mime_type": "audio/mpeg", "duration_ms": 213000 }
```
The engine downloads the file itself (max 100 MB, 60 s timeout) and decodes it with ffmpeg.

Response `200` (JSON, camelCase, matches `AnalysisResult` in `web/src/lib/analysis/engine.ts`):
```json
{
  "engine": "librosa-hmm",
  "engineVersion": "1.1.0",
  "durationMs": 213000,
  "key": { "tonic": "D", "mode": "minor", "confidence": 0.81 },
  "bpm": 96.0,
  "timeSignature": "4/4",
  "beatsMs": [512, 1137, 1762],
  "downbeatsMs": [512, 3012],
  "chords": [
    { "symbol": "Dm", "root": "D", "quality": "MINOR", "startMs": 512, "endMs": 3012, "confidence": 0.74 }
  ],
  "sections": [ { "section": "INTRO", "startMs": 0, "endMs": 10500 } ],
  "melody": [
    { "startMs": 3010, "endMs": 3590, "midi": 74, "confidence": 0.82 },
    { "startMs": 3600, "endMs": 3910, "midi": 72, "confidence": 0.77 }
  ]
}
```
- `quality` ∈ MAJOR, MINOR, DOMINANT_7, MAJOR_7, MINOR_7, DIMINISHED, AUGMENTED, SUS2, SUS4, OTHER.
- No-chord regions (silence, drums only) are omitted, not labelled.
- `confidence` is 0–1, derived from the model (not a constant).

### `melody` (optional, since engine 1.1.0)
Automatic transcription of the predominant lead line (voice, flute, lead instrument). **Approximate.**
- Array of notes `{ startMs, endMs, midi, confidence? }`: integers for times and `midi` (60 = C4),
  monophonic (no overlaps) and in time order. `confidence` 0–1 (salience strength × pitch stability).
- Absent when melody extraction is disabled, ran over its time budget (`ENGINE_MELODY_BUDGET_S`,
  default 60 s) or failed — those never fail the analysis. An empty array means "ran, found no lead".
- Pitches are tuning-corrected and lightly snapped to the detected key's scale when the measured
  pitch sits just off it; octave is as heard (the client may shift the whole line by octaves).
- Clients must treat it as untrusted input: Node drops invalid events, sorts, removes overlaps and
  keeps at most 10 000 events (`sanitizeMelody` in `http-engine.ts`); a malformed `melody` never
  fails the job. Older engines/analyses have no `melody`, which clients must accept.
- Node turns it into per-bar `melody` notes of the sheet (`to-sheet.ts` → `melody-quantize.ts`).

Errors: `400 {"error":"unsupported_audio"|"bad_request"}`, `401`, `413 {"error":"too_large"}`,
`422 {"error":"no_musical_content"}`, `502 {"error":"download_failed"}`, `500 {"error":"internal"}`.
400/401/413/422 are permanent; 5xx may be retried.
