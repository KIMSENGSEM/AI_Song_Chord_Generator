/**
 * POST   /api/favorites { songId } | { chordSheetId }  → 201 (idempotent)
 * DELETE /api/favorites { songId } | { chordSheetId }  → 204
 * The target must belong to the signed-in user (404 otherwise).
 */
import { z } from "zod";
import { ApiError, enforceRateLimit, parseJson, requireUserId, withApi } from "@/lib/api";
import { addFavorite, removeFavorite, type FavoriteTarget } from "@/lib/data/favorites";

const id = z.string().regex(/^[a-z0-9]{20,40}$/i, "Invalid id");
const schema = z.union([z.object({ songId: id }).strict(), z.object({ chordSheetId: id }).strict()]);

export const POST = withApi(async (req) => {
  const userId = await requireUserId();
  await enforceRateLimit(`favorites:${userId}`, 120, 60);
  const target: FavoriteTarget = await parseJson(req, schema);
  if (!(await addFavorite(userId, target))) throw new ApiError(404, "not_found", "Song or chord sheet not found.");
  return Response.json({ favorite: true, ...target }, { status: 201 });
});

export const DELETE = withApi(async (req) => {
  const userId = await requireUserId();
  await enforceRateLimit(`favorites:${userId}`, 120, 60);
  const target: FavoriteTarget = await parseJson(req, schema);
  await removeFavorite(userId, target);
  return new Response(null, { status: 204 });
});
