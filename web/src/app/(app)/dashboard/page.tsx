import type { Metadata } from "next";
import Link from "next/link";
import { FileMusic, FileText, Loader2, Music, Upload } from "lucide-react";
import { getSession } from "@/auth";
import { FadeIn } from "@/components/motion/fade-in";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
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
    <div className="mx-auto flex max-w-6xl flex-col gap-8">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">{firstName ? `Welcome back, ${firstName}` : "Welcome back"}</h1>
          <p className="mt-1 text-muted-foreground">Upload a song to get its chords, key and tempo.</p>
        </div>
        <Link href="/upload" className={buttonVariants({ size: "lg", className: "h-10 px-4" })}>
          <Upload /> Upload song
        </Link>
      </div>

      <section aria-label="Totals" className="grid gap-4 sm:grid-cols-3">
        {stats.map(({ label, value, icon: Icon }, i) => (
          <FadeIn key={label} delay={i * 0.05}>
            <Card>
              <CardContent className="flex items-center gap-4">
                <span className="flex size-10 items-center justify-center rounded-lg bg-accent text-accent-foreground">
                  <Icon className="size-5" aria-hidden />
                </span>
                <div>
                  <p className="text-2xl font-semibold tabular-nums">{value}</p>
                  <p className="text-sm text-muted-foreground">{label}</p>
                </div>
              </CardContent>
            </Card>
          </FadeIn>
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

      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>Recent songs</CardTitle>
            <CardDescription>The last five songs you uploaded.</CardDescription>
          </CardHeader>
          <CardContent>
            {data.recentSongs.length === 0 ? (
              <EmptyState icon={Music} text="No songs yet. Upload one to get started." href="/upload" cta="Upload song" />
            ) : (
              <ul className="divide-y">
                {data.recentSongs.map((s) => (
                  <li key={s.id} className="flex items-center justify-between gap-3 py-3">
                    <div className="min-w-0">
                      <Link href={`/songs/${s.id}`} className="block truncate font-medium hover:underline">{s.title}</Link>
                      <p className="truncate text-sm text-muted-foreground">{s.artist ?? "Unknown artist"}</p>
                    </div>
                    <time className="shrink-0 text-sm text-muted-foreground" dateTime={s.createdAt.toISOString()}>
                      {dateFmt.format(s.createdAt)}
                    </time>
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Recent chord sheets</CardTitle>
            <CardDescription>Sheets you made or edited most recently.</CardDescription>
          </CardHeader>
          <CardContent>
            {data.recentSheets.length === 0 ? (
              <EmptyState icon={FileMusic} text="No chord sheets yet. They appear here after a song is analyzed." />
            ) : (
              <ul className="divide-y">
                {data.recentSheets.map((s) => (
                  <li key={s.id} className="flex items-center justify-between gap-3 py-3">
                    <div className="min-w-0">
                      <p className="truncate font-medium">{s.title}</p>
                      <p className="truncate text-sm text-muted-foreground">
                        {[s.artist, s.keySignature].filter(Boolean).join(" · ") || "—"}
                      </p>
                    </div>
                    <Badge variant="secondary">{MODE_LABEL[s.mode]}</Badge>
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}

function EmptyState({ icon: Icon, text, href, cta }: { icon: typeof Music; text: string; href?: string; cta?: string }) {
  return (
    <div className="flex flex-col items-center gap-3 rounded-lg border border-dashed px-4 py-10 text-center">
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
