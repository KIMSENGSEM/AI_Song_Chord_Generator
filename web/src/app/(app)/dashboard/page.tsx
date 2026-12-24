import type { Metadata } from "next";
import Link from "next/link";
import { FileMusic, FileText, Loader2, Music, Upload } from "lucide-react";
import { getSession } from "@/auth";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { LiveJobsCard } from "@/components/jobs/live-jobs-card";
import { getDashboardData } from "@/lib/data/dashboard";

export const metadata: Metadata = { title: "Dashboard" };

const dateFmt = new Intl.DateTimeFormat("en", { month: "short", day: "numeric", year: "numeric" });
const MODE_LABEL = { CHORD_SHEET: "Chord sheet", NOTATION: "Notation", IMAGE_IMPORT: "Imported" } as const;

export default async function DashboardPage() {
  const session = await getSession();
  const user = session!.user; // guaranteed by (app)/layout
  const data = await getDashboardData(user.id);
  const firstName = user.name?.split(" ")[0];

  const stats = [
    { label: "Songs", value: data.totalSongs, icon: Music },
    { label: "PDFs made", value: data.totalPdfs, icon: FileText },
    { label: "Processing now", value: data.activeJobs.length, icon: Loader2 },
  ];

  return (
    <div className="mx-auto flex max-w-6xl flex-col gap-10">
      <div className="flex flex-wrap items-end justify-between gap-6">
        <div>
          <h1 className="text-3xl font-semibold sm:text-4xl">{firstName ? `Welcome back, ${firstName}` : "Welcome back"}</h1>
          <p className="mt-2 text-muted-foreground">Upload a song to get its chords, key and tempo.</p>
        </div>
        <Link href="/upload" className={buttonVariants({ size: "lg", className: "press h-11 rounded-xl px-5 text-[0.95rem]" })}>
          <Upload /> Upload song
        </Link>
      </div>

      <section aria-label="Totals" className="grid overflow-hidden rounded-2xl border bg-card sm:grid-cols-3">
        {stats.map(({ label, value, icon: Icon }, i) => (
          <div key={label} className={i > 0 ? "border-t px-6 py-5 sm:border-t-0 sm:border-l" : "px-6 py-5"}>
            <p className="flex items-center gap-2 text-sm text-muted-foreground">
              <Icon className="size-4" aria-hidden />
              {label}
            </p>
            <p className="mt-2 font-display text-4xl font-semibold tabular-nums tracking-tight">{value}</p>
          </div>
        ))}
      </section>

      <LiveJobsCard
        initialJobs={data.activeJobs.map((job) => ({
          id: job.id,
          type: job.type,
          status: job.status,
          progress: job.progress,
          songId: job.songId,
          songTitle: job.song?.title ?? null,
        }))}
      />

      <div className="grid gap-x-10 gap-y-10 lg:grid-cols-2">
        <section aria-labelledby="recent-songs">
          <div className="flex items-baseline justify-between gap-4 border-b pb-3">
            <h2 id="recent-songs" className="text-xl font-semibold">Recent songs</h2>
            <Link href="/songs" className="text-sm font-medium text-primary underline-offset-4 hover:underline">
              All songs
            </Link>
          </div>
          {data.recentSongs.length === 0 ? (
            <EmptyState icon={Music} text="No songs yet. Upload one and its chords will appear here." href="/upload" cta="Upload song" />
          ) : (
            <ul>
              {data.recentSongs.map((s) => (
                <li key={s.id}>
                  <Link
                    href={`/songs/${s.id}`}
                    className="-mx-3 flex items-center justify-between gap-3 rounded-xl px-3 py-3 transition-colors hover:bg-accent/60 focus-visible:outline-2 focus-visible:outline-ring"
                  >
                    <span className="flex min-w-0 items-center gap-3">
                      <span className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-accent text-accent-foreground">
                        <Music className="size-[18px]" aria-hidden />
                      </span>
                      <span className="min-w-0">
                        <span className="block truncate font-medium">{s.title}</span>
                        <span className="block truncate text-sm text-muted-foreground">{s.artist ?? "Unknown artist"}</span>
                      </span>
                    </span>
                    <time className="shrink-0 text-sm text-muted-foreground" dateTime={s.createdAt.toISOString()}>
                      {dateFmt.format(s.createdAt)}
                    </time>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section aria-labelledby="recent-sheets">
          <div className="flex items-baseline justify-between gap-4 border-b pb-3">
            <h2 id="recent-sheets" className="text-xl font-semibold">Recent chord sheets</h2>
            <Link href="/sheets" className="text-sm font-medium text-primary underline-offset-4 hover:underline">
              All sheets
            </Link>
          </div>
          {data.recentSheets.length === 0 ? (
            <EmptyState icon={FileMusic} text="No chord sheets yet. Each analyzed song gets one automatically." />
          ) : (
            <ul>
              {data.recentSheets.map((s) => (
                <li key={s.id}>
                  <Link
                    href={`/sheets/${s.id}`}
                    className="-mx-3 flex items-center justify-between gap-3 rounded-xl px-3 py-3 transition-colors hover:bg-accent/60 focus-visible:outline-2 focus-visible:outline-ring"
                  >
                    <span className="flex min-w-0 items-center gap-3">
                      <span
                        className="flex size-10 shrink-0 items-center justify-center rounded-lg border bg-card font-display text-sm font-semibold text-primary"
                        title={s.keySignature ? `Key: ${s.keySignature}` : "Key not set"}
                      >
                        {keyShort(s.keySignature)}
                      </span>
                      <span className="min-w-0">
                        <span className="block truncate font-medium">{s.title}</span>
                        <span className="block truncate text-sm text-muted-foreground">{s.artist ?? "Unknown artist"}</span>
                      </span>
                    </span>
                    <Badge variant="secondary" className="shrink-0 rounded-md">{MODE_LABEL[s.mode]}</Badge>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
}

/** "A minor" → "Am", "C major" → "C", "F# minor" → "F#m"; otherwise the first 3 characters. */
function keyShort(key: string | null | undefined): string {
  if (!key) return "–";
  const m = /^([A-G][#b♯♭]?)\s*(major|minor|maj|min|m)?$/i.exec(key.trim());
  if (!m) return key.slice(0, 3);
  return m[1] + (m[2] && /^m(in(or)?)?$/i.test(m[2]) ? "m" : "");
}

function EmptyState({ icon: Icon, text, href, cta }: { icon: typeof Music; text: string; href?: string; cta?: string }) {
  return (
    <div className="mt-4 flex flex-col items-center gap-3 rounded-2xl border border-dashed bg-card/50 px-4 py-10 text-center">
      <Icon className="size-6 text-muted-foreground" aria-hidden />
      <p className="text-sm text-muted-foreground">{text}</p>
      {href && cta && (
        <Link href={href} className={buttonVariants({ variant: "outline", size: "sm" })}>
          {cta}
        </Link>
      )}
    </div>
  );
}
