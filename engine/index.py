"""Vercel entrypoint: exposes the FastAPI app (see app/main.py). Locally use `uvicorn app.main:app`.

Vercel's Python bundle drops `.pyi` files, but librosa builds its lazy imports
from `__init__.pyi` stubs. Copies of those stubs (matching the pinned librosa
version) live in `vercel_stubs/` as `__init__.stubi` (an extension the bundle
keeps; lazy_loader reads any path ending in "i" as the stub itself). The loader
falls back to them only when the installed stub is missing.
"""
import os

import lazy_loader

_STUB_ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "vercel_stubs")
_attach_stub = lazy_loader.attach_stub


def _attach_stub_with_fallback(package_name, filename):
    stub = os.path.splitext(filename)[0] + ".pyi"
    if not os.path.exists(stub):
        parts = package_name.split(".")
        candidate = os.path.join(_STUB_ROOT, *parts, "__init__.stubi")
        if os.path.exists(candidate):
            filename = candidate
    return _attach_stub(package_name, filename)


lazy_loader.attach_stub = _attach_stub_with_fallback

from app.main import app  # noqa: E402,F401
