import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { getSession } from "@/auth";
import { Skeleton } from "@/components/ui/skeleton";
import { getSheet } from "@/lib/sheet/repo";
import { SheetEditor } from "../_components/sheet-editor";

export const metadata: Metadata = { title: "Edit chord sheet" };

export default function Page({ params }: PageProps<"/sheets/[id]">) {
  return (
    <Suspense fallback={<Skeleton className="mx-auto h-[70vh] max-w-7xl" />}>
      <Editor params={params} />
    </Suspense>
  );
}

async function Editor({ params }: { params: PageProps<"/sheets/[id]">["params"] }) {
  const { id } = await params;
  if (!/^[a-z0-9]{20,40}$/i.test(id)) notFound();
  const session = await getSession();
  const sheet = await getSheet(session!.user.id, id); // user guaranteed by (app)/layout
  if (!sheet) notFound();
  return (
    <SheetEditor
      sheet={{
        id: sheet.id,
        version: sheet.version,
        mode: sheet.mode,
        content: sheet.content,
        contentValid: sheet.contentValid,
        originalImageCount: sheet.originalImageCount,
      }}
    />
  );
}
