/**
 * GET  /api/sheets?q=&artist=&from=YYYY-MM-DD&to=YYYY-MM-DD&mode=&favorites=1&page=1&pageSize=20
 *      The signed-in user's chord sheets (most recently edited first).
 * POST /api/sheets { title, artist?, mode? } → 201 { id, version } — a new blank sheet (one empty verse).
 */
import { z } from "zod";
import { enforceRateLimit, parseJson, parseQuery, requireUserId, withApi } from "@/lib/api";
import { createSheet, listSheets } from "@/lib/sheet/repo";

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD");
const MODES = ["CHORD_SHEET", "NOTATION", "IMAGE_IMPORT"] as const;

const listSchema = z.object({
  q: z.string().trim().max(200).optional(),
  artist: z.string().trim().max(200).optional(),
  from: date.optional(),
  to: date.optional(),
  mode: z.enum(MODES).optional(),
  favorites: z.enum(["1", "true"]).optional(),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(50).default(20),
});

export const GET = withApi(async (req) => {
  const userId = await requireUserId();
  await enforceRateLimit(`sheets:read:${userId}`, 240, 60);
  const q = parseQuery(req.nextUrl.searchParams, listSchema);
  const result = await listSheets(userId, {
    q: q.q || undefined,
    artist: q.artist || undefined,
    from: q.from ? new Date(`${q.from}T00:00:00.000Z`) : undefined,
    to: q.to ? new Date(`${q.to}T23:59:59.999Z`) : undefined,
    mode: q.mode,
    favoritesOnly: Boolean(q.favorites),
    page: q.page,
    pageSize: q.pageSize,
  });
  return Response.json(result, { headers: { "Cache-Control": "private, no-store" } });
});

const createSchema = z.object({
  title: z.string().trim().min(1, "Title is required").max(200),
  artist: z.string().trim().max(200).optional(),
  mode: z.enum(["CHORD_SHEET", "NOTATION"]).optional(),
});

export const POST = withApi(async (req) => {
  const userId = await requireUserId();
  await enforceRateLimit(`sheets:write:${userId}`, 60, 60);
  const body = await parseJson(req, createSchema);
  const sheet = await createSheet(userId, body);
  return Response.json(sheet, { status: 201 });
});
