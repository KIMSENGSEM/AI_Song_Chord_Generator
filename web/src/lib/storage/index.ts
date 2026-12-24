/**
 * Object storage entry point (Platform team). Import `getStorage()` from "@/lib/storage".
 *
 * - S3 driver when STORAGE_BUCKET + STORAGE_ACCESS_KEY_ID + STORAGE_SECRET_ACCESS_KEY are set
 *   (works with AWS S3, Cloudflare R2 and MinIO via STORAGE_ENDPOINT / STORAGE_FORCE_PATH_STYLE).
 * - Vercel Blob driver when BLOB_READ_WRITE_TOKEN is set (private store, presigned URLs).
 * - Otherwise the local driver: files under STORAGE_LOCAL_DIR (default ./.storage), served through
 *   HMAC-signed, expiring `/api/files/<key>` URLs.
 */
import "server-only";
import path from "node:path";
import { env, isBlobConfigured, isS3Configured } from "@/lib/env";
import type { ObjectStorage } from "./types";
import { LocalStorage, type StoredObjectInfo } from "./local";
import { S3Storage } from "./s3";
import { BlobStorage } from "./blob";
import { deriveSigningKey } from "./signing";

export type { ObjectStorage, PutOptions, SignedUrlOptions } from "./types";
export { storageKeys } from "./types";
export type { StoredObjectInfo } from "./local";

/** The contract plus a few helpers both drivers implement (used by the upload flow and file route). */
export interface PlatformStorage extends ObjectStorage {
  head(key: string): Promise<StoredObjectInfo | null>;
  getRange(key: string, start: number, endInclusive: number): Promise<Buffer>;
}

type AnyStorage = LocalStorage | S3Storage | BlobStorage;
const globalForStorage = globalThis as unknown as { platformStorage?: AnyStorage };

export function getStorage(): PlatformStorage {
  if (globalForStorage.platformStorage) return globalForStorage.platformStorage;
  const e = env();
  let storage: AnyStorage;
  if (isS3Configured()) {
    storage = new S3Storage({
      bucket: e.STORAGE_BUCKET!,
      region: e.STORAGE_REGION,
      endpoint: e.STORAGE_ENDPOINT,
      accessKeyId: e.STORAGE_ACCESS_KEY_ID!,
      secretAccessKey: e.STORAGE_SECRET_ACCESS_KEY!,
      forcePathStyle: e.STORAGE_FORCE_PATH_STYLE === "true",
    });
  } else if (isBlobConfigured()) {
    storage = new BlobStorage(e.BLOB_READ_WRITE_TOKEN);
  } else {
    storage = new LocalStorage(localStorageRoot(), localSigningKey(), e.APP_URL);
  }
  globalForStorage.platformStorage = storage;
  return storage;
}

/** The S3 driver when configured, else null. */
export function getS3Storage(): S3Storage | null {
  const s = getStorage();
  return s instanceof S3Storage ? s : null;
}

/** A driver that supports presigned direct browser uploads (S3 or Blob), else null. */
export function getPresignStorage(): S3Storage | BlobStorage | null {
  const s = getStorage();
  return s instanceof S3Storage || s instanceof BlobStorage ? s : null;
}

/** The local driver when active (used by /api/files), else null. */
export function getLocalStorage(): LocalStorage | null {
  const s = getStorage();
  return s instanceof LocalStorage ? s : null;
}

export function localStorageRoot(): string {
  return path.resolve(/*turbopackIgnore: true*/ env().STORAGE_LOCAL_DIR || path.join(process.cwd(), ".storage"));
}

let signingKey: Buffer | undefined;
/** Signing key for local file URLs and upload tokens, derived from AUTH_SECRET. */
export function localSigningKey(): Buffer {
  signingKey ??= deriveSigningKey(env().AUTH_SECRET);
  return signingKey;
}
