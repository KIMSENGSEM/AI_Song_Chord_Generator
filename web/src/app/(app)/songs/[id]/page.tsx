import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { ArrowLeft, Download, FileMusic } from "lucide-react";
import { getSession } from "@/auth";
import { AnalysisSummary } from "@/components/analysis/analysis-summary";
import { LiveJobPanel } from "@/components/jobs/live-job-panel";
import { DeleteSongButton } from "@/components/songs/delete-song-button";
import { EditableSongHeading } from "@/components/songs/edit-song-form";
import { FavoriteButton } from "@/components/songs/favorite-button";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { getSongDetail } from "@/lib/data/songs";

export const metadata: Metadata = { title: "Song" };

const JOB_LABEL = { AUDIO_ANALYSIS: "Chord analysis", PDF_GENERATION: "PDF export", IMAGE_OCR: "Image import", PNG_EXPORT: "PNG export" } as const;
const dateFmt = new Intl.DateTimeFormat("en", { dateStyle: "medium", timeStyle: "short" });

export default function Page({ params }: PageProps<"/songs/[id]">) {
  return (
    <div className="mx-auto flex max-w-4xl flex-col gap-6">
      <Link href="/songs" className="flex w-fit items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft className="size-4" aria-hidden /> My Songs
      </Link>
      <Suspense fallback={<Skeleton className="h-96" />}>
        <SongView params={params} />
      </Suspense>
    </div>
  );
}

function formatSize(bytes: number) {
  return bytes < 1024 * 1024 ? `${(bytes / 1024).toFixed(0)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

async function SongView({ params }: { params: PageProps<"/songs/[id]">["params"] }) {
  const { id } = await params;
  const session = await getSession();
  if (!/^[a-z0-9]{20,40}$/i.test(id)) notFound();
  const song = await getSongDetail(session!.user.id, id);
  if (!song) notFound();

  const analysisJob = song.jobs.find((j) => j.type === "AUDIO_ANALYSIS");
  const otherActive = song.jobs.filter((j) => j !== analysisJob && (j.status === "PENDING" || j.status === "PROCESSING"));

  return (
    <>
      <div className="flex flex-wrap items-start justify-between gap-4">
        <EditableSongHeading songId={song.id} title={song.title} artist={song.artist} />
        <div className="flex items-center gap-1">
          <FavoriteButton target={{ songId: song.id }} initial={song.isFavorite} label={song.title} />
          <DeleteSongButton songId={song.id} title={song.title} redirectTo="/songs" />
        </div>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Audio</CardTitle>
          {song.upload && (
            <CardDescription>
              {song.upload.originalFilename} · {formatSize(song.upload.sizeBytes)} · uploaded {dateFmt.format(new Date(song.upload.createdAt))}
            </CardDescription>
          )}
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          {song.upload ? (
            <>
              {/* The route checks ownership, then redirects to a short-lived signed URL. */}
              <audio controls preload="metadata" src={`/api/songs/${song.id}/audio`} className="w-full">
                Your browser cannot play this audio format.
              </audio>
              <a href={`/api/songs/${song.id}/audio?download=1`} className={buttonVariants({ variant: "outline", size: "sm", className: "w-fit" })}>
                <Download aria-hidden /> Download original
              </a>
            </>
          ) : (
            <p className="text-sm text-muted-foreground">The audio upload has not finished.</p>
          )}
        </CardContent>
      </Card>

      {(analysisJob || otherActive.length > 0) && (
        <Card>
          <CardHeader>
            <CardTitle>Processing</CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-5">
            {analysisJob && <LiveJobPanel initial={analysisJob} label={JOB_LABEL[analysisJob.type]} />}
            {otherActive.map((j) => (
              <LiveJobPanel key={j.id} initial={j} label={JOB_LABEL[j.type]} />
            ))}
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader>
          <CardTitle>Analysis</CardTitle>
          <CardDescription>Key, tempo and chords detected by the analysis engine.</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          {song.analysis ? (
            <>
              <AnalysisSummary analysis={song.analysis} chords={song.analysis.chords} progressions={song.analysis.progressions} />
            </>
          ) : (
            <p className="text-sm text-muted-foreground">
              {analysisJob?.status === "FAILED" ? "Analysis did not finish. See the error above." : "Results appear here when the analysis finishes."}
            </p>
          )}
          {song.chordSheets.length > 0 && (
            <div className="flex flex-col gap-2">
              <h2 className="text-sm font-medium">Chord sheets</h2>
              <ul className="flex flex-col gap-2">
                {song.chordSheets.map((c) => (
                  <li key={c.id}>
                    <Link href={`/sheets/${c.id}`} className="flex items-center gap-2 text-sm hover:underline">
                      <FileMusic className="size-4" aria-hidden /> {c.title}
                      <Badge variant="secondary">{c.mode === "NOTATION" ? "Notation" : "Chord sheet"}</Badge>
                    </Link>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </CardContent>
      </Card>
    </>
  );
}
