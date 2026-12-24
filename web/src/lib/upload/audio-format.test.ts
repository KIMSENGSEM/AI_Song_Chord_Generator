import { describe, expect, it } from "vitest";
import { checkAudioFile, detectAudioFormat, extensionOf, formatMatchesExtension } from "./audio-format";

const bytes = (...parts: (string | number[])[]) =>
  new Uint8Array(parts.flatMap((p) => (typeof p === "string" ? [...p].map((c) => c.charCodeAt(0)) : p)));

/** A real 44-byte PCM WAV header + 4 samples. */
function wav(): Uint8Array {
  const b = Buffer.alloc(52);
  b.write("RIFF", 0);
  b.writeUInt32LE(44, 4);
  b.write("WAVEfmt ", 8);
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20);
  b.writeUInt16LE(1, 22);
  b.writeUInt32LE(44100, 24);
  b.writeUInt32LE(88200, 28);
  b.writeUInt16LE(2, 32);
  b.writeUInt16LE(16, 34);
  b.write("data", 36);
  b.writeUInt32LE(8, 40);
  return new Uint8Array(b);
}

describe("detectAudioFormat", () => {
  it("detects WAV, FLAC, M4A, ADTS AAC and MPEG frames", () => {
    expect(detectAudioFormat(wav())).toBe("wav");
    expect(detectAudioFormat(bytes("fLaC", [0, 0, 0, 34]))).toBe("flac");
    expect(detectAudioFormat(bytes([0, 0, 0, 0x20], "ftypM4A ", [0, 0, 0, 0]))).toBe("m4a");
    expect(detectAudioFormat(bytes([0xff, 0xf1, 0x50, 0x80]))).toBe("aac");
    expect(detectAudioFormat(bytes([0xff, 0xfb, 0x90, 0x64]))).toBe("mp3"); // MPEG-1 Layer III, 128 kbps
  });

  it("skips an ID3v2 tag when the following frame is in the buffer", () => {
    const tag = bytes("ID3", [3, 0, 0, 0, 0, 0, 4], [1, 2, 3, 4]);
    expect(detectAudioFormat(new Uint8Array([...tag, 0xff, 0xfb, 0x90, 0x64]))).toBe("mp3");
    expect(detectAudioFormat(new Uint8Array([...tag, ...bytes("fLaC")]))).toBe("flac");
    expect(detectAudioFormat(bytes("ID3", [3, 0, 0, 0, 0, 0x7f, 0x7f]))).toBe("id3");
  });

  it("rejects non-audio content", () => {
    expect(detectAudioFormat(bytes("%PDF-1.7"))).toBeNull();
    expect(detectAudioFormat(bytes([0x89], "PNG"))).toBeNull();
    expect(detectAudioFormat(bytes("<html><body>"))).toBeNull();
    expect(detectAudioFormat(bytes("MZ", [0x90, 0]))).toBeNull();
    expect(detectAudioFormat(bytes("RIFF", [0, 0, 0, 0], "AVI "))).toBeNull();
    expect(detectAudioFormat(new Uint8Array([0xff, 0xff, 0xff, 0xff]))).toBeNull();
    expect(detectAudioFormat(new Uint8Array([]))).toBeNull();
  });
});

describe("extension + content", () => {
  it("whitelists extensions case-insensitively", () => {
    expect(extensionOf("Song.MP3")).toBe("mp3");
    expect(extensionOf("a.b.flac")).toBe("flac");
    expect(extensionOf("video.mp4")).toBeNull();
    expect(extensionOf("noext")).toBeNull();
    expect(extensionOf("evil.mp3.exe")).toBeNull();
  });

  it("requires the content to match the extension", () => {
    expect(formatMatchesExtension("wav", "mp3")).toBe(false);
    expect(formatMatchesExtension("id3", "mp3")).toBe(true);
    expect(formatMatchesExtension("id3", "wav")).toBe(false);
    expect(formatMatchesExtension("aac", "m4a")).toBe(true);
    expect(formatMatchesExtension(null, "mp3")).toBe(false);
  });

  it("checkAudioFile reports type, mismatch, size and emptiness", () => {
    const max = 1024;
    expect(checkAudioFile({ filename: "a.wav", size: 52, head: wav(), maxBytes: max })).toEqual({ ok: true, ext: "wav", mimeType: "audio/wav" });
    expect(checkAudioFile({ filename: "a.mp3", size: 52, head: wav(), maxBytes: max })).toMatchObject({ ok: false, code: "type_mismatch" });
    expect(checkAudioFile({ filename: "a.ogg", size: 52, head: wav(), maxBytes: max })).toMatchObject({ ok: false, code: "unsupported_type" });
    expect(checkAudioFile({ filename: "a.wav", size: 2048, head: wav(), maxBytes: max })).toMatchObject({ ok: false, code: "too_large" });
    expect(checkAudioFile({ filename: "a.wav", size: 0, head: new Uint8Array(), maxBytes: max })).toMatchObject({ ok: false, code: "empty" });
  });
});
