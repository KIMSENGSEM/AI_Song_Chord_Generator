import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { Star } from "lucide-react";
import { getSession } from "@/auth";
import { FavoriteButton } from "@/components/songs/favorite-button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { listFavorites } from "@/lib/data/favorites";

export const metadata: Metadata = { title: "Favorites" };

const MODE_LABEL = { CHORD_SHEET: "Chord sheet", NOTATION: "Notation", IMAGE_IMPORT: "Imported" } as const;

export default function Page() {
  return (
    <div className="mx-auto flex max-w-5xl flex-col gap-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Favorites</h1>
        <p className="mt-1 text-muted-foreground">Songs and chord sheets you have starred.</p>
      </div>
      <Suspense fallback={<Skeleton className="h-64" />}>
        <FavoritesList />
      </Suspense>
    </div>
  );
}

async function FavoritesList() {
  const session = await getSession();
  const { songs, sheets } = await listFavorites(session!.user.id);

  if (songs.length === 0 && sheets.length === 0) {
    return (
      <div className="flex flex-col items-center gap-3 rounded-xl border border-dashed px-4 py-14 text-center">
        <Star className="size-6 text-muted-foreground" aria-hidden />
        <p className="text-sm text-muted-foreground">Nothing starred yet. Use the star next to a song or chord sheet.</p>
      </div>
    );
  }

  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Card>
        <CardHeader>
          <CardTitle>Songs</CardTitle>
        </CardHeader>
        <CardContent>
          {songs.length === 0 ? (
            <p className="text-sm text-muted-foreground">No starred songs.</p>
          ) : (
            <ul className="divide-y">
              {songs.map((s) => (
                <li key={s.id} className="flex items-center gap-3 py-3">
                  <FavoriteButton target={{ songId: s.id }} initial label={s.title} />
                  <div className="min-w-0">
                    <Link href={`/songs/${s.id}`} className="block truncate font-medium hover:underline">
                      {s.title}
                    </Link>
                    <p className="truncate text-sm text-muted-foreground">{s.artist ?? "Unknown artist"}</p>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>Chord sheets</CardTitle>
        </CardHeader>
        <CardContent>
          {sheets.length === 0 ? (
            <p className="text-sm text-muted-foreground">No starred chord sheets.</p>
          ) : (
            <ul className="divide-y">
              {sheets.map((s) => (
                <li key={s.id} className="flex items-center gap-3 py-3">
                  <FavoriteButton target={{ chordSheetId: s.id }} initial label={s.title} />
                  <div className="min-w-0 flex-1">
                    <Link href={`/sheets/${s.id}`} className="block truncate font-medium hover:underline">
                      {s.title}
                    </Link>
                    <p className="truncate text-sm text-muted-foreground">{[s.artist, s.keySignature].filter(Boolean).join(" · ") || "—"}</p>
                  </div>
                  <Badge variant="secondary">{MODE_LABEL[s.mode]}</Badge>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
