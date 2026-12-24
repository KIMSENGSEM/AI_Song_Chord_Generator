import { Suspense } from "react";
import Link from "next/link";
import { getSession } from "@/auth";
import { dedupeConsecutive } from "@/lib/telegram/format";
import { getMiniAppSong } from "@/lib/telegram/miniapp-data";
import { NeedsSession } from "../../_components/mini-app-shell";
import { RefreshWhile } from "../../_components/refresh-while";
import { Empty, Section, Skeleton, StatusPill } from "../../_components/ui";

const SECTION_LABEL: Record<string, string> = {
  INTRO: "Intro",
  VERSE: "Verse",
  PRE_CHORUS: "Pre-chorus",
  CHORUS: "Chorus",
  BRIDGE: "Bridge",
  SOLO: "Solo",
  OUTRO: "Outro",
  OTHER: "Section",
};

export default function MiniAppSongPage({ params }: PageProps<"/tg/songs/[id]">) {
  return (
    <Suspense fallback={<Skeleton />}>
      <Song params={params} />
    </Suspense>
  );
}

async function Song({ params }: { params: PageProps<"/tg/songs/[id]">["params"] }) {
  const session = await getSession();
  if (!session?.user?.id) return <NeedsSession />;
  const { id } = await params;
  const song = await getMiniAppSong(session.user.id, id);
  if (!song) return <Empty>Song not found.</Empty>;

  const active = song.job != null && ["PENDING", "UPLOADING", "PROCESSING"].includes(song.job.status);
  const a = song.analysis;

  return (
    <>
      <header className="flex flex-col gap-1 px-1">
        <h1 className="text-xl font-semibold">{song.title}</h1>
        {song.artist && <p className="text-muted-foreground">{song.artist}</p>}
        {song.job && (
          <div>
            <StatusPill status={song.job.status} progress={song.job.progress} />
          </div>
        )}
      </header>
      <RefreshWhile active={active} />

      {active && (
        <div className="rounded-xl bg-card px-4 py-6 text-center text-sm text-muted-foreground" role="status">
          Analyzing chords, key and tempo… This page updates by itself, and the bot will message you when it&apos;s done.
        </div>
      )}
      {song.job?.status === "FAILED" && (
        <div className="rounded-xl bg-card px-4 py-4 text-sm" role="alert">
          <p className="font-medium text-destructive">Analysis failed</p>
          {song.job.errorMessage && <p className="mt-1 text-muted-foreground">{song.job.errorMessage.split("\n")[0]}</p>}
        </div>
      )}

      {a && (
        <>
          <div className="grid grid-cols-3 gap-2">
            <Stat label="Key" value={a.keySignature ?? "—"} />
            <Stat label="Tempo" value={a.bpm != null ? `${Math.round(a.bpm)} BPM` : "—"} />
            <Stat label="Time" value={a.timeSignature ?? "—"} />
          </div>
          <Section title="Progression">
            {a.progressions.length ? (
              a.progressions.map((p) => (
                <div key={p.id} className="border-b border-border px-4 py-3 last:border-b-0">
                  <p className="text-xs text-muted-foreground">
                    {SECTION_LABEL[p.section] ?? "Section"}
                    {p.ordinal > 1 ? ` ${p.ordinal}` : ""}
                  </p>
                  <p className="font-mono text-sm break-words">{dedupeConsecutive(p.chords).join("  ")}</p>
                </div>
              ))
            ) : a.chords.length ? (
              <p className="px-4 py-3 font-mono text-sm break-words">{dedupeConsecutive(a.chords.map((c) => c.symbol)).join("  ")}</p>
            ) : (
              <Empty>No chords detected.</Empty>
            )}
          </Section>
        </>
      )}

      {song.sheetId && (
        <Link
          href={`/tg/sheets/${song.sheetId}`}
          className="rounded-xl bg-primary px-4 py-3 text-center font-medium text-primary-foreground active:opacity-90"
        >
          Open chord sheet
        </Link>
      )}
    </>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-xl bg-card px-3 py-3 text-center">
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className="mt-0.5 truncate font-semibold">{value}</p>
    </div>
  );
}
