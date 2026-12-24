"""HTTP service implementing docs/contracts/engine-api.md (v1).

Run: engine/.venv/Scripts/python -m uvicorn app.main:app --port 8001   (from engine/)
"""

from __future__ import annotations

import hmac
import ipaddress
import logging
import os
import socket
import tempfile
import threading
import time
from dataclasses import dataclass, field
from urllib.parse import urlsplit

import httpx
from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field
from starlette.exceptions import HTTPException as StarletteHTTPException

from . import ENGINE_ID, ENGINE_VERSION
from .analysis import DecodeError, NoMusicalContent, TooLong, analyze_signal, decode_audio

log = logging.getLogger("engine")

SUPPORTED_MIME = {
    "audio/mpeg", "audio/mp3", "audio/mpeg3", "audio/x-mpeg-3",
    "audio/wav", "audio/x-wav", "audio/wave", "audio/vnd.wave",
    "audio/mp4", "audio/m4a", "audio/x-m4a", "audio/aac", "audio/x-aac", "audio/aacp",
    "audio/flac", "audio/x-flac",
    "application/octet-stream",  # some storages lose the type; ffmpeg probes the content anyway
}


def _env_float(name: str, default: float) -> float:
    v = os.environ.get(name)
    return float(v) if v else default


@dataclass
class Settings:
    token: str = field(default_factory=lambda: os.environ.get("ENGINE_TOKEN", ""))
    max_bytes: int = field(default_factory=lambda: int(_env_float("ENGINE_MAX_BYTES", 100 * 1024 * 1024)))
    download_timeout_s: float = field(default_factory=lambda: _env_float("ENGINE_DOWNLOAD_TIMEOUT_S", 60.0))
    max_duration_s: float = field(default_factory=lambda: _env_float("ENGINE_MAX_DURATION_S", 20 * 60))
    max_concurrency: int = field(default_factory=lambda: int(_env_float("ENGINE_MAX_CONCURRENCY", 2)))
    # Comma-separated host allowlist for audio_url (recommended in production: your bucket host).
    allowed_hosts: frozenset[str] = field(
        default_factory=lambda: frozenset(
            h.strip().lower() for h in os.environ.get("ENGINE_ALLOWED_HOSTS", "").split(",") if h.strip()
        )
    )
    # Block private/loopback/link-local targets unless explicitly allowed (dev: local storage driver).
    allow_private: bool = field(default_factory=lambda: os.environ.get("ENGINE_ALLOW_PRIVATE_URLS", "") == "1")


class AnalyzeRequest(BaseModel):
    audio_url: str = Field(min_length=1, max_length=4096)
    mime_type: str = Field(min_length=1, max_length=100)
    duration_ms: int | None = Field(default=None, ge=0)


class ApiError(Exception):
    def __init__(self, status: int, code: str):
        self.status, self.code = status, code


def _check_url(url: str, s: Settings) -> None:
    """Only http(s); optional host allowlist; no private/loopback/link-local IPs unless allowed."""
    parts = urlsplit(url)
    if parts.scheme not in ("http", "https") or not parts.hostname:
        raise ApiError(400, "bad_request")
    host = parts.hostname.lower()
    if s.allowed_hosts and host not in s.allowed_hosts:
        raise ApiError(400, "bad_request")
    if s.allow_private:
        return
    try:
        infos = socket.getaddrinfo(host, parts.port or (443 if parts.scheme == "https" else 80))
    except socket.gaierror as e:
        raise ApiError(502, "download_failed") from e
    for info in infos:
        ip = ipaddress.ip_address(info[4][0])
        if ip.is_private or ip.is_loopback or ip.is_link_local or ip.is_reserved or ip.is_multicast or ip.is_unspecified:
            raise ApiError(400, "bad_request")


def download(url: str, dest, s: Settings) -> int:
    """Stream `url` into the open file `dest`, enforcing size and wall-clock limits."""
    deadline = time.monotonic() + s.download_timeout_s

    def on_request(req: httpx.Request) -> None:  # re-validate every redirect hop
        _check_url(str(req.url), s)

    _check_url(url, s)
    size = 0
    try:
        with httpx.Client(
            timeout=httpx.Timeout(min(30.0, s.download_timeout_s)), follow_redirects=True, max_redirects=3,
            event_hooks={"request": [on_request]},
        ) as client:
            with client.stream("GET", url) as resp:
                if resp.status_code != 200:
                    log.warning("download status %s", resp.status_code)
                    raise ApiError(502, "download_failed")
                declared = resp.headers.get("content-length")
                if declared and declared.isdigit() and int(declared) > s.max_bytes:
                    raise ApiError(413, "too_large")
                for chunk in resp.iter_bytes(64 * 1024):
                    size += len(chunk)
                    if size > s.max_bytes:
                        raise ApiError(413, "too_large")
                    if time.monotonic() > deadline:
                        raise ApiError(502, "download_failed")
                    dest.write(chunk)
    except httpx.HTTPError as e:
        log.warning("download failed: %s", type(e).__name__)
        raise ApiError(502, "download_failed") from e
    return size


def create_app(settings: Settings | None = None) -> FastAPI:
    s = settings or Settings()
    if not s.token:
        log.error("ENGINE_TOKEN is not set: every request will be rejected with 401")
    slots = threading.BoundedSemaphore(max(1, s.max_concurrency))
    app = FastAPI(title="Chord analysis engine", version=ENGINE_VERSION, docs_url=None, redoc_url=None, openapi_url=None)

    @app.middleware("http")
    async def auth(request: Request, call_next):
        header = request.headers.get("authorization", "")
        supplied = header[7:] if header[:7].lower() == "bearer " else ""
        # Constant-time compare; an unset server token never matches.
        if not s.token or not hmac.compare_digest(supplied.encode(), s.token.encode()):
            return JSONResponse({"error": "unauthorized"}, status_code=401)
        return await call_next(request)

    @app.exception_handler(ApiError)
    async def api_error(_req: Request, exc: ApiError):
        return JSONResponse({"error": exc.code}, status_code=exc.status)

    @app.exception_handler(RequestValidationError)
    async def bad_request(_req: Request, _exc: RequestValidationError):
        return JSONResponse({"error": "bad_request"}, status_code=400)

    @app.exception_handler(StarletteHTTPException)
    async def http_error(_req: Request, exc: StarletteHTTPException):
        return JSONResponse({"error": "not_found" if exc.status_code == 404 else "bad_request"}, status_code=exc.status_code)

    @app.exception_handler(Exception)
    async def internal(_req: Request, exc: Exception):
        log.exception("internal error", exc_info=exc)
        return JSONResponse({"error": "internal"}, status_code=500)

    @app.get("/v1/health")
    def health():
        return {"ok": True, "engine": ENGINE_ID, "version": ENGINE_VERSION}

    @app.post("/v1/analyze")
    def analyze(req: AnalyzeRequest):  # sync def → runs in the threadpool (CPU-bound work)
        if req.mime_type.split(";")[0].strip().lower() not in SUPPORTED_MIME:
            raise ApiError(400, "unsupported_audio")
        if not slots.acquire(blocking=False):
            return JSONResponse({"error": "busy"}, status_code=503)
        try:
            t0 = time.monotonic()
            with tempfile.TemporaryDirectory(prefix="engine-") as tmp:
                path = os.path.join(tmp, "input")
                with open(path, "wb") as f:
                    size = download(req.audio_url, f, s)
                if size == 0:
                    raise ApiError(400, "unsupported_audio")
                try:
                    y = decode_audio(path, s.max_duration_s)
                except DecodeError:
                    raise ApiError(400, "unsupported_audio")
                except TooLong:
                    raise ApiError(413, "too_large")
            try:
                result = analyze_signal(y)
            except NoMusicalContent:
                raise ApiError(422, "no_musical_content")
            log.info("analyzed %d bytes, %.1fs audio in %.1fs", size, len(y) / 22050, time.monotonic() - t0)
            return result
        finally:
            slots.release()

    return app


logging.basicConfig(level=os.environ.get("ENGINE_LOG_LEVEL", "INFO"))
app = create_app()
