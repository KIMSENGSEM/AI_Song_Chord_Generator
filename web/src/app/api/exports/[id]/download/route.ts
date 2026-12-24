/**
 * GET /api/exports/:id/download → 302 to a short-lived signed URL for an export the user owns (404 otherwise).
 * ?inline=1 opens it in the browser instead of forcing a download.
 */
import { ApiError, assertId, enforceRateLimit, requireUserId, withApi } from "@/lib/api";
import { exportFileName, getExportForUser } from "@/lib/sheet/repo";
import { getStorage } from "@/lib/storage";

type Ctx = RouteContext<"/api/exports/[id]/download">;

export const GET = withApi(async (req, ctx: Ctx) => {
  const userId = await requireUserId();
  await enforceRateLimit(`exports:download:${userId}`, 120, 60);
  const id = assertId((await ctx.params).id, "Export");
  const file = await getExportForUser(userId, id);
  if (!file) throw new ApiError(404, "not_found", "Export not found.");
  const inline = req.nextUrl.searchParams.get("inline") === "1";
  const url = await getStorage().signedGetUrl(file.storageKey, {
    expiresIn: 300,
    ...(inline ? {} : { downloadName: exportFileName(file.chordSheet.title, file.kind, file.format, file.pageNumber) }),
  });
  return new Response(null, { status: 302, headers: { Location: url, "Cache-Control": "private, no-store" } });
});
