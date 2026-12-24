/**
 * Audio upload flows (Platform team).
 *
 * 1. Through the app (`POST /api/uploads`): the body is streamed to storage while the size limit,
 *    magic bytes and SHA-256 are checked on the fly. Works with both storage drivers.
 * 2. Direct to S3 (`POST /api/uploads/presign` → browser PUT → `POST /api/uploads/complete`): used
 *    when S3 is configured, so large files never pass through a serverless function body limit.
 *    The job sits in UPLOADING until `complete` verifies the object and moves it to PENDING.
 */
import "server-only";
import { createHash } from "node:crypto";
import { Readable } from "node:stream";
import { db } from "@/lib/db";
import { env } from "@/lib/env";
import { logger } from "@/lib/logger";
import { createJobRow, dispatchJob, markUploaded } from "@/lib/queue";
import { getPresignStorage, getStorage, storageKeys } from "@/lib/storage";
import { newId } from "@/lib/ids";
import { AUDIO_MIME, SNIFF_BYTES, checkAudioFile, detectAudioFormat, extensionOf, formatMatchesExtension } from "./audio-format";
import { InspectingStream, UploadRejectedError } from "./inspect-stream";
import { signUploadToken, uploadTokenKey, verifyUploadToken } from "./token";
import { assertAnalysisQuota, QuotaExceededError } from "@/lib/quota";

export { UploadRejectedError } from "./inspect-stream";

export const maxUploadBytes = () => env().MAX_AUDIO_UPLOAD_MB * 1024 * 1024;

export interface SongMeta {
  filename: string;
  title?: string;
  artist?: string;
}

function cleanFilename(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? "audio";
  return base.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 255) || "audio";
}

function defaultTitle(filename: string): string {
  return filename.replace(/\.[^.]+$/, "").replace(/[_]+/g, " ").trim().slice(0, 200) || "Untitled";
}

/** Reject before storing anything when the user has no analyses left this period. */
async function requireQuota(userId: string) {
  try {
    await assertAnalysisQuota(userId);
  } catch (err) {
    if (err instanceof QuotaExceededError) throw new UploadRejectedError("quota_exceeded", err.message);
    throw err;
  }
}

function requireExtension(filename: string) {
  const ext = extensionOf(filename);
  if (!ext) throw new UploadRejectedError("unsupported_type", "Only MP3, WAV, M4A, FLAC and AAC files are supported.");
  return ext;
}

/** Create song + upload + AUDIO_ANALYSIS job atomically, then dispatch the job. */
async function createSongRecords(
  userId: string,
  ids: { songId: string; uploadId: string },
  meta: { title: string; artist: string | null; filename: string; mimeType: string; key: string; size: number; sha256: string | null },
) {
  const { jobId } = await db().$transaction(async (tx) => {
    await tx.song.create({ data: { id: ids.songId, userId, title: meta.title, artist: meta.artist } });
    await tx.songUpload.create({
      data: {
        id: ids.uploadId,
        songId: ids.songId,
        storageKey: meta.key,
        originalFilename: meta.filename,
        mimeType: meta.mimeType,
        sizeBytes: BigInt(meta.size),
        checksumSha256: meta.sha256,
      },
    });
    return createJobRow(tx, userId, "AUDIO_ANALYSIS", { songId: ids.songId, uploadId: ids.uploadId }, { songId: ids.songId });
  });
  await dispatchJob(jobId);
  return jobId;
}

/** Stream an upload body to storage with validation, then create the song and enqueue analysis. */
export async function uploadAudioStream(
  userId: string,
  body: ReadableStream<Uint8Array> | Readable,
  meta: SongMeta,
): Promise<{ songId: string; uploadId: string; jobId: string }> {
  const filename = cleanFilename(meta.filename);
  const ext = requireExtension(filename);
  await requireQuota(userId);
  const songId = newId();
  const uploadId = newId();
  const key = storageKeys.audio(userId, songId, uploadId, ext);
  const storage = getStorage();

  const inspector = new InspectingStream(maxUploadBytes(), (head) => {
    if (!formatMatchesExtension(detectAudioFormat(head), ext)) {
      throw new UploadRejectedError("type_mismatch", `The file content is not a valid ${ext.toUpperCase()} file.`);
    }
  });
  const source = body instanceof Readable ? body : Readable.fromWeb(body as import("node:stream/web").ReadableStream<Uint8Array>);
  source.on("error", (err) => inspector.destroy(err));
  let stored: { size: number };
  try {
    stored = await storage.put(key, source.pipe(inspector), { contentType: AUDIO_MIME[ext] });
  } catch (err) {
    await storage.delete(key).catch(() => undefined);
    throw err;
  }

  try {
    const jobId = await createSongRecords(userId, { songId, uploadId }, {
      title: meta.title?.trim() || defaultTitle(filename),
      artist: meta.artist?.trim() || null,
      filename,
      mimeType: AUDIO_MIME[ext],
      key,
      size: stored.size,
      sha256: inspector.sha256,
    });
    logger.info("upload.stored", { userId, songId, uploadId, jobId, size: stored.size, driver: storage.driver });
    return { songId, uploadId, jobId };
  } catch (err) {
    await storage.delete(key).catch(() => undefined);
    throw err;
  }
}

/** S3 or Blob: create the song + UPLOADING job and return a presigned PUT URL plus a completion token. */
export async function presignAudioUpload(userId: string, input: SongMeta & { size: number }) {
  const s3 = getPresignStorage();
  if (!s3) return null;
  const filename = cleanFilename(input.filename);
  const ext = requireExtension(filename);
  await requireQuota(userId);
  if (input.size <= 0) throw new UploadRejectedError("empty", "The file is empty.");
  if (input.size > maxUploadBytes()) throw new UploadRejectedError("too_large", `The file is larger than ${env().MAX_AUDIO_UPLOAD_MB} MB.`);

  const songId = newId();
  const uploadId = newId();
  const key = storageKeys.audio(userId, songId, uploadId, ext);
  const mimeType = AUDIO_MIME[ext];
  const { jobId } = await db().$transaction(async (tx) => {
    await tx.song.create({
      data: { id: songId, userId, title: input.title?.trim() || defaultTitle(filename), artist: input.artist?.trim() || null },
    });
    return createJobRow(tx, userId, "AUDIO_ANALYSIS", { songId, uploadId }, { songId, status: "UPLOADING" });
  });
  const expiresIn = 15 * 60;
  const uploadUrl = await s3.presignPut(key, { contentType: mimeType, expiresIn, maxBytes: maxUploadBytes() });
  const uploadToken = signUploadToken(uploadTokenKey(env().AUTH_SECRET), {
    uid: userId, songId, uploadId, jobId, key, filename, mimeType, size: input.size,
    exp: Math.floor(Date.now() / 1000) + expiresIn + 300,
  });
  return { songId, jobId, uploadUrl, uploadToken, headers: { "Content-Type": mimeType }, expiresIn };
}

/** Verify the object the browser PUT to S3, record it and queue the analysis. */
export async function completeAudioUpload(userId: string, token: string) {
  const data = verifyUploadToken(uploadTokenKey(env().AUTH_SECRET), token);
  if (!data || data.uid !== userId) return { ok: false as const, status: 400, code: "invalid_token", message: "The upload token is invalid or expired." };
  const storage = getStorage();
  const fail = async (status: number, code: string, message: string) => {
    await storage.delete(data.key).catch(() => undefined);
    await db().processingJob.updateMany({
      where: { id: data.jobId, userId, status: "UPLOADING" },
      data: { status: "FAILED", errorMessage: message, finishedAt: new Date() },
    });
    return { ok: false as const, status, code, message };
  };

  const head = await storage.head(data.key);
  if (!head) return { ok: false as const, status: 409, code: "not_uploaded", message: "The file has not been uploaded yet." };
  const sniff = await storage.getRange(data.key, 0, Math.min(SNIFF_BYTES, head.size) - 1);
  const check = checkAudioFile({ filename: data.filename, size: head.size, head: sniff, maxBytes: maxUploadBytes() });
  if (!check.ok) return fail(check.code === "too_large" ? 413 : 415, check.code, check.message);

  const sha256 = createHash("sha256").update(await storage.getBuffer(data.key)).digest("hex");
  const created = await db().$transaction(async (tx) => {
    const job = await tx.processingJob.findFirst({ where: { id: data.jobId, userId, status: "UPLOADING" }, select: { id: true } });
    if (!job) return false;
    await tx.songUpload.create({
      data: {
        id: data.uploadId, songId: data.songId, storageKey: data.key, originalFilename: data.filename,
        mimeType: data.mimeType, sizeBytes: BigInt(head.size), checksumSha256: sha256,
      },
    });
    return true;
  });
  if (!created) return { ok: false as const, status: 409, code: "already_completed", message: "This upload was already completed or cancelled." };
  await markUploaded(userId, data.jobId);
  logger.info("upload.completed_direct", { userId, songId: data.songId, jobId: data.jobId, size: head.size });
  return { ok: true as const, songId: data.songId, jobId: data.jobId };
}
