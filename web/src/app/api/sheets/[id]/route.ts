/**
 * GET    /api/sheets/:id            → sheet detail with parsed `content` (SheetDocument)
 * PUT    /api/sheets/:id { version, content, mode? }
 *        Optimistic concurrency: 409 { error: { code: "version_conflict", details: { currentVersion } } }
 *        when someone else saved first. Content is validated with parseSheetDocument (400 on invalid).
 * DELETE /api/sheets/:id            → 204 (soft delete)
 * Sheets of other users are 404.
 */
import { z } from "zod";
import { ApiError, assertId, enforceRateLimit, parseJson, requireUserId, withApi } from "@/lib/api";
import { sheetDocumentSchema } from "@/lib/sheet/model";
import { getSheet, softDeleteSheet, updateSheet } from "@/lib/sheet/repo";

type Ctx = RouteContext<"/api/sheets/[id]">;

export const GET = withApi(async (_req, ctx: Ctx) => {
  const userId = await requireUserId();
  await enforceRateLimit(`sheets:read:${userId}`, 240, 60);
  const id = assertId((await ctx.params).id, "Chord sheet");
  const sheet = await getSheet(userId, id);
  if (!sheet) throw new ApiError(404, "not_found", "Chord sheet not found.");
  return Response.json(sheet, { headers: { "Cache-Control": "private, no-store" } });
});

const putSchema = z.object({
  version: z.number().int().min(1),
  content: sheetDocumentSchema,
  mode: z.enum(["CHORD_SHEET", "NOTATION"]).optional(),
});

export const PUT = withApi(async (req, ctx: Ctx) => {
  const userId = await requireUserId();
  // Autosave writes often; keep the limit generous but bounded.
  await enforceRateLimit(`sheets:save:${userId}`, 120, 60);
  const id = assertId((await ctx.params).id, "Chord sheet");
  const body = await parseJson(req, putSchema, 1024 * 1024);
  const res = await updateSheet(userId, id, body.version, { content: body.content, mode: body.mode });
  if (!res.ok && res.reason === "not_found") throw new ApiError(404, "not_found", "Chord sheet not found.");
  if (!res.ok) {
    throw new ApiError(409, "version_conflict", "This sheet was changed somewhere else. Reload it to see the latest version.", undefined, {
      currentVersion: res.currentVersion,
    });
  }
  return Response.json({ id, version: res.version, updatedAt: res.updatedAt });
});

export const DELETE = withApi(async (_req, ctx: Ctx) => {
  const userId = await requireUserId();
  await enforceRateLimit(`sheets:write:${userId}`, 60, 60);
  const id = assertId((await ctx.params).id, "Chord sheet");
  if (!(await softDeleteSheet(userId, id))) throw new ApiError(404, "not_found", "Chord sheet not found.");
  return new Response(null, { status: 204 });
});
