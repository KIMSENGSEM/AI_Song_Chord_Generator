"""HTTP contract tests (docs/contracts/engine-api.md) against a real local file server."""

import subprocess

import numpy as np
import pytest
import soundfile as sf
from fastapi.testclient import TestClient

from app.analysis import ffmpeg_exe
from app.main import Settings, create_app
from synth import SR, chord_time_accuracy, render_progression

TOKEN = "test-token-0123456789"
AUTH = {"Authorization": f"Bearer {TOKEN}"}


@pytest.fixture(scope="module")
def client():
    return TestClient(create_app(Settings(token=TOKEN, allow_private=True, max_bytes=20 * 1024 * 1024)))


@pytest.fixture(scope="module")
def song(file_server):
    root, base = file_server
    y, truth = render_progression([("Dm", 4), ("Bb", 4), ("F", 4), ("C", 4)] * 3 + [("Dm", 4)], 96)
    sf.write(root / "song.wav", y, SR, subtype="PCM_16")
    return base, root, truth


def test_health_requires_auth(client):
    assert client.get("/v1/health").status_code == 401
    assert client.get("/v1/health", headers={"Authorization": "Bearer nope"}).status_code == 401
    assert client.get("/v1/health", headers={"Authorization": TOKEN}).status_code == 401  # no scheme
    r = client.get("/v1/health", headers=AUTH)
    assert r.status_code == 200
    assert r.json() == {"ok": True, "engine": "librosa-hmm", "version": "1.1.0"}


def test_unset_server_token_rejects_everything():
    c = TestClient(create_app(Settings(token="", allow_private=True)))
    assert c.get("/v1/health", headers={"Authorization": "Bearer "}).status_code == 401


def test_analyze_requires_auth(client, song):
    base, _, _ = song
    r = client.post("/v1/analyze", json={"audio_url": f"{base}/song.wav", "mime_type": "audio/wav"})
    assert r.status_code == 401
    assert r.json() == {"error": "unauthorized"}


@pytest.mark.parametrize(
    "body",
    [
        {},
        {"audio_url": "http://x/a.wav"},
        {"audio_url": "file:///etc/passwd", "mime_type": "audio/wav"},
        {"audio_url": "ftp://example.com/a.mp3", "mime_type": "audio/mpeg"},
        {"audio_url": "not a url", "mime_type": "audio/mpeg"},
        {"audio_url": "http://x/a.wav", "mime_type": "audio/wav", "duration_ms": -1},
    ],
)
def test_bad_request(client, body):
    r = client.post("/v1/analyze", json=body, headers=AUTH)
    assert r.status_code == 400
    assert r.json() == {"error": "bad_request"}


def test_invalid_json(client):
    r = client.post("/v1/analyze", content=b"{not json", headers={**AUTH, "content-type": "application/json"})
    assert r.status_code == 400


def test_unsupported_mime(client, song):
    base, _, _ = song
    r = client.post("/v1/analyze", json={"audio_url": f"{base}/song.wav", "mime_type": "image/png"}, headers=AUTH)
    assert r.status_code == 400 and r.json() == {"error": "unsupported_audio"}


def test_undecodable_file(client, file_server):
    root, base = file_server
    (root / "junk.mp3").write_bytes(b"this is not audio" * 100)
    r = client.post("/v1/analyze", json={"audio_url": f"{base}/junk.mp3", "mime_type": "audio/mpeg"}, headers=AUTH)
    assert r.status_code == 400 and r.json() == {"error": "unsupported_audio"}


def test_too_large(song):
    base, _, _ = song
    small = TestClient(create_app(Settings(token=TOKEN, allow_private=True, max_bytes=10_000)))
    r = small.post("/v1/analyze", json={"audio_url": f"{base}/song.wav", "mime_type": "audio/wav"}, headers=AUTH)
    assert r.status_code == 413 and r.json() == {"error": "too_large"}


def test_too_long(song):
    base, _, _ = song
    short = TestClient(create_app(Settings(token=TOKEN, allow_private=True, max_duration_s=5)))
    r = short.post("/v1/analyze", json={"audio_url": f"{base}/song.wav", "mime_type": "audio/wav"}, headers=AUTH)
    assert r.status_code == 413


def test_private_address_blocked_by_default(song):
    base, _, _ = song
    strict = TestClient(create_app(Settings(token=TOKEN, allow_private=False)))
    r = strict.post("/v1/analyze", json={"audio_url": f"{base}/song.wav", "mime_type": "audio/wav"}, headers=AUTH)
    assert r.status_code == 400


def test_host_allowlist(song):
    base, _, _ = song
    c = TestClient(create_app(Settings(token=TOKEN, allow_private=True, allowed_hosts=frozenset({"storage.example.com"}))))
    r = c.post("/v1/analyze", json={"audio_url": f"{base}/song.wav", "mime_type": "audio/wav"}, headers=AUTH)
    assert r.status_code == 400


def test_download_failed(client, song):
    base, _, _ = song
    r = client.post("/v1/analyze", json={"audio_url": f"{base}/missing.wav", "mime_type": "audio/wav"}, headers=AUTH)
    assert r.status_code == 502 and r.json() == {"error": "download_failed"}


def test_silence_is_422(client, file_server):
    root, base = file_server
    sf.write(root / "silence.wav", np.zeros(SR * 5, dtype=np.float32), SR)
    r = client.post("/v1/analyze", json={"audio_url": f"{base}/silence.wav", "mime_type": "audio/wav"}, headers=AUTH)
    assert r.status_code == 422 and r.json() == {"error": "no_musical_content"}


def test_analyze_wav(client, song):
    base, _, truth = song
    r = client.post("/v1/analyze", json={"audio_url": f"{base}/song.wav", "mime_type": "audio/wav", "duration_ms": 1}, headers=AUTH)
    assert r.status_code == 200
    body = r.json()
    assert body["engine"] == "librosa-hmm" and body["engineVersion"] == "1.1.0"
    assert chord_time_accuracy(body["chords"], truth) >= 0.8
    assert body["bpm"] == pytest.approx(96, rel=0.03)
    assert body["key"]["tonic"] == "D" and body["key"]["mode"] == "minor"
    assert isinstance(body.get("melody", []), list)


@pytest.mark.parametrize("ext,mime,args", [
    ("mp3", "audio/mpeg", ["-b:a", "192k"]),
    ("m4a", "audio/mp4", ["-c:a", "aac", "-b:a", "192k"]),
    ("flac", "audio/flac", []),
    ("aac", "audio/aac", ["-c:a", "aac", "-b:a", "192k"]),
])
def test_compressed_formats(client, song, ext, mime, args):
    base, root, truth = song
    out = root / f"song.{ext}"
    subprocess.run([ffmpeg_exe(), "-y", "-v", "error", "-i", str(root / "song.wav"), *args, str(out)], check=True)
    r = client.post("/v1/analyze", json={"audio_url": f"{base}/song.{ext}", "mime_type": mime}, headers=AUTH)
    assert r.status_code == 200, r.text
    assert chord_time_accuracy(r.json()["chords"], truth) >= 0.8
