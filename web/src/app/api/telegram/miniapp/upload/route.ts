import { NextResponse } from "next/server";
import { auth } from "@/auth";
import { env } from "@/lib/env";
import { logger } from "@/lib/logger";
import { enqueueJob } from "@/lib/queue";
import { rateLimit } from "@/lib/rate-limit";
import { getStorage } from "@/lib/storage";
import { SUPPORTED_FORMATS_LABEL, checkAudio, formatMb, titleFromFile } from "@/lib/telegram/audio";
import { UPLOAD_RATE_LIMIT } from "@/lib/telegram/bot";
import { ingestAudio } from "@/lib/telegram/ingest";
import { prismaTelegramRepo } from "@/lib/telegram/repo";

/**
 * POST /api/telegram/miniapp/upload  multipart/form-data: file, title?
 * Mini App song upload: store privately, create song + upload rows, queue AUDIO_ANALYSIS.
 * Same validation as the bot, but the limit is MAX_AUDIO_UPLOAD_MB (no Bot API 20 MB cap here).
 */
function error(status: number, code: string, message: string) {
  return NextResponse.json({ error: { code, message } }, { status });
}

export async function POST(request: Request) {
  const session = await auth();
  const userId = session?.user?.id;
  if (!userId) return error(401, "unauthorized", "Sign in first");

  const maxBytes = env().MAX_AUDIO_UPLOAD_MB * 1024 * 1024;
  const declared = Number(request.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > maxBytes + 64 * 1024) {
    return error(413, "too_large", `Files up to ${formatMb(maxBytes)} are accepted`);
  }

  const rl = await rateLimit(`tg:upload:${userId}`, UPLOAD_RATE_LIMIT.limit, UPLOAD_RATE_LIMIT.windowSec);
  if (!rl.ok) return error(429, "rate_limited", `Too many uploads. Try again in ${Math.ceil(rl.retryAfterSec / 60)} min.`);

  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return error(400, "bad_request", "Expected multipart/form-data");
  }
  const file = form.get("file");
  if (!(file instanceof File)) return error(400, "bad_request", "Missing file");

  const check = checkAudio({ mimeType: file.type, fileName: file.name, sizeBytes: file.size }, maxBytes);
  if (!check.ok) {
    if (check.reason === "too_large") return error(413, "too_large", `Files up to ${formatMb(maxBytes)} are accepted`);
    if (check.reason === "empty") return error(400, "empty_file", "The file is empty");
    return error(415, "unsupported_type", `Unsupported file type. Use ${SUPPORTED_FORMATS_LABEL}.`);
  }

  const quota = await prismaTelegramRepo.quotaRemaining(userId);
  if (quota !== null && quota <= 0) return error(402, "quota_exceeded", "You've used all your analyses for this month");

  const rawTitle = form.get("title");
  const meta = titleFromFile({ title: typeof rawTitle === "string" ? rawTitle : null, fileName: file.name });

  try {
    const data = Buffer.from(await file.arrayBuffer());
    const result = await ingestAudio(
      { repo: prismaTelegramRepo, storage: getStorage(), enqueue: enqueueJob },
      { userId, data, originalFilename: file.name || `upload.${check.ext}`, mimeType: check.mimeType, ext: check.ext, title: meta.title },
    );
    logger.info("telegram.miniapp.upload", { songId: result.songId, jobId: result.jobId, bytes: data.length });
    return NextResponse.json(result, { status: 201 });
  } catch (err) {
    logger.error("telegram.miniapp.upload_failed", { error: err instanceof Error ? err.message : String(err) });
    return error(500, "upload_failed", "Upload failed. Please try again.");
  }
}
