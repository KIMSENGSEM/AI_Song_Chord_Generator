import { NextResponse } from "next/server";
import { auth } from "@/auth";
import { getMiniAppJob } from "@/lib/telegram/miniapp-data";

/** GET /api/telegram/miniapp/jobs/:id — status of one of the signed-in user's jobs (Mini App polling). */
export async function GET(_request: Request, { params }: RouteContext<"/api/telegram/miniapp/jobs/[id]">) {
  const session = await auth();
  const userId = session?.user?.id;
  if (!userId) return NextResponse.json({ error: { code: "unauthorized", message: "Sign in first" } }, { status: 401 });
  const { id } = await params;
  const job = await getMiniAppJob(userId, id);
  if (!job) return NextResponse.json({ error: { code: "not_found", message: "Job not found" } }, { status: 404 });
  return NextResponse.json(job, { headers: { "Cache-Control": "no-store" } });
}
