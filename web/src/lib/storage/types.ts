/**
 * Object storage contract (owned by the Platform team; implemented in ./index.ts).
 * Drivers: "s3" (AWS S3 / Cloudflare R2 / MinIO), "blob" (Vercel Blob, private store) and "local" (dev: files under STORAGE_LOCAL_DIR,
 * served through an HMAC-signed, expiring route). Buckets are private: never build public URLs.
 */
import type { Readable } from "node:stream";

export interface PutOptions {
  contentType: string;
  /** Suggested filename for downloads (Content-Disposition). */
  downloadName?: string;
}

export interface SignedUrlOptions {
  /** Seconds until the URL expires. Default 300. */
  expiresIn?: number;
  /** Force a download with this filename instead of inline display. */
  downloadName?: string;
}

export interface ObjectStorage {
  readonly driver: "s3" | "blob" | "local";
  put(key: string, body: Buffer | Uint8Array | Readable, opts: PutOptions): Promise<{ key: string; size: number }>;
  getBuffer(key: string): Promise<Buffer>;
  delete(key: string): Promise<void>;
  exists(key: string): Promise<boolean>;
  /** Short-lived URL a browser, the analysis engine or Telegram can GET. */
  signedGetUrl(key: string, opts?: SignedUrlOptions): Promise<string>;
}

/**
 * Key layout — every key is namespaced by owner so access checks can also be enforced by prefix.
 *   users/{userId}/audio/{songId}/{uploadId}.{ext}
 *   users/{userId}/sheets/{sheetId}/images/{imageId}.{ext}
 *   users/{userId}/exports/{sheetId}/{exportId}.{pdf|png}
 */
export const storageKeys = {
  audio: (userId: string, songId: string, uploadId: string, ext: string) =>
    `users/${userId}/audio/${songId}/${uploadId}.${ext}`,
  sheetImage: (userId: string, sheetId: string, imageId: string, ext: string) =>
    `users/${userId}/sheets/${sheetId}/images/${imageId}.${ext}`,
  export: (userId: string, sheetId: string, exportId: string, ext: "pdf" | "png") =>
    `users/${userId}/exports/${sheetId}/${exportId}.${ext}`,
};
