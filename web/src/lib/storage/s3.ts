/**
 * S3-compatible storage driver: AWS S3, Cloudflare R2 (endpoint https://<account>.r2.cloudflarestorage.com,
 * region "auto") and MinIO (endpoint + STORAGE_FORCE_PATH_STYLE=true). The bucket must be private.
 */
import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
  S3ServiceException,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { Readable } from "node:stream";
import type { ObjectStorage, PutOptions, SignedUrlOptions } from "./types";
import { contentDisposition, isSafeStorageKey } from "./signing";
import type { StoredObjectInfo } from "./local";

export interface S3Config {
  bucket: string;
  region: string;
  endpoint?: string;
  accessKeyId: string;
  secretAccessKey: string;
  forcePathStyle: boolean;
}

function assertKey(key: string) {
  if (!isSafeStorageKey(key)) throw new Error("Invalid storage key");
}

function isNotFound(err: unknown) {
  return (
    err instanceof S3ServiceException &&
    (err.name === "NotFound" || err.name === "NoSuchKey" || err.$metadata?.httpStatusCode === 404)
  );
}

async function readAll(stream: Readable, maxBytes = 1024 * 1024 * 1024): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of stream) {
    const b = Buffer.isBuffer(c) ? c : Buffer.from(c as Uint8Array);
    size += b.length;
    if (size > maxBytes) throw new Error("Object too large to buffer");
    chunks.push(b);
  }
  return Buffer.concat(chunks);
}

export class S3Storage implements ObjectStorage {
  readonly driver = "s3" as const;
  private readonly client: S3Client;

  constructor(private readonly cfg: S3Config) {
    this.client = new S3Client({
      region: cfg.region,
      endpoint: cfg.endpoint,
      forcePathStyle: cfg.forcePathStyle,
      credentials: { accessKeyId: cfg.accessKeyId, secretAccessKey: cfg.secretAccessKey },
    });
  }

  async put(key: string, body: Buffer | Uint8Array | Readable, opts: PutOptions): Promise<{ key: string; size: number }> {
    assertKey(key);
    // PutObject needs a known length. Streams are buffered (callers already cap upload size);
    // large browser uploads should use presignPut() and go straight to the bucket instead.
    const data = body instanceof Readable ? await readAll(body) : Buffer.from(body);
    await this.client.send(
      new PutObjectCommand({
        Bucket: this.cfg.bucket,
        Key: key,
        Body: data,
        ContentLength: data.length,
        ContentType: opts.contentType,
        ContentDisposition: opts.downloadName ? contentDisposition("attachment", opts.downloadName) : undefined,
      }),
    );
    return { key, size: data.length };
  }

  async getBuffer(key: string): Promise<Buffer> {
    assertKey(key);
    const res = await this.client.send(new GetObjectCommand({ Bucket: this.cfg.bucket, Key: key }));
    return Buffer.from(await res.Body!.transformToByteArray());
  }

  async getRange(key: string, start: number, endInclusive: number): Promise<Buffer> {
    assertKey(key);
    const res = await this.client.send(
      new GetObjectCommand({ Bucket: this.cfg.bucket, Key: key, Range: `bytes=${start}-${endInclusive}` }),
    );
    return Buffer.from(await res.Body!.transformToByteArray());
  }

  async delete(key: string): Promise<void> {
    assertKey(key);
    await this.client.send(new DeleteObjectCommand({ Bucket: this.cfg.bucket, Key: key }));
  }

  async exists(key: string): Promise<boolean> {
    return (await this.head(key)) !== null;
  }

  async head(key: string): Promise<StoredObjectInfo | null> {
    assertKey(key);
    try {
      const res = await this.client.send(new HeadObjectCommand({ Bucket: this.cfg.bucket, Key: key }));
      return { size: Number(res.ContentLength ?? 0), contentType: res.ContentType ?? "application/octet-stream" };
    } catch (err) {
      if (isNotFound(err)) return null;
      throw err;
    }
  }

  async signedGetUrl(key: string, opts?: SignedUrlOptions): Promise<string> {
    assertKey(key);
    return getSignedUrl(
      this.client,
      new GetObjectCommand({
        Bucket: this.cfg.bucket,
        Key: key,
        ResponseContentDisposition: opts?.downloadName ? contentDisposition("attachment", opts.downloadName) : undefined,
      }),
      { expiresIn: opts?.expiresIn ?? 300 },
    );
  }

  /**
   * Presigned PUT for direct browser uploads. The browser must send exactly this Content-Type.
   * The bucket needs a CORS rule allowing PUT from APP_URL.
   */
  async presignPut(key: string, opts: { contentType: string; expiresIn?: number; maxBytes?: number }): Promise<string> {
    assertKey(key);
    return getSignedUrl(
      this.client,
      new PutObjectCommand({ Bucket: this.cfg.bucket, Key: key, ContentType: opts.contentType }),
      { expiresIn: opts.expiresIn ?? 900 },
    );
  }
}
