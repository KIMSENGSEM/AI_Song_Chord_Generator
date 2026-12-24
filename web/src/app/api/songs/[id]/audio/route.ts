/**
 * GET /api/songs/:id/audio[?download=1] — 302 to a short-lived signed URL for the song's audio after
 * the ownership check. Use it directly as an <audio src>.
 */
import { ApiError, assertId, enforceRateLimit, requireUserId, withApi } from "@/lib/api";
import { getSongAudio } from "@/lib/data/songs";
import { getStorage } from "@/lib/storage";

export const GET = withApi(async (req, ctx: RouteContext<"/api/songs/[id]/audio">) => {
  const userId = await requireUserId();
  await enforceRateLimit(`songs:audio:${userId}`, 240, 60);
  const id = assertId((await ctx.params).id, "Song");
  const audio = await getSongAudio(userId, id);
  if (!audio) throw new ApiError(404, "not_found", "Song not found.");
  const storage = getStorage();
  const download = req.nextUrl.searchParams.get("download") === "1";
  // One hour, so seeking keeps working during a long listening session.
  const url = await storage.signedGetUrl(audio.storageKey, {
    expiresIn: 3600,
    downloadName: download ? audio.originalFilename : undefined,
  });
  // Local driver URLs point at this app: redirect relatively so the current origin/port is kept.
  const location = storage.driver === "local" ? new URL(url).pathname + new URL(url).search : url;
  return new Response(null, { status: 302, headers: { Location: location, "Cache-Control": "private, no-store" } });
});
