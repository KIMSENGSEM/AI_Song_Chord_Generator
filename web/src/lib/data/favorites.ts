import "server-only";
import { db } from "@/lib/db";

export type FavoriteTarget = { songId: string } | { chordSheetId: string };

/** Star a song or sheet the user owns. Returns false when the target is missing or not the user's. */
export async function addFavorite(userId: string, target: FavoriteTarget): Promise<boolean> {
  if ("songId" in target) {
    const owned = await db().song.findFirst({ where: { id: target.songId, userId, deletedAt: null }, select: { id: true } });
    if (!owned) return false;
    await db().favorite.upsert({
      where: { userId_songId: { userId, songId: target.songId } },
      create: { userId, songId: target.songId },
      update: {},
    });
    return true;
  }
  const owned = await db().chordSheet.findFirst({ where: { id: target.chordSheetId, userId, deletedAt: null }, select: { id: true } });
  if (!owned) return false;
  await db().favorite.upsert({
    where: { userId_chordSheetId: { userId, chordSheetId: target.chordSheetId } },
    create: { userId, chordSheetId: target.chordSheetId },
    update: {},
  });
  return true;
}

export async function removeFavorite(userId: string, target: FavoriteTarget): Promise<void> {
  await db().favorite.deleteMany({ where: { userId, ...target } });
}

export async function listFavorites(userId: string) {
  const rows = await db().favorite.findMany({
    where: {
      userId,
      OR: [{ song: { deletedAt: null } }, { chordSheet: { deletedAt: null } }],
    },
    orderBy: { createdAt: "desc" },
    take: 200,
    select: {
      id: true,
      createdAt: true,
      song: { select: { id: true, title: true, artist: true, createdAt: true } },
      chordSheet: { select: { id: true, title: true, artist: true, mode: true, keySignature: true, updatedAt: true } },
    },
  });
  return {
    songs: rows.filter((r) => r.song).map((r) => ({ ...r.song!, favoritedAt: r.createdAt })),
    sheets: rows.filter((r) => r.chordSheet).map((r) => ({ ...r.chordSheet!, favoritedAt: r.createdAt })),
  };
}
