# Chord analysis engine — HTTP contract (v1)

The Node app talks to the engine only through this API (`src/lib/analysis/http-engine.ts`), so the
reference Python service in `engine/` can be replaced by any other implementation.

Auth: `Authorization: Bearer <ANALYSIS_ENGINE_TOKEN>` on every request (constant-time compared).

## GET /v1/health
`200 {"ok": true, "engine": "librosa-hmm", "version": "1.0.0"}`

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
  "engineVersion": "1.0.0",
  "durationMs": 213000,
  "key": { "tonic": "D", "mode": "minor", "confidence": 0.81 },
  "bpm": 96.0,
  "timeSignature": "4/4",
  "beatsMs": [512, 1137, 1762],
  "downbeatsMs": [512, 3012],
  "chords": [
    { "symbol": "Dm", "root": "D", "quality": "MINOR", "startMs": 512, "endMs": 3012, "confidence": 0.74 }
  ],
  "sections": [ { "section": "INTRO", "startMs": 0, "endMs": 10500 } ]
}
```
- `quality` ∈ MAJOR, MINOR, DOMINANT_7, MAJOR_7, MINOR_7, DIMINISHED, AUGMENTED, SUS2, SUS4, OTHER.
- No-chord regions (silence, drums only) are omitted, not labelled.
- `confidence` is 0–1, derived from the model (not a constant).

Errors: `400 {"error":"unsupported_audio"|"bad_request"}`, `401`, `413 {"error":"too_large"}`,
`422 {"error":"no_musical_content"}`, `502 {"error":"download_failed"}`, `500 {"error":"internal"}`.
400/401/413/422 are permanent; 5xx may be retried.
