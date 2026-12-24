/**
 * Local-disk storage driver (development / single-machine deployments).
 * Files live under <root>/objects/<key>; metadata (content type, download name) under <root>/meta/<key>.json.
 * Browsers fetch files through `/api/files/<key>` with an HMAC signature and expiry (see ./signing.ts).
 */
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { randomBytes } from "node:crypto";
import type { ObjectStorage, PutOptions, SignedUrlOptions } from "./types";
import { buildSignedFilePath, isSafeStorageKey } from "./signing";

export interface StoredObjectInfo {
  size: number;
  contentType: string;
  downloadName?: string;
}

const EXT_TYPES: Record<string, string> = {
  mp3: "audio/mpeg",
  wav: "audio/wav",
  flac: "audio/flac",
  m4a: "audio/mp4",
  aac: "audio/aac",
  pdf: "application/pdf",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
};

export function guessContentType(key: string): string {
  const ext = key.split(".").pop()?.toLowerCase() ?? "";
  return EXT_TYPES[ext] ?? "application/octet-stream";
}

export class LocalStorage implements ObjectStorage {
  readonly driver = "local" as const;
  private readonly objectsDir: string;
  private readonly metaDir: string;

  constructor(
    root: string,
    private readonly signingKey: Buffer,
    /** Absolute origin used to build signed URLs (APP_URL), e.g. "http://localhost:3000". */
    private readonly baseUrl: string,
  ) {
    const abs = path.resolve(root);
    this.objectsDir = path.join(abs, "objects");
    this.metaDir = path.join(abs, "meta");
  }

  /** Resolve a key to a path inside the objects dir; throws on anything that could escape it. */
  resolvePath(key: string, dir: "objects" | "meta" = "objects"): string {
    if (!isSafeStorageKey(key)) throw new Error("Invalid storage key");
    const base = dir === "objects" ? this.objectsDir : this.metaDir;
    const full = path.resolve(base, ...key.split("/")) + (dir === "meta" ? ".json" : "");
    if (!full.startsWith(base + path.sep)) throw new Error("Invalid storage key");
    return full;
  }

  async put(key: string, body: Buffer | Uint8Array | Readable, opts: PutOptions): Promise<{ key: string; size: number }> {
    const file = this.resolvePath(key);
    await mkdir(path.dirname(file), { recursive: true });
    const tmp = `${file}.${randomBytes(6).toString("hex")}.part`;
    let size = 0;
    try {
      if (body instanceof Readable) {
        const counter = new Transform({
          transform(chunk: Buffer, _enc, cb) {
            size += chunk.length;
            cb(null, chunk);
          },
        });
        await pipeline(body, counter, createWriteStream(tmp));
      } else {
        size = body.byteLength;
        await writeFile(tmp, body);
      }
      await rename(tmp, file);
    } catch (err) {
      await rm(tmp, { force: true });
      throw err;
    }
    const meta = this.resolvePath(key, "meta");
    await mkdir(path.dirname(meta), { recursive: true });
    await writeFile(meta, JSON.stringify({ contentType: opts.contentType, downloadName: opts.downloadName }));
    return { key, size };
  }

  async getBuffer(key: string): Promise<Buffer> {
    return readFile(this.resolvePath(key));
  }

  async getRange(key: string, start: number, endInclusive: number): Promise<Buffer> {
    const chunks: Buffer[] = [];
    for await (const c of createReadStream(this.resolvePath(key), { start, end: endInclusive })) chunks.push(c as Buffer);
    return Buffer.concat(chunks);
  }

  async delete(key: string): Promise<void> {
    await rm(this.resolvePath(key), { force: true });
    await rm(this.resolvePath(key, "meta"), { force: true });
  }

  async exists(key: string): Promise<boolean> {
    return (await this.head(key)) !== null;
  }

  async head(key: string): Promise<StoredObjectInfo | null> {
    try {
      const s = await stat(this.resolvePath(key));
      if (!s.isFile()) return null;
      let meta: { contentType?: string; downloadName?: string } = {};
      try {
        meta = JSON.parse(await readFile(this.resolvePath(key, "meta"), "utf8"));
      } catch {
        // metadata is optional; fall back to the extension
      }
      return { size: s.size, contentType: meta.contentType ?? guessContentType(key), downloadName: meta.downloadName };
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw err;
    }
  }

  /** Node stream for the file route (Range support). */
  createReadStream(key: string, range?: { start: number; end: number }) {
    return createReadStream(this.resolvePath(key), range);
  }

  async signedGetUrl(key: string, opts?: SignedUrlOptions): Promise<string> {
    const p = buildSignedFilePath(this.signingKey, key, opts?.expiresIn ?? 300, opts?.downloadName);
    return new URL(p, this.baseUrl).toString();
  }
}
