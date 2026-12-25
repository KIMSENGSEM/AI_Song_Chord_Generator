import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { Suspense } from "react";
import { getSession } from "@/auth";
import { getSheet } from "@/lib/sheet/repo";
import { PrintView } from "./print-view";

export const metadata: Metadata = { title: "Print chord sheet", robots: { index: false } };

/** Print-optimized page (no app shell): every A4 page of the sheet, then the browser print dialog. */
export default function Page({ params, searchParams }: PageProps<"/sheets/[id]/print">) {
  return (
    <Suspense fallback={<p className="p-8 text-sm text-neutral-500">Preparing pages…</p>}>
      <Print params={params} searchParams={searchParams} />
    </Suspense>
  );
}

async function Print({ params, searchParams }: Pick<PageProps<"/sheets/[id]/print">, "params" | "searchParams">) {
  const [{ id }, sp] = await Promise.all([params, searchParams]);
  const session = await getSession();
  if (!session?.user?.id) redirect(`/login?callbackUrl=${encodeURIComponent(`/sheets/${id}/print`)}`);
  if (!/^[a-z0-9]{20,40}$/i.test(id)) notFound();
  const sheet = await getSheet(session.user.id, id);
  if (!sheet) notFound();
  const kind = sp.kind === "NOTATION" ? "NOTATION" : sp.kind === "CHORD_ONLY" ? "CHORD_ONLY" : sheet.mode === "NOTATION" ? "NOTATION" : "CHORD_ONLY";
  return <PrintView doc={sheet.content} kind={kind} sheetId={sheet.id} symbolGuide={sp.guide === "1"} />;
}
