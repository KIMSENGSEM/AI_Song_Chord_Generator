/** GET / PATCH { title?, artist? } / DELETE (soft) a song owned by the signed-in user. Others get 404. */
import { z } from "zod";
import { ApiError, assertId, enforceRateLimit, parseJson, requireUserId, withApi } from "@/lib/api";
import { getSongDetail, softDeleteSong, updateSong } from "@/lib/data/songs";

type Ctx = RouteContext<"/api/songs/[id]">;

export const GET = withApi(async (_req, ctx: Ctx) => {
  const userId = await requireUserId();
  await enforceRateLimit(`songs:read:${userId}`, 240, 60);
  const id = assertId((await ctx.params).id, "Song");
  const song = await getSongDetail(userId, id);
  if (!song) throw new ApiError(404, "not_found", "Song not found.");
  return Response.json(song, { headers: { "Cache-Control": "private, no-store" } });
});

const patchSchema = z
  .object({
    title: z.string().trim().min(1, "Title is required").max(200).optional(),
    artist: z.string().trim().max(200).nullable().optional(),
  })
  .refine((v) => v.title !== undefined || v.artist !== undefined, "Nothing to update");

export const PATCH = withApi(async (req, ctx: Ctx) => {
  const userId = await requireUserId();
  await enforceRateLimit(`songs:write:${userId}`, 60, 60);
  const id = assertId((await ctx.params).id, "Song");
  const body = await parseJson(req, patchSchema);
  const ok = await updateSong(userId, id, {
    ...(body.title !== undefined ? { title: body.title } : {}),
    ...(body.artist !== undefined ? { artist: body.artist ? body.artist : null } : {}),
  });
  if (!ok) throw new ApiError(404, "not_found", "Song not found.");
  return Response.json(await getSongDetail(userId, id));
});

export const DELETE = withApi(async (_req, ctx: Ctx) => {
  const userId = await requireUserId();
  await enforceRateLimit(`songs:write:${userId}`, 60, 60);
  const id = assertId((await ctx.params).id, "Song");
  if (!(await softDeleteSong(userId, id))) throw new ApiError(404, "not_found", "Song not found.");
  return new Response(null, { status: 204 });
});
