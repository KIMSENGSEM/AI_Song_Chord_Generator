import type { Metadata } from "next";
import { Suspense } from "react";
import { Skeleton } from "@/components/ui/skeleton";
import { ImportFlow } from "./_components/import-flow";

export const metadata: Metadata = { title: "Image Import" };

export default function Page() {
  return (
    <div className="mx-auto flex max-w-6xl flex-col gap-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Import a chord sheet</h1>
        <p className="mt-1 text-muted-foreground">
          Upload photos, scans or a PDF of a chord sheet. We read the chords, you check them, and it becomes an editable sheet.
        </p>
      </div>
      {/* useSearchParams (?sheet=) needs a Suspense boundary under Cache Components. */}
      <Suspense fallback={<Skeleton className="h-72" />}>
        <ImportFlow />
      </Suspense>
    </div>
  );
}
