/**
 * Audio intake rules shared by the bot and the Mini App upload endpoint.
 * The Bot API's getFile only serves files up to 20 MB, so bot uploads are capped there even
 * when MAX_AUDIO_UPLOAD_MB is larger. The Mini App posts directly to us, so it uses MAX_AUDIO_UPLOAD_MB.
 */
export const BOT_API_DOWNLOAD_LIMIT_BYTES = 20 * 1024 * 1024;

const MIME_TO_EXT: Record<string, string> = {
  "audio/mpeg": "mp3",
  "audio/mp3": "mp3",
  "audio/mp4": "m4a",
  "audio/x-m4a": "m4a",
  "audio/m4a": "m4a",
  "audio/aac": "aac",
  "audio/x-aac": "aac",
  "audio/wav": "wav",
  "audio/x-wav": "wav",
  "audio/wave": "wav",
  "audio/vnd.wave": "wav",
  "audio/ogg": "ogg",
  "audio/opus": "ogg",
  "audio/flac": "flac",
  "audio/x-flac": "flac",
  "audio/webm": "webm",
};

const EXT_TO_MIME: Record<string, string> = {
  mp3: "audio/mpeg",
  m4a: "audio/mp4",
  aac: "audio/aac",
  wav: "audio/wav",
  ogg: "audio/ogg",
  oga: "audio/ogg",
  opus: "audio/ogg",
  flac: "audio/flac",
  webm: "audio/webm",
};

export const SUPPORTED_FORMATS_LABEL = "MP3, M4A, AAC, WAV, OGG/Opus, FLAC, WebM";

export interface AudioCandidate {
  mimeType?: string | null;
  fileName?: string | null;
  sizeBytes?: number | null;
}

export type AudioCheck =
  | { ok: true; mimeType: string; ext: string }
  | { ok: false; reason: "unsupported_type" | "too_large" | "empty"; maxBytes: number };

function extOf(fileName?: string | null): string | undefined {
  const m = /\.([A-Za-z0-9]{2,5})$/.exec(fileName ?? "");
  return m?.[1].toLowerCase();
}

/** Decide whether a file is an audio format we accept, and normalise its MIME type and extension. */
export function checkAudio(file: AudioCandidate, maxBytes: number): AudioCheck {
  if (file.sizeBytes != null) {
    if (file.sizeBytes <= 0) return { ok: false, reason: "empty", maxBytes };
    if (file.sizeBytes > maxBytes) return { ok: false, reason: "too_large", maxBytes };
  }
  const mime = (file.mimeType ?? "").toLowerCase().split(";")[0].trim();
  const byMime = MIME_TO_EXT[mime];
  if (byMime) return { ok: true, mimeType: mime === "audio/mp3" ? "audio/mpeg" : mime, ext: byMime };
  // Some clients send application/octet-stream; fall back to the extension.
  if (!mime || mime === "application/octet-stream") {
    const ext = extOf(file.fileName);
    if (ext && EXT_TO_MIME[ext]) return { ok: true, mimeType: EXT_TO_MIME[ext], ext: ext === "oga" || ext === "opus" ? "ogg" : ext };
  }
  return { ok: false, reason: "unsupported_type", maxBytes };
}

/** Song title from audio metadata or file name ("my_song-final.mp3" → "my song-final"). */
export function titleFromFile(input: { title?: string | null; performer?: string | null; fileName?: string | null }): {
  title: string;
  artist?: string;
} {
  const title = input.title?.trim();
  const artist = input.performer?.trim() || undefined;
  if (title) return { title: title.slice(0, 200), artist };
  const base = (input.fileName ?? "").replace(/\.[^.]+$/, "").replace(/[_]+/g, " ").trim();
  return { title: (base || "Untitled song").slice(0, 200), artist };
}

export function formatMb(bytes: number): string {
  return `${Math.round((bytes / (1024 * 1024)) * 10) / 10} MB`;
}
