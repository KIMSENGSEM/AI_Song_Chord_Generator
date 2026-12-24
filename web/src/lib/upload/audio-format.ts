/**
 * Audio upload whitelist: MP3, WAV, M4A, FLAC, AAC — checked by file extension AND by magic bytes.
 * Pure and isomorphic (no Node APIs) so the browser can run the same check before uploading.
 */
export const AUDIO_EXTENSIONS = ["mp3", "wav", "m4a", "flac", "aac"] as const;
export type AudioExtension = (typeof AUDIO_EXTENSIONS)[number];

export const AUDIO_MIME: Record<AudioExtension, string> = {
  mp3: "audio/mpeg",
  wav: "audio/wav",
  m4a: "audio/mp4",
  flac: "audio/flac",
  aac: "audio/aac",
};

/** `accept` attribute for <input type="file">. */
export const AUDIO_ACCEPT = ".mp3,.wav,.m4a,.flac,.aac,audio/mpeg,audio/wav,audio/x-wav,audio/mp4,audio/x-m4a,audio/flac,audio/aac";

/** Bytes to read from the start of a file for detection. */
export const SNIFF_BYTES = 4096;

export type DetectedFormat = AudioExtension | "id3";

export function extensionOf(filename: string): AudioExtension | null {
  const ext = filename.toLowerCase().match(/\.([a-z0-9]+)$/)?.[1];
  return ext && (AUDIO_EXTENSIONS as readonly string[]).includes(ext) ? (ext as AudioExtension) : null;
}

function ascii(b: Uint8Array, start: number, len: number): string {
  if (b.length < start + len) return "";
  let s = "";
  for (let i = start; i < start + len; i++) s += String.fromCharCode(b[i]);
  return s;
}

function detectAt(b: Uint8Array, o: number): DetectedFormat | null {
  if (b.length < o + 4) return null;
  const tag4 = ascii(b, o, 4);
  if ((tag4 === "RIFF" || tag4 === "RF64") && ascii(b, o + 8, 4) === "WAVE") return "wav";
  if (tag4 === "fLaC") return "flac";
  if (ascii(b, o + 4, 4) === "ftyp") return "m4a"; // ISO BMFF (MP4/M4A) container
  if (tag4 === "ADIF") return "aac";
  if (b[o] === 0xff) {
    const b1 = b[o + 1];
    // ADTS AAC: 12-bit sync, layer bits 00
    if ((b1 & 0xf6) === 0xf0) return "aac";
    // MPEG audio frame: 11-bit sync, version != reserved(01), layer != reserved(00)
    if ((b1 & 0xe0) === 0xe0 && ((b1 >> 3) & 0x03) !== 0x01 && ((b1 >> 1) & 0x03) !== 0x00) {
      const b2 = b[o + 2];
      if (b2 !== undefined && (b2 >> 4) !== 0x0f && ((b2 >> 2) & 0x03) !== 0x03) return "mp3";
    }
  }
  return null;
}

/**
 * Detect the container from the first bytes. An ID3v2 tag is skipped when the bytes after it are in
 * the buffer; otherwise "id3" is returned (a tag can precede MP3, AAC or FLAC data).
 */
export function detectAudioFormat(head: Uint8Array): DetectedFormat | null {
  if (ascii(head, 0, 3) === "ID3" && head.length >= 10) {
    const size = ((head[6] & 0x7f) << 21) | ((head[7] & 0x7f) << 14) | ((head[8] & 0x7f) << 7) | (head[9] & 0x7f);
    const footer = head[5] & 0x10 ? 10 : 0;
    const after = 10 + size + footer;
    if (head.length >= after + 4) return detectAt(head, after) ?? "id3";
    return "id3";
  }
  return detectAt(head, 0);
}

/** Does the detected content match what the extension claims? */
export function formatMatchesExtension(detected: DetectedFormat | null, ext: AudioExtension): boolean {
  if (!detected) return false;
  if (detected === ext) return true;
  if (detected === "id3") return ext === "mp3" || ext === "aac" || ext === "flac";
  // Some encoders save ADTS AAC as .m4a and MP4/AAC as .aac; both are AAC audio.
  if ((ext === "aac" && detected === "m4a") || (ext === "m4a" && detected === "aac")) return true;
  return false;
}

export type AudioCheck =
  | { ok: true; ext: AudioExtension; mimeType: string }
  | { ok: false; code: "unsupported_type" | "type_mismatch" | "too_large" | "empty"; message: string };

/** Validate name + size + first bytes. Used by the server and the browser. */
export function checkAudioFile(input: { filename: string; size: number; head: Uint8Array; maxBytes: number }): AudioCheck {
  const ext = extensionOf(input.filename);
  if (!ext) return { ok: false, code: "unsupported_type", message: "Only MP3, WAV, M4A, FLAC and AAC files are supported." };
  if (input.size === 0) return { ok: false, code: "empty", message: "The file is empty." };
  if (input.size > input.maxBytes) {
    return { ok: false, code: "too_large", message: `The file is larger than ${Math.floor(input.maxBytes / 1024 / 1024)} MB.` };
  }
  if (!formatMatchesExtension(detectAudioFormat(input.head), ext)) {
    return { ok: false, code: "type_mismatch", message: `The file content is not a valid ${ext.toUpperCase()} file.` };
  }
  return { ok: true, ext, mimeType: AUDIO_MIME[ext] };
}
