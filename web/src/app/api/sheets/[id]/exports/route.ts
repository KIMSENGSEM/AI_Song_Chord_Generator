/**
 * GET  /api/sheets/:id/exports → { items: ExportItem[] } (newest first)
 * POST /api/sheets/:id/exports { format: "PDF"|"PNG", kind, orientation?, dpi? } → 202 { jobId }
 *      Queues a PDF_GENERATION or PNG_EXPORT job; watch it with useJobStatus / GET /api/jobs/:id.
 */
import { z } from "zod";
import { ApiError, assertId, enforceRateLimit, parseJson, requireUserId, withApi } from "@/lib/api";
import { db } from "@/lib/db";
import { enqueueJob } from "@/lib/queue";
import { listExports } from "@/lib/sheet/repo";

type Ctx = RouteContext<"/api/sheets/[id]/exports">;

async function ownedSheet(userId: string, id: string) {
  const sheet = await db().chordSheet.findFirst({
    where: { id, userId, deletedAt: null },
    select: { id: true, orientation: true, _count: { select: { images: { where: { isOriginal: true } } } } },
  });
  if (!sheet) throw new ApiError(404, "not_found", "Chord sheet not found.");
  return sheet;
}

export const GET = withApi(async (_req, ctx: Ctx) => {
  const userId = await requireUserId();
  await enforceRateLimit(`sheets:read:${userId}`, 240, 60);
  const id = assertId((await ctx.params).id, "Chord sheet");
  await ownedSheet(userId, id);
  return Response.json({ items: await listExports(userId, id) }, { headers: { "Cache-Control": "private, no-store" } });
});

const orientation = z.enum(["PORTRAIT", "LANDSCAPE"]).optional();
const schema = z.discriminatedUnion("format", [
  z.object({ format: z.literal("PDF"), kind: z.enum(["CHORD_ONLY", "NOTATION", "ORIGINAL_IMAGE"]), orientation }),
  z.object({
    format: z.literal("PNG"),
    kind: z.enum(["CHORD_ONLY", "NOTATION"]),
    orientation,
    dpi: z.number().int().min(72).max(600).default(300),
  }),
]);

export const POST = withApi(async (req, ctx: Ctx) => {
  const userId = await requireUserId();
  await enforceRateLimit(`sheets:export:${userId}`, 20, 60);
  const id = assertId((await ctx.params).id, "Chord sheet");
  const body = await parseJson(req, schema);
  const sheet = await ownedSheet(userId, id);
  const o = body.orientation ?? sheet.orientation;
  if (body.format === "PDF") {
    if (body.kind === "ORIGINAL_IMAGE" && sheet._count.images === 0) {
      throw new ApiError(422, "no_images", "This sheet has no original images to export.");
    }
    const { jobId } = await enqueueJob(userId, "PDF_GENERATION", { chordSheetId: id, kind: body.kind, orientation: o }, { chordSheetId: id });
    return Response.json({ jobId }, { status: 202 });
  }
  const { jobId } = await enqueueJob(
    userId,
    "PNG_EXPORT",
    { chordSheetId: id, kind: body.kind, orientation: o, dpi: body.dpi },
    { chordSheetId: id },
  );
  return Response.json({ jobId }, { status: 202 });
});
