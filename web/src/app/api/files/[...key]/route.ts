/**
 * GET|HEAD /api/files/<key>?exp=…&sig=…[&dn=…] — serves local-driver files.
 * No session needed: the HMAC signature (derived from AUTH_SECRET) and expiry are the authorization,
 * so the analysis engine and Telegram can fetch too. Supports single byte ranges (audio seeking).
 * 404 when S3 storage is active.
 */
import { Readable } from "node:stream";
import type { NextRequest } from "next/server";
import { apiError, withApi } from "@/lib/api";
import { getLocalStorage, localSigningKey } from "@/lib/storage";
import { parseRange } from "@/lib/storage/range";
import { contentDisposition, verifyFileUrlParams } from "@/lib/storage/signing";

type Ctx = RouteContext<"/api/files/[...key]">;

async function serve(req: NextRequest, ctx: Ctx, headOnly: boolean): Promise<Response> {
  const storage = getLocalStorage();
  const notFound = () => apiError(404, "not_found", "File not found.");
  if (!storage) return notFound();

  const key = (await ctx.params).key.join("/");
  const sp = req.nextUrl.searchParams;
  const downloadName = sp.get("dn");
  const verdict = verifyFileUrlParams(localSigningKey(), { key, exp: sp.get("exp"), sig: sp.get("sig"), downloadName });
  if (!verdict.ok) {
    if (verdict.reason === "expired") return apiError(403, "expired", "This link has expired.");
    if (verdict.reason === "bad_key") return notFound();
    return apiError(403, "forbidden", "Invalid file link.");
  }

  const info = await storage.head(key);
  if (!info) return notFound();

  const exp = Number(sp.get("exp"));
  const headers = new Headers({
    "Content-Type": info.contentType,
    "Accept-Ranges": "bytes",
    "Content-Disposition": contentDisposition(downloadName ? "attachment" : "inline", downloadName ?? undefined),
    "Cache-Control": `private, max-age=${Math.max(0, Math.min(3600, exp - Math.floor(Date.now() / 1000)))}`,
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'none'; sandbox",
  });

  const range = parseRange(req.headers.get("range"), info.size);
  if (range === "invalid") {
    headers.set("Content-Range", `bytes */${info.size}`);
    return new Response(null, { status: 416, headers });
  }
  const start = range?.start ?? 0;
  const end = range?.end ?? info.size - 1;
  headers.set("Content-Length", String(info.size === 0 ? 0 : end - start + 1));
  if (range) headers.set("Content-Range", `bytes ${start}-${end}/${info.size}`);
  const status = range ? 206 : 200;
  if (headOnly || info.size === 0) return new Response(null, { status, headers });

  const nodeStream = storage.createReadStream(key, { start, end });
  req.signal.addEventListener("abort", () => nodeStream.destroy(), { once: true });
  return new Response(Readable.toWeb(nodeStream) as ReadableStream<Uint8Array>, { status, headers });
}

export const GET = withApi((req, ctx: Ctx) => serve(req, ctx, false));
export const HEAD = withApi((req, ctx: Ctx) => serve(req, ctx, true));
