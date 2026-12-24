/**
 * Route-handler helpers (Platform team).
 *
 *   export const GET = withApi(async (req, ctx: RouteContext<"/api/songs/[id]">) => {
 *     const userId = await requireUserId();
 *     await enforceRateLimit(`songs:read:${userId}`, 120, 60);
 *     const body = await parseJson(req, schema);          // 400 on invalid JSON / schema
 *     if (!song) throw apiError(404, "not_found", "Song not found");   // throw or return, both work
 *     return Response.json(song);
 *   });
 *
 * Errors are always `{ "error": { "code", "message" } }`. Unexpected errors are logged and returned as
 * a generic 500 — stack traces and internal messages never reach the client.
 */
import "server-only";
import { randomUUID } from "node:crypto";
import { unstable_rethrow } from "next/navigation";
import type { NextRequest } from "next/server";
import { z, type ZodType } from "zod";
import { auth } from "@/auth";
import { logger } from "@/lib/logger";
import { rateLimit } from "@/lib/rate-limit";

export interface ApiErrorBody {
  error: { code: string; message: string; details?: unknown };
}

/** Throwable error carrying an HTTP status; withApi turns it into a JSON response. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly headers?: Record<string, string>,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

/** JSON error response. `return apiError(…)` or `throw apiError(…)` inside withApi. */
export function apiError(
  status: number,
  code: string,
  message: string,
  init?: { headers?: Record<string, string>; details?: unknown },
): Response {
  const body: ApiErrorBody = { error: { code, message, ...(init?.details !== undefined ? { details: init.details } : {}) } };
  return Response.json(body, { status, headers: { "Cache-Control": "no-store", ...init?.headers } });
}

function toResponse(err: ApiError): Response {
  return apiError(err.status, err.code, err.message, { headers: err.headers, details: err.details });
}

function zodDetails(err: z.ZodError) {
  return err.issues.slice(0, 20).map((i) => ({ path: i.path.join("."), message: i.message }));
}

type Handler<C> = (req: NextRequest, ctx: C) => Promise<Response> | Response;

/** Wrap a route handler: maps ApiError / thrown Response / ZodError to JSON errors, hides everything else. */
export function withApi<C = unknown>(handler: Handler<C>): (req: NextRequest, ctx: C) => Promise<Response> {
  return async (req, ctx) => {
    try {
      return await handler(req, ctx);
    } catch (err) {
      unstable_rethrow(err); // let Next handle redirect()/notFound()/prerender bail-outs
      if (err instanceof Response) return err;
      if (err instanceof ApiError) return toResponse(err);
      if (err instanceof z.ZodError) {
        return apiError(400, "invalid_request", "The request is invalid.", { details: zodDetails(err) });
      }
      const requestId = randomUUID();
      logger.error("api.unhandled_error", {
        requestId,
        method: req.method,
        path: req.nextUrl?.pathname,
        error: err instanceof Error ? err.message : String(err),
        stack: process.env.NODE_ENV !== "production" && err instanceof Error ? err.stack : undefined,
      });
      return apiError(500, "internal_error", `Something went wrong. Reference: ${requestId}`);
    }
  };
}

/** The signed-in user's id, or throws 401. */
export async function requireUserId(): Promise<string> {
  const session = await auth();
  const id = session?.user?.id;
  if (!id) throw new ApiError(401, "unauthorized", "Sign in to continue.");
  return id;
}

/** Throws 429 with Retry-After when the limit is exceeded. */
export async function enforceRateLimit(key: string, limit: number, windowSec: number): Promise<void> {
  const r = await rateLimit(key, limit, windowSec);
  if (!r.ok) {
    throw new ApiError(429, "rate_limited", `Too many requests. Try again in ${r.retryAfterSec} s.`, {
      "Retry-After": String(r.retryAfterSec),
    });
  }
}

/** Parse and validate a JSON body (max `maxBytes`, default 64 KB). Throws 400/413/415. */
export async function parseJson<T>(req: Request, schema: ZodType<T>, maxBytes = 64 * 1024): Promise<T> {
  const type = req.headers.get("content-type") ?? "";
  if (!type.toLowerCase().startsWith("application/json")) {
    throw new ApiError(415, "unsupported_media_type", "Send the request body as application/json.");
  }
  const len = Number(req.headers.get("content-length") ?? "0");
  if (len > maxBytes) throw new ApiError(413, "payload_too_large", "The request body is too large.");
  const text = await req.text();
  if (text.length > maxBytes) throw new ApiError(413, "payload_too_large", "The request body is too large.");
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new ApiError(400, "invalid_json", "The request body is not valid JSON.");
  }
  const parsed = schema.safeParse(data);
  if (!parsed.success) throw new ApiError(400, "invalid_request", "The request is invalid.", undefined, zodDetails(parsed.error));
  return parsed.data;
}

/** Validate URL search params (first value per key). Throws 400. */
export function parseQuery<T>(params: URLSearchParams, schema: ZodType<T>): T {
  const obj: Record<string, string> = {};
  for (const [k, v] of params) if (!(k in obj)) obj[k] = v;
  const parsed = schema.safeParse(obj);
  if (!parsed.success) throw new ApiError(400, "invalid_request", "The query is invalid.", undefined, zodDetails(parsed.error));
  return parsed.data;
}

/** Common id param check (cuid-like); returns 404 for anything else so ids are not probed. */
export function assertId(id: string, what = "Resource"): string {
  if (!/^[a-z0-9]{20,40}$/i.test(id)) throw new ApiError(404, "not_found", `${what} not found.`);
  return id;
}
