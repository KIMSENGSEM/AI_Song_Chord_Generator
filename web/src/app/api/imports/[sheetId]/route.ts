/**
 * GET /api/imports/:sheetId — review data: OCR job state, original files and working page images
 *   (signed URLs, 15 min) with each page's recognition result.
 * PUT /api/imports/:sheetId — save corrections { title, artist?, version?, pages: [{ pageNumber,
 *   chords: [{ id, symbol, bbox, confidence?, edited? }] }] }; rebuilds chord_sheets.content.
 *   422 `invalid_chords` (details list the bad symbols), 409 on a version conflict or before OCR ends.
 */
import { ApiError, assertId, enforceRateLimit, parseJson, requireUserId, withApi } from "@/lib/api";
import { applyCorrections, correctionSchema, getImportView, ImportRejectedError } from "@/lib/ocr/import-data";

export const GET = withApi(async (_req, ctx: RouteContext<"/api/imports/[sheetId]">) => {
  const userId = await requireUserId();
  await enforceRateLimit(`imports:read:${userId}`, 240, 60);
  const id = assertId((await ctx.params).sheetId, "Import");
  const view = await getImportView(userId, id);
  if (!view) throw new ApiError(404, "not_found", "Import not found.");
  return Response.json(view, { headers: { "Cache-Control": "private, no-store" } });
});

export const PUT = withApi(async (req, ctx: RouteContext<"/api/imports/[sheetId]">) => {
  const userId = await requireUserId();
  await enforceRateLimit(`imports:write:${userId}`, 60, 60);
  const id = assertId((await ctx.params).sheetId, "Import");
  const body = await parseJson(req, correctionSchema, 1024 * 1024);
  try {
    const res = await applyCorrections(userId, id, body);
    return Response.json({ chordSheetId: id, version: res.version, chords: res.chords, href: `/sheets/${id}` });
  } catch (err) {
    if (err instanceof ImportRejectedError) throw new ApiError(err.status, err.code, err.message, undefined, err.details);
    throw err;
  }
});
