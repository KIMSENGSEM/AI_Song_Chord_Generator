/**
 * GET /api/songs?q=&artist=&from=YYYY-MM-DD&to=YYYY-MM-DD&favorites=1&page=1&pageSize=20
 * The signed-in user's songs (newest first) with favorite flag, latest analysis job and key/BPM.
 */
import { z } from "zod";
import { enforceRateLimit, parseQuery, requireUserId, withApi } from "@/lib/api";
import { listSongs } from "@/lib/data/songs";

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD");
const schema = z.object({
  q: z.string().trim().max(200).optional(),
  artist: z.string().trim().max(200).optional(),
  from: date.optional(),
  to: date.optional(),
  favorites: z.enum(["1", "true"]).optional(),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(50).default(20),
});

export const GET = withApi(async (req) => {
  const userId = await requireUserId();
  await enforceRateLimit(`songs:read:${userId}`, 240, 60);
  const q = parseQuery(req.nextUrl.searchParams, schema);
  const result = await listSongs(userId, {
    q: q.q || undefined,
    artist: q.artist || undefined,
    from: q.from ? new Date(`${q.from}T00:00:00.000Z`) : undefined,
    to: q.to ? new Date(`${q.to}T23:59:59.999Z`) : undefined,
    favoritesOnly: Boolean(q.favorites),
    page: q.page,
    pageSize: q.pageSize,
  });
  return Response.json(result, { headers: { "Cache-Control": "private, no-store" } });
});
