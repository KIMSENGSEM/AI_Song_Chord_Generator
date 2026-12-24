import { createHash, randomUUID } from "node:crypto";
import type { JobPayloads, EnqueueOptions } from "@/lib/queue/types";
import type { ObjectStorage } from "@/lib/storage/types";
import { storageKeys } from "@/lib/storage/types";
import type { TelegramRepo } from "./types";

export type EnqueueAudioAnalysis = (
  userId: string,
  type: "AUDIO_ANALYSIS",
  payload: JobPayloads["AUDIO_ANALYSIS"],
  opts?: EnqueueOptions,
) => Promise<{ jobId: string }>;

export interface IngestDeps {
  repo: Pick<TelegramRepo, "createSongWithUpload" | "deleteSong">;
  storage: Pick<ObjectStorage, "put" | "delete">;
  enqueue: EnqueueAudioAnalysis;
  newId?: () => string;
}

export interface IngestInput {
  userId: string;
  data: Buffer;
  originalFilename: string;
  mimeType: string;
  ext: string;
  title: string;
  artist?: string;
}

const defaultId = () => randomUUID().replace(/-/g, "");

/**
 * Store an audio file privately, create its song + upload rows, and queue the analysis.
 * All-or-nothing: if a later step fails, earlier steps are undone so no orphan files or songs remain.
 */
export async function ingestAudio(deps: IngestDeps, input: IngestInput): Promise<{ songId: string; uploadId: string; jobId: string }> {
  const newId = deps.newId ?? defaultId;
  const songId = newId();
  const uploadId = newId();
  const key = storageKeys.audio(input.userId, songId, uploadId, input.ext);
  const checksum = createHash("sha256").update(input.data).digest("hex");

  await deps.storage.put(key, input.data, { contentType: input.mimeType, downloadName: input.originalFilename });
  try {
    await deps.repo.createSongWithUpload({
      userId: input.userId,
      songId,
      title: input.title,
      artist: input.artist,
      upload: {
        id: uploadId,
        storageKey: key,
        originalFilename: input.originalFilename.slice(0, 255),
        mimeType: input.mimeType,
        sizeBytes: input.data.length,
        checksumSha256: checksum,
      },
    });
  } catch (err) {
    await deps.storage.delete(key).catch(() => undefined);
    throw err;
  }
  try {
    const { jobId } = await deps.enqueue(input.userId, "AUDIO_ANALYSIS", { songId, uploadId }, { songId });
    return { songId, uploadId, jobId };
  } catch (err) {
    await deps.repo.deleteSong(input.userId, songId).catch(() => undefined);
    await deps.storage.delete(key).catch(() => undefined);
    throw err;
  }
}
