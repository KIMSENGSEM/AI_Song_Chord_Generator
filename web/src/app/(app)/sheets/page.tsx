import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { FileMusic } from "lucide-react";
import { getSession } from "@/auth";
import { FavoriteButton } from "@/components/songs/favorite-button";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { listSheets } from "@/lib/sheet/repo";
import { DeleteSheetButton } from "./_components/delete-sheet-button";
import { NewSheetButton } from "./_components/new-sheet-button";

export const metadata: Metadata = { title: "Chord Sheets" };

const dateFmt = new Intl.DateTimeFormat("en", { month: "short", day: "numeric", year: "numeric" });
const PAGE_SIZE = 20;
const MODE_LABEL = { CHORD_SHEET: "Chord sheet", NOTATION: "Notation", IMAGE_IMPORT: "Imported" } as const;
const SOURCE_LABEL: Record<string, string> = { AUDIO_ANALYSIS: "From audio", IMAGE_IMPORT: "From image", MANUAL: "Manual" };

type Search = { q?: string; artist?: string; from?: string; to?: string; mode?: string; favorites?: string; page?: string };

function one(v: string | string[] | undefined) {
  return (Array.isArray(v) ? v[0] : v)?.trim().slice(0, 200) || undefined;
}
const isDate = (v?: string) => (v && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : undefined);
const isMode = (v?: string): v is keyof typeof MODE_LABEL => Boolean(v && v in MODE_LABEL);

export default function Page({ searchParams }: PageProps<"/sheets">) {
  return (
    <div className="mx-auto flex max-w-5xl flex-col gap-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Chord Sheets</h1>
          <p className="mt-1 text-muted-foreground">Edit, transpose, print and export your chord sheets.</p>
        </div>
        <NewSheetButton />
      </div>
      <Suspense fallback={<Skeleton className="h-96" />}>
        <Library searchParams={searchParams} />
      </Suspense>
    </div>
  );
}

async function Library({ searchParams }: { searchParams: PageProps<"/sheets">["searchParams"] }) {
  const sp = await searchParams;
  const session = await getSession();
  const userId = session!.user.id; // guaranteed by (app)/layout
  const mode = one(sp.mode);
  const s: Search = {
    q: one(sp.q),
    artist: one(sp.artist),
    from: isDate(one(sp.from)),
    to: isDate(one(sp.to)),
    mode: isMode(mode) ? mode : undefined,
    favorites: one(sp.favorites) === "1" ? "1" : undefined,
    page: one(sp.page),
  };
  const page = Math.max(1, Math.min(10_000, Number(s.page) || 1));
  const result = await listSheets(userId, {
    q: s.q,
    artist: s.artist,
    from: s.from ? new Date(`${s.from}T00:00:00.000Z`) : undefined,
    to: s.to ? new Date(`${s.to}T23:59:59.999Z`) : undefined,
    mode: isMode(s.mode) ? s.mode : undefined,
    favoritesOnly: Boolean(s.favorites),
    page,
    pageSize: PAGE_SIZE,
  });
  const pageCount = Math.max(1, Math.ceil(result.total / PAGE_SIZE));
  const filtered = Boolean(s.q || s.artist || s.from || s.to || s.mode || s.favorites);
  const pageHref = (p: number) => {
    const qs = new URLSearchParams(Object.entries({ ...s, page: String(p) }).filter(([, v]) => v) as [string, string][]);
    return `/sheets?${qs}`;
  };

  return (
    <>
      <form method="get" className="grid gap-3 rounded-xl border p-4 sm:grid-cols-2 lg:grid-cols-[2fr_1.5fr_1fr_1fr_1fr_auto]" role="search">
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="q">Title</Label>
          <Input id="q" name="q" type="search" defaultValue={s.q} placeholder="Search titles" />
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="artist">Artist</Label>
          <Input id="artist" name="artist" defaultValue={s.artist} placeholder="Any artist" />
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="from">Edited from</Label>
          <Input id="from" name="from" type="date" defaultValue={s.from} />
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="to">To</Label>
          <Input id="to" name="to" type="date" defaultValue={s.to} />
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="mode">Mode</Label>
          <select id="mode" name="mode" defaultValue={s.mode ?? ""} className="h-8 rounded-lg border border-input bg-transparent px-2 text-sm">
            <option value="">Any</option>
            {Object.entries(MODE_LABEL).map(([v, l]) => (
              <option key={v} value={v}>
                {l}
              </option>
            ))}
          </select>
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
            <Link href="/sheets" className={buttonVariants({ variant: "ghost" })}>
              Clear
            </Link>
          )}
        </div>
      </form>

      {result.items.length === 0 ? (
        <div className="flex flex-col items-center gap-3 rounded-xl border border-dashed px-4 py-14 text-center">
          <FileMusic className="size-6 text-muted-foreground" aria-hidden />
          <p className="text-sm text-muted-foreground">
            {filtered ? "No sheets match these filters." : "No chord sheets yet. Analyze a song, import an image, or start a new sheet."}
          </p>
        </div>
      ) : (
        <Card>
          <CardContent>
            <p className="pb-2 text-sm text-muted-foreground">
              {result.total} {result.total === 1 ? "sheet" : "sheets"}
            </p>
            <ul className="divide-y">
              {result.items.map((sheet) => (
                <li key={sheet.id} className="flex items-center gap-3 py-3">
                  <FavoriteButton target={{ chordSheetId: sheet.id }} initial={sheet.favorite} label={sheet.title} />
                  <div className="min-w-0 flex-1">
                    <Link href={`/sheets/${sheet.id}`} className="block truncate font-medium hover:underline">
                      {sheet.title}
                    </Link>
                    <p className="truncate text-sm text-muted-foreground">
                      {[sheet.artist ?? "Unknown artist", sheet.keySignature ? `Key ${sheet.keySignature}` : null, sheet.bpm ? `${Math.round(sheet.bpm)} BPM` : null, SOURCE_LABEL[sheet.source]]
                        .filter(Boolean)
                        .join(" · ")}
                    </p>
                  </div>
                  <Badge variant="secondary">{MODE_LABEL[sheet.mode]}</Badge>
                  <time className="hidden shrink-0 text-sm text-muted-foreground sm:block" dateTime={sheet.updatedAt}>
                    {dateFmt.format(new Date(sheet.updatedAt))}
                  </time>
                  <DeleteSheetButton sheetId={sheet.id} title={sheet.title} compact />
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
      )}

      {pageCount > 1 && (
        <nav className="flex items-center justify-between text-sm" aria-label="Pagination">
          {page > 1 ? (
            <Link href={pageHref(page - 1)} className={buttonVariants({ variant: "outline", size: "sm" })}>
              Previous
            </Link>
          ) : (
            <span />
          )}
          <span className="text-muted-foreground">
            Page {page} of {pageCount}
          </span>
          {page < pageCount ? (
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
