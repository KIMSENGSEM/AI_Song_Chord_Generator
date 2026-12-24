import { Suspense } from "react";
import { getSession } from "@/auth";
import { getMiniAppLibrary } from "@/lib/telegram/miniapp-data";
import { NeedsSession } from "../_components/mini-app-shell";
import { UploadCta } from "../_components/upload-cta";
import { Empty, Row, Section, Skeleton, StatusPill } from "../_components/ui";

const dateFmt = new Intl.DateTimeFormat("en", { month: "short", day: "numeric" });

export default function LibraryPage() {
  return (
    <Suspense fallback={<Skeleton />}>
      <Library />
    </Suspense>
  );
}

async function Library() {
  const session = await getSession();
  if (!session?.user?.id) return <NeedsSession />;
  const { songs, sheets } = await getMiniAppLibrary(session.user.id);

  return (
    <>
      <header className="flex items-center justify-between px-1">
        <h1 className="text-xl font-semibold">My library</h1>
      </header>
      <UploadCta />
      <Section title="Songs">
        {songs.length === 0 ? (
          <Empty>No songs yet. Upload one to get its chords.</Empty>
        ) : (
          songs.map((s) => (
            <Row
              key={s.id}
              href={`/tg/songs/${s.id}`}
              title={s.title}
              subtitle={[s.artist, dateFmt.format(s.createdAt)].filter(Boolean).join(" · ")}
              trailing={s.job ? <StatusPill status={s.job.status} progress={s.job.progress} /> : undefined}
            />
          ))
        )}
      </Section>
      <Section title="Chord sheets">
        {sheets.length === 0 ? (
          <Empty>Chord sheets appear here after an analysis finishes.</Empty>
        ) : (
          sheets.map((s) => (
            <Row
              key={s.id}
              href={`/tg/sheets/${s.id}`}
              title={s.title}
              subtitle={[s.artist, s.keySignature, dateFmt.format(s.updatedAt)].filter(Boolean).join(" · ")}
            />
          ))
        )}
      </Section>
    </>
  );
}
