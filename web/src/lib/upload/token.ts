/** Signed, expiring token tying a presigned upload to its user, song, job and object key. Pure. */
import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";

const tokenSchema = z.object({
  uid: z.string(),
  songId: z.string(),
  uploadId: z.string(),
  jobId: z.string(),
  key: z.string(),
  filename: z.string(),
  mimeType: z.string(),
  size: z.number().int().nonnegative(),
  exp: z.number().int(),
});
export type UploadTokenData = z.infer<typeof tokenSchema>;

export function uploadTokenKey(secret: string): Buffer {
  return createHmac("sha256", secret).update("chordgen/upload-token/v1").digest();
}

export function signUploadToken(key: Buffer, data: UploadTokenData): string {
  const body = Buffer.from(JSON.stringify(data)).toString("base64url");
  const sig = createHmac("sha256", key).update(body).digest("base64url");
  return `${body}.${sig}`;
}

export function verifyUploadToken(key: Buffer, token: string, nowSec = Math.floor(Date.now() / 1000)): UploadTokenData | null {
  const [body, sig, extra] = token.split(".");
  if (!body || !sig || extra !== undefined) return null;
  const expected = createHmac("sha256", key).update(body).digest();
  const got = Buffer.from(sig, "base64url");
  if (got.length !== expected.length || !timingSafeEqual(got, expected)) return null;
  try {
    const data = tokenSchema.parse(JSON.parse(Buffer.from(body, "base64url").toString("utf8")));
    return data.exp >= nowSec ? data : null;
  } catch {
    return null;
  }
}
