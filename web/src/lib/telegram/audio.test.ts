import { describe, expect, it } from "vitest";
import { checkAudio, titleFromFile } from "./audio";

const MB = 1024 * 1024;

describe("checkAudio", () => {
  it("accepts common audio types and normalises them", () => {
    expect(checkAudio({ mimeType: "audio/mp3", sizeBytes: MB }, 20 * MB)).toEqual({ ok: true, mimeType: "audio/mpeg", ext: "mp3" });
    expect(checkAudio({ mimeType: "audio/x-m4a", sizeBytes: MB }, 20 * MB)).toMatchObject({ ok: true, ext: "m4a" });
    expect(checkAudio({ mimeType: "audio/ogg; codecs=opus", sizeBytes: MB }, 20 * MB)).toMatchObject({ ok: true, ext: "ogg" });
  });
  it("falls back to the extension for octet-stream", () => {
    expect(checkAudio({ mimeType: "application/octet-stream", fileName: "a.WAV", sizeBytes: 10 }, MB)).toMatchObject({ ok: true, ext: "wav" });
    expect(checkAudio({ fileName: "voice.opus", sizeBytes: 10 }, MB)).toMatchObject({ ok: true, ext: "ogg" });
  });
  it("rejects other types, empty files and oversize files", () => {
    expect(checkAudio({ mimeType: "application/pdf", fileName: "x.mp3", sizeBytes: 10 }, MB)).toMatchObject({ ok: false, reason: "unsupported_type" });
    expect(checkAudio({ mimeType: "video/mp4", sizeBytes: 10 }, MB)).toMatchObject({ ok: false, reason: "unsupported_type" });
    expect(checkAudio({ mimeType: "audio/mpeg", sizeBytes: 0 }, MB)).toMatchObject({ ok: false, reason: "empty" });
    expect(checkAudio({ mimeType: "audio/mpeg", sizeBytes: MB + 1 }, MB)).toMatchObject({ ok: false, reason: "too_large" });
  });
});

describe("titleFromFile", () => {
  it("prefers metadata, then the file name", () => {
    expect(titleFromFile({ title: " Song ", performer: "Band" })).toEqual({ title: "Song", artist: "Band" });
    expect(titleFromFile({ fileName: "my_song_v2.mp3" })).toEqual({ title: "my song v2", artist: undefined });
    expect(titleFromFile({})).toEqual({ title: "Untitled song", artist: undefined });
  });
});
