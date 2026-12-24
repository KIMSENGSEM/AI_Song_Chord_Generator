/**
 * HMAC signing for local-driver file URLs (`/api/files/<key>?exp=…&sig=…[&dn=…]`).
 * Pure functions (no env access) so they can be unit-tested.
 */
import { createHmac, timingSafeEqual } from "node:crypto";

const KEY_INFO = "chordgen/storage-url-signing/v1";

/** Derive a purpose-specific signing key so the raw AUTH_SECRET is never used directly. */
export function deriveSigningKey(secret: string): Buffer {
  if (!secret || secret.length < 16) throw new Error("A signing secret of at least 16 characters is required");
  return createHmac("sha256", secret).update(KEY_INFO).digest();
}

/** Keys are "/"-separated segments of [A-Za-z0-9._-], never "." or "..", never absolute or empty. */
const SEGMENT = /^[A-Za-z0-9._-]+$/;
export function isSafeStorageKey(key: string): boolean {
  if (typeof key !== "string" || key.length === 0 || key.length > 512) return false;
  const parts = key.split("/");
  return parts.every((p) => SEGMENT.test(p) && p !== "." && p !== "..");
}

function payload(key: string, exp: number, downloadName: string | undefined) {
  return `${key}\n${exp}\n${downloadName ?? ""}`;
}

export function signFileUrlParams(
  signingKey: Buffer,
  key: string,
  exp: number,
  downloadName?: string,
): string {
  return createHmac("sha256", signingKey).update(payload(key, exp, downloadName)).digest("base64url");
}

export type VerifyResult = { ok: true } | { ok: false; reason: "bad_key" | "malformed" | "expired" | "bad_signature" };

export function verifyFileUrlParams(
  signingKey: Buffer,
  input: { key: string; exp: string | null; sig: string | null; downloadName?: string | null },
  nowSec: number = Math.floor(Date.now() / 1000),
): VerifyResult {
  if (!isSafeStorageKey(input.key)) return { ok: false, reason: "bad_key" };
  if (!input.exp || !/^\d{1,12}$/.test(input.exp) || !input.sig || !/^[A-Za-z0-9_-]{43}$/.test(input.sig)) {
    return { ok: false, reason: "malformed" };
  }
  const exp = Number(input.exp);
  const expected = Buffer.from(signFileUrlParams(signingKey, input.key, exp, input.downloadName ?? undefined), "base64url");
  const received = Buffer.from(input.sig, "base64url");
  // Check the signature before expiry so callers cannot probe expiry of forged URLs; both are constant-time.
  if (expected.length !== received.length || !timingSafeEqual(expected, received)) return { ok: false, reason: "bad_signature" };
  if (exp < nowSec) return { ok: false, reason: "expired" };
  return { ok: true };
}

/** Build the path + query for a signed local file URL. Each key segment is URL-encoded. */
export function buildSignedFilePath(
  signingKey: Buffer,
  key: string,
  expiresInSec: number,
  downloadName?: string,
  nowSec: number = Math.floor(Date.now() / 1000),
): string {
  if (!isSafeStorageKey(key)) throw new Error(`Unsafe storage key: ${key}`);
  const exp = nowSec + Math.max(1, Math.floor(expiresInSec));
  const sig = signFileUrlParams(signingKey, key, exp, downloadName);
  const qs = new URLSearchParams({ exp: String(exp), sig });
  if (downloadName) qs.set("dn", downloadName);
  return `/api/files/${key.split("/").map(encodeURIComponent).join("/")}?${qs.toString()}`;
}

/** RFC 6266 Content-Disposition with an ASCII fallback and a UTF-8 filename*. */
export function contentDisposition(type: "inline" | "attachment", filename?: string): string {
  if (!filename) return type;
  const ascii = filename.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
  return `${type}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(filename)}`;
}
