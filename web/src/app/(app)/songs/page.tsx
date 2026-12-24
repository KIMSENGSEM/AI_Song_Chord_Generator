import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { Music, Upload } from "lucide-react";
import { getSession } from "@/auth";
import { JobStatusBadge } from "@/components/jobs/job-status";
import { DeleteSongButton } from "@/components/songs/delete-song-button";
import { FavoriteButton } from "@/components/songs/favorite-button";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { listArtists, listSongs } from "@/lib/data/songs";

export const metadata: Metadata = { title: "My Songs" };

const dateFmt = new Intl.DateTimeFormat("en", { month: "short", day: "numeric", year: "numeric" });
const PAGE_SIZE = 20;

type Search = { q?: string; artist?: string; from?: string; to?: string; favorites?: string; page?: string };

function one(v: string | string[] | undefined) {
  return (Array.isArray(v) ? v[0] : v)?.trim().slice(0, 200) || undefined;
}
const isDate = (v?: string) => (v && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : undefined);

export default function Page({ searchParams }: PageProps<"/songs">) {
  return (
    <div className="mx-auto flex max-w-5xl flex-col gap-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">My Songs</h1>
          <p className="mt-1 text-muted-foreground">Every song you uploaded, with its analysis status.</p>
        </div>
        <Link href="/upload" className={buttonVariants()}>
          <Upload aria-hidden /> Upload song
        </Link>
      </div>
      <Suspense fallback={<Skeleton className="h-96" />}>
        <Library searchParams={searchParams} />
      </Suspense>
    </div>
  );
}

async function Library({ searchParams }: { searchParams: PageProps<"/songs">["searchParams"] }) {
  const sp = await searchParams;
  const session = await getSession();
  const userId = session!.user.id; // guaranteed by (app)/layout
  const s: Search = {
    q: one(sp.q),
    artist: one(sp.artist),
    from: isDate(one(sp.from)),
    to: isDate(one(sp.to)),
    favorites: one(sp.favorites) === "1" ? "1" : undefined,
    page: one(sp.page),
  };
  const page = Math.max(1, Math.min(10_000, Number(s.page) || 1));
  const [result, artists] = await Promise.all([
    listSongs(userId, {
      q: s.q,
      artist: s.artist,
      from: s.from ? new Date(`${s.from}T00:00:00.000Z`) : undefined,
      to: s.to ? new Date(`${s.to}T23:59:59.999Z`) : undefined,
      favoritesOnly: Boolean(s.favorites),
      page,
      pageSize: PAGE_SIZE,
    }),
    listArtists(userId),
  ]);
  const filtered = Boolean(s.q || s.artist || s.from || s.to || s.favorites);
  const pageHref = (p: number) => {
    const qs = new URLSearchParams(Object.entries({ ...s, page: String(p) }).filter(([, v]) => v) as [string, string][]);
    return `/songs?${qs}`;
  };

  return (
    <>
      <form method="get" className="grid gap-3 rounded-xl border p-4 sm:grid-cols-2 lg:grid-cols-[2fr_1.5fr_1fr_1fr_auto]" role="search">
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="q">Title</Label>
          <Input id="q" name="q" type="search" defaultValue={s.q} placeholder="Search titles" />
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="artist">Artist</Label>
          <Input id="artist" name="artist" list="artist-options" defaultValue={s.artist} placeholder="Any artist" />
          <datalist id="artist-options">
            {artists.map((a) => (
              <option key={a} value={a} />
            ))}
          </datalist>
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="from">From</Label>
          <Input id="from" name="from" type="date" defaultValue={s.from} />
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="to">To</Label>
          <Input id="to" name="to" type="date" defaultValue={s.to} />
        </div>
        <div className="flex items-end gap-2">
          <label className="flex h-8 items-center gap-2 text-sm">
            <input type="checkbox" name="favorites" value="1" defaultChecked={Boolean(s.favorites)} className="size-4 accent-primary" />
            Starred
          </label>
          <button type="submit" className={buttonVariants({ variant: "secondary" })}>
            Filter
          </button>
          {filtered && (
            <Link href="/songs" className={buttonVariants({ variant: "ghost" })}>
              Clear
            </Link>
          )}
        </div>
      </form>

      {result.items.length === 0 ? (
        <div className="flex flex-col items-center gap-3 rounded-xl border border-dashed px-4 py-14 text-center">
          <Music className="size-6 text-muted-foreground" aria-hidden />
          <p className="text-sm text-muted-foreground">{filtered ? "No songs match these filters." : "No songs yet. Upload one to get started."}</p>
          {!filtered && (
            <Link href="/upload" className={buttonVariants({ variant: "outline", size: "sm" })}>
              Upload song
            </Link>
          )}
        </div>
      ) : (
        <Card>
          <CardContent>
            <p className="pb-2 text-sm text-muted-foreground">
              {result.total} {result.total === 1 ? "song" : "songs"}
            </p>
            <ul className="divide-y">
              {result.items.map((song) => (
                <li key={song.id} className="flex items-center gap-3 py-3">
                  <FavoriteButton target={{ songId: song.id }} initial={song.isFavorite} label={song.title} />
                  <div className="min-w-0 flex-1">
                    <Link href={`/songs/${song.id}`} className="block truncate font-medium hover:underline">
                      {song.title}
                    </Link>
                    <p className="truncate text-sm text-muted-foreground">
                      {[song.artist ?? "Unknown artist", song.keySignature, song.bpm ? `${Math.round(song.bpm)} BPM` : null]
                        .filter(Boolean)
                        .join(" · ")}
                    </p>
                  </div>
                  {song.latestJob && song.latestJob.status !== "COMPLETED" && <JobStatusBadge status={song.latestJob.status} />}
                  <time className="hidden shrink-0 text-sm text-muted-foreground sm:block" dateTime={song.createdAt}>
                    {dateFmt.format(new Date(song.createdAt))}
                  </time>
                  <DeleteSongButton songId={song.id} title={song.title} compact />
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
      )}

      {result.pageCount > 1 && (
        <nav className="flex items-center justify-between text-sm" aria-label="Pagination">
          {page > 1 ? (
            <Link href={pageHref(page - 1)} className={buttonVariants({ variant: "outline", size: "sm" })}>
              Previous
            </Link>
          ) : (
            <span />
          )}
          <span className="text-muted-foreground">
            Page {page} of {result.pageCount}
          </span>
          {page < result.pageCount ? (
            <Link href={pageHref(page + 1)} className={buttonVariants({ variant: "outline", size: "sm" })}>
              Next
            </Link>
          ) : (
            <span />
          )}
        </nav>
      )}
    </>
  );
}
