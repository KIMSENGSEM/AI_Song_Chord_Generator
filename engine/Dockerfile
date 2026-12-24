# Chord analysis engine — docs/contracts/engine-api.md
# Build:  docker build -t chord-engine engine/
# Run:    docker run -p 8001:8001 -e ENGINE_TOKEN=... -e ENGINE_ALLOWED_HOSTS=<bucket-host> chord-engine
FROM python:3.14-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    NUMBA_CACHE_DIR=/tmp/numba-cache

WORKDIR /srv
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt \
    # imageio-ffmpeg ships a static ffmpeg binary in its wheel; fail the build if it is missing.
    && python -c "import imageio_ffmpeg; print(imageio_ffmpeg.get_ffmpeg_exe())"

COPY app ./app
RUN useradd --system --uid 10001 engine && mkdir -p /tmp/numba-cache && chown engine /tmp/numba-cache
USER engine

EXPOSE 8001
HEALTHCHECK NONE
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8001", "--workers", "1"]
