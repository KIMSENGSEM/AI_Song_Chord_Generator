"""Vercel entrypoint: exposes the FastAPI app (see app/main.py). Locally use `uvicorn app.main:app`."""
from app.main import app  # noqa: F401
