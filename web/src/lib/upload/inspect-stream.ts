/**
 * Transform used while streaming an upload to storage: enforces the size limit, computes SHA-256,
 * and holds the data back until the first bytes pass the magic-byte check (so a rejected file
 * never reaches storage beyond the sniff buffer).
 */
import { createHash } from "node:crypto";
import { Transform, type TransformCallback } from "node:stream";
import { SNIFF_BYTES } from "./audio-format";

export class UploadRejectedError extends Error {
  constructor(
    readonly code: "too_large" | "unsupported_type" | "type_mismatch" | "empty" | "quota_exceeded",
    message: string,
  ) {
    super(message);
    this.name = "UploadRejectedError";
  }
}

export class InspectingStream extends Transform {
  private readonly hash = createHash("sha256");
  private held: Buffer[] = [];
  private heldBytes = 0;
  private validated = false;
  size = 0;

  constructor(
    private readonly maxBytes: number,
    /** Throw UploadRejectedError to reject. Called once with up to SNIFF_BYTES bytes. */
    private readonly validateHead: (head: Buffer) => void,
  ) {
    super();
  }

  get sha256(): string {
    return this.hash.copy().digest("hex");
  }

  private release(): Error | null {
    try {
      this.validateHead(Buffer.concat(this.held).subarray(0, SNIFF_BYTES));
    } catch (err) {
      return err as Error;
    }
    this.validated = true;
    for (const c of this.held) this.push(c);
    this.held = [];
    return null;
  }

  override _transform(chunk: Buffer, _enc: BufferEncoding, cb: TransformCallback) {
    this.size += chunk.length;
    if (this.size > this.maxBytes) {
      return cb(new UploadRejectedError("too_large", `The file is larger than ${Math.floor(this.maxBytes / 1024 / 1024)} MB.`));
    }
    this.hash.update(chunk);
    if (this.validated) return cb(null, chunk);
    this.held.push(chunk);
    this.heldBytes += chunk.length;
    if (this.heldBytes >= SNIFF_BYTES) return cb(this.release());
    cb();
  }

  override _flush(cb: TransformCallback) {
    if (this.size === 0) return cb(new UploadRejectedError("empty", "The file is empty."));
    if (!this.validated) return cb(this.release());
    cb();
  }
}
