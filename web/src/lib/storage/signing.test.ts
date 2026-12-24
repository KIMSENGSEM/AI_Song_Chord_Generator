import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { LocalStorage } from "./local";
import { parseRange } from "./range";
import {
  buildSignedFilePath,
  contentDisposition,
  deriveSigningKey,
  isSafeStorageKey,
  signFileUrlParams,
  verifyFileUrlParams,
} from "./signing";

const KEY = deriveSigningKey("test-secret-that-is-long-enough-123456");
const OTHER = deriveSigningKey("another-secret-that-is-long-enough-xyz");
const NOW = 1_800_000_000;
const objKey = "users/u1/audio/s1/up1.mp3";

function parse(p: string) {
  const url = new URL(p, "http://x");
  const key = decodeURIComponent(url.pathname.replace(/^\/api\/files\//, ""));
  return { key, exp: url.searchParams.get("exp"), sig: url.searchParams.get("sig"), downloadName: url.searchParams.get("dn") };
}

describe("signed file URLs", () => {
  it("verifies a freshly signed URL", () => {
    const p = buildSignedFilePath(KEY, objKey, 300, undefined, NOW);
    expect(p.startsWith("/api/files/users/u1/audio/s1/up1.mp3?")).toBe(true);
    expect(verifyFileUrlParams(KEY, parse(p), NOW)).toEqual({ ok: true });
  });

  it("rejects an expired URL", () => {
    const p = buildSignedFilePath(KEY, objKey, 300, undefined, NOW);
    expect(verifyFileUrlParams(KEY, parse(p), NOW + 301)).toEqual({ ok: false, reason: "expired" });
  });

  it("rejects tampering with key, expiry, download name or signature", () => {
    const p = parse(buildSignedFilePath(KEY, objKey, 300, "song.mp3", NOW));
    expect(verifyFileUrlParams(KEY, { ...p, key: "users/u2/audio/s1/up1.mp3" }, NOW).ok).toBe(false);
    expect(verifyFileUrlParams(KEY, { ...p, exp: String(Number(p.exp) + 3600) }, NOW).ok).toBe(false);
    expect(verifyFileUrlParams(KEY, { ...p, downloadName: "evil.html" }, NOW).ok).toBe(false);
    expect(verifyFileUrlParams(KEY, { ...p, downloadName: null }, NOW).ok).toBe(false);
    const flipped = (p.sig![0] === "A" ? "B" : "A") + p.sig!.slice(1);
    expect(verifyFileUrlParams(KEY, { ...p, sig: flipped }, NOW)).toEqual({ ok: false, reason: "bad_signature" });
  });

  it("rejects a signature made with another secret", () => {
    const p = parse(buildSignedFilePath(OTHER, objKey, 300, undefined, NOW));
    expect(verifyFileUrlParams(KEY, p, NOW)).toEqual({ ok: false, reason: "bad_signature" });
  });

  it("rejects malformed parameters", () => {
    expect(verifyFileUrlParams(KEY, { key: objKey, exp: null, sig: "x" }, NOW).ok).toBe(false);
    expect(verifyFileUrlParams(KEY, { key: objKey, exp: "1e9", sig: signFileUrlParams(KEY, objKey, 1e9) }, NOW)).toEqual({
      ok: false,
      reason: "malformed",
    });
    expect(verifyFileUrlParams(KEY, { key: objKey, exp: String(NOW + 10), sig: "short" }, NOW)).toEqual({ ok: false, reason: "malformed" });
  });

  it("rejects path traversal and unsafe keys even with a valid signature", () => {
    for (const bad of ["../etc/passwd", "users/../../secret", "/abs/path", "users//x", "users/./x", "a\\b", "users/%2e%2e/x", ""]) {
      expect(isSafeStorageKey(bad)).toBe(false);
      const sig = signFileUrlParams(KEY, bad, NOW + 100);
      expect(verifyFileUrlParams(KEY, { key: bad, exp: String(NOW + 100), sig }, NOW)).toEqual({ ok: false, reason: "bad_key" });
    }
    expect(() => buildSignedFilePath(KEY, "../x", 60)).toThrow();
    expect(isSafeStorageKey(objKey)).toBe(true);
  });

  it("requires a real secret", () => {
    expect(() => deriveSigningKey("short")).toThrow();
  });

  it("builds RFC 6266 Content-Disposition", () => {
    expect(contentDisposition("inline")).toBe("inline");
    expect(contentDisposition("attachment", 'Ca"fé.mp3')).toBe(`attachment; filename="Ca_f_.mp3"; filename*=UTF-8''Ca%22f%C3%A9.mp3`);
  });
});

describe("parseRange", () => {
  it("parses single ranges", () => {
    expect(parseRange(null, 100)).toBeNull();
    expect(parseRange("bytes=0-9", 100)).toEqual({ start: 0, end: 9 });
    expect(parseRange("bytes=50-", 100)).toEqual({ start: 50, end: 99 });
    expect(parseRange("bytes=-10", 100)).toEqual({ start: 90, end: 99 });
    expect(parseRange("bytes=90-500", 100)).toEqual({ start: 90, end: 99 });
  });
  it("flags unsatisfiable ranges and ignores multi-ranges", () => {
    expect(parseRange("bytes=100-", 100)).toBe("invalid");
    expect(parseRange("bytes=5-1", 100)).toBe("invalid");
    expect(parseRange("bytes=-0", 100)).toBe("invalid");
    expect(parseRange("bytes=0-1,5-6", 100)).toBeNull();
  });
});

describe("LocalStorage", () => {
  let dir: string;
  let storage: LocalStorage;
  beforeAll(async () => {
    dir = await mkdtemp(path.join(tmpdir(), "chordgen-storage-"));
    storage = new LocalStorage(dir, KEY, "http://localhost:3000");
  });
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("stores, reads, ranges, signs and deletes", async () => {
    await storage.put(objKey, Buffer.from("hello world"), { contentType: "audio/mpeg" });
    expect(await storage.exists(objKey)).toBe(true);
    expect((await storage.getBuffer(objKey)).toString()).toBe("hello world");
    expect((await storage.getRange(objKey, 6, 10)).toString()).toBe("world");
    expect(await storage.head(objKey)).toEqual({ size: 11, contentType: "audio/mpeg", downloadName: undefined });
    const url = await storage.signedGetUrl(objKey, { expiresIn: 60 });
    expect(url).toMatch(/^http:\/\/localhost:3000\/api\/files\/users\/u1\/audio\/s1\/up1\.mp3\?exp=\d+&sig=/);
    await storage.delete(objKey);
    expect(await storage.exists(objKey)).toBe(false);
  });

  it("refuses keys that escape the storage root", async () => {
    await expect(storage.put("../escape.txt", Buffer.from("x"), { contentType: "text/plain" })).rejects.toThrow();
    expect(() => storage.resolvePath("users/../../x")).toThrow();
  });
});
