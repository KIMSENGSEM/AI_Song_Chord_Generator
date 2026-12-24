/**
 * Vercel Blob storage driver (private store). Selected when BLOB_READ_WRITE_TOKEN is set and S3 is
 * not configured. Objects are never public: browsers, the analysis engine and Telegram get
 * short-lived presigned GET URLs, and browsers upload straight to Blob with a presigned PUT
 * (no 4.5 MB function body limit).
 */
import { BlobNotFoundError, del, get, head, issueSignedToken, presignUrl, put } from "@vercel/blob";
import { Readable } from "node:stream";
import type { ObjectStorage, PutOptions, SignedUrlOptions } from "./types";
import { isSafeStorageKey } from "./signing";
import type { StoredObjectInfo } from "./local";

function assertKey(key: string) {
  if (!isSafeStorageKey(key)) throw new Error("Invalid storage key");
}

async function toBuffer(body: Buffer | Uint8Array | Readable, maxBytes = 1024 * 1024 * 1024): Promise<Buffer> {
  if (!(body instanceof Readable)) return Buffer.from(body);
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of body) {
    const b = Buffer.isBuffer(c) ? c : Buffer.from(c as Uint8Array);
    size += b.length;
    if (size > maxBytes) throw new Error("Object too large to buffer");
    chunks.push(b);
  }
  return Buffer.concat(chunks);
}

export class BlobStorage implements ObjectStorage {
  readonly driver = "blob" as const;

  constructor(private readonly token?: string) {}

  private opts() {
    return this.token ? { token: this.token } : {};
  }

  private async presign(key: string, operation: "get" | "head", expiresIn: number): Promise<string> {
    const validUntil = Date.now() + expiresIn * 1000;
    const signed = await issueSignedToken({ ...this.opts(), pathname: key, operations: [operation], validUntil });
    const { presignedUrl } = await presignUrl(signed, { operation, pathname: key, access: "private", validUntil });
    return presignedUrl;
  }

  async put(key: string, body: Buffer | Uint8Array | Readable, opts: PutOptions): Promise<{ key: string; size: number }> {
    assertKey(key);
    const data = await toBuffer(body);
    await put(key, data, {
      ...this.opts(),
      access: "private",
      contentType: opts.contentType,
      addRandomSuffix: false,
      allowOverwrite: true,
    });
    return { key, size: data.length };
  }

  async getBuffer(key: string): Promise<Buffer> {
    assertKey(key);
    const res = await get(key, { ...this.opts(), access: "private", useCache: false });
    if (!res || res.statusCode !== 200) throw new Error(`Blob not found: ${key}`);
    return Buffer.from(await new Response(res.stream).arrayBuffer());
  }

  async getRange(key: string, start: number, endInclusive: number): Promise<Buffer> {
    assertKey(key);
    const url = await this.presign(key, "get", 60);
    const res = await fetch(url, { headers: { Range: `bytes=${start}-${endInclusive}` } });
    if (res.status !== 206 && res.status !== 200) throw new Error(`Blob range read failed (${res.status})`);
    const buf = Buffer.from(await res.arrayBuffer());
    // A 200 means the server ignored the range; slice it ourselves.
    return res.status === 200 ? buf.subarray(start, endInclusive + 1) : buf;
  }

  async delete(key: string): Promise<void> {
    assertKey(key);
    await del(key, this.opts());
  }

  async exists(key: string): Promise<boolean> {
    return (await this.head(key)) !== null;
  }

  async head(key: string): Promise<StoredObjectInfo | null> {
    assertKey(key);
    try {
      const info = await head(key, this.opts());
      return { size: info.size, contentType: info.contentType || "application/octet-stream" };
    } catch (err) {
      if (err instanceof BlobNotFoundError) return null;
      throw err;
    }
  }

  async signedGetUrl(key: string, opts?: SignedUrlOptions): Promise<string> {
    assertKey(key);
    // Private blobs are served with Content-Disposition: attachment (named after the key's last
    // segment); <audio> playback and server-side fetches ignore it. The query is signed, so it is
    // returned untouched.
    return this.presign(key, "get", opts?.expiresIn ?? 300);
  }

  /**
   * Presigned PUT for direct browser uploads. The browser sends the raw file body with exactly
   * this Content-Type; Blob enforces the size cap and refuses to overwrite.
   */
  async presignPut(key: string, opts: { contentType: string; expiresIn?: number; maxBytes?: number }): Promise<string> {
    assertKey(key);
    const validUntil = Date.now() + (opts.expiresIn ?? 900) * 1000;
    const signed = await issueSignedToken({ ...this.opts(), pathname: key, operations: ["put"], validUntil });
    const { presignedUrl } = await presignUrl(signed, {
      operation: "put",
      pathname: key,
      access: "private",
      validUntil,
      allowedContentTypes: [opts.contentType],
      maximumSizeInBytes: opts.maxBytes,
      addRandomSuffix: false,
      allowOverwrite: false,
    });
    return presignedUrl;
  }
}
