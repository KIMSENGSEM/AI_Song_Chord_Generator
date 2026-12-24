import { Suspense } from "react";
import { getSession } from "@/auth";
import { getMiniAppSheet } from "@/lib/telegram/miniapp-data";
import type { SheetDocument } from "@/lib/sheet/model";
import { NeedsSession } from "../../_components/mini-app-shell";
import { PdfActions } from "../../_components/pdf-actions";
import { Empty, Skeleton } from "../../_components/ui";

export default function MiniAppSheetPage({ params }: PageProps<"/tg/sheets/[id]">) {
  return (
    <Suspense fallback={<Skeleton />}>
      <Sheet params={params} />
    </Suspense>
  );
}

async function Sheet({ params }: { params: PageProps<"/tg/sheets/[id]">["params"] }) {
  const session = await getSession();
  if (!session?.user?.id) return <NeedsSession />;
  const { id } = await params;
  const sheet = await getMiniAppSheet(session.user.id, id);
  if (!sheet) return <Empty>Chord sheet not found.</Empty>;

  const meta = [sheet.keySignature, sheet.bpm != null ? `${Math.round(sheet.bpm)} BPM` : null, sheet.timeSignature].filter(Boolean);

  return (
    <>
      <header className="flex flex-col gap-1 px-1">
        <h1 className="text-xl font-semibold">{sheet.title}</h1>
        {sheet.artist && <p className="text-muted-foreground">{sheet.artist}</p>}
        {meta.length > 0 && <p className="text-sm text-muted-foreground">{meta.join(" · ")}</p>}
      </header>
      <PdfActions sheetId={sheet.id} />
      {sheet.doc ? <ChordGrid doc={sheet.doc} /> : <Empty>This sheet can&apos;t be previewed here. Open it in the web app.</Empty>}
    </>
  );
}

/**
 * Compact, read-only chord chart for small screens: one row of bars per system, chord symbols only.
 * (The full notation renderer and print layout live in the web app's sheet editor.)
 */
function ChordGrid({ doc }: { doc: SheetDocument }) {
  if (!doc.sections.length) return <Empty>This sheet has no chords yet.</Empty>;
  const perRow = Math.min(doc.layout.barsPerSystem, 4);
  return (
    <div className="flex flex-col gap-4">
      {doc.sections.map((section) => (
        <section key={section.id} className="flex flex-col gap-1.5">
          <h2 className="px-1 text-sm font-semibold">
            {section.label}
            {section.repeat > 1 && <span className="ml-1 font-normal text-muted-foreground">×{section.repeat}</span>}
          </h2>
          <div className="grid gap-px overflow-hidden rounded-lg bg-border" style={{ gridTemplateColumns: `repeat(${perRow}, minmax(0, 1fr))` }}>
            {section.bars.map((bar) => (
              <div key={bar.id} className="flex min-h-12 flex-col justify-center bg-card px-2 py-2">
                <p className="truncate font-mono text-sm font-semibold">{bar.chords.map((c) => c.symbol).join(" ") || "%"}</p>
                {bar.lyrics && <p className="truncate text-xs text-muted-foreground">{bar.lyrics}</p>}
              </div>
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}
