/**
 * Chord sheet data access (Sheets team). Every function takes the signed-in user's id and filters by it.
 */
import "server-only";
import type { Prisma } from "@/generated/prisma/client";
import type { PdfKind, SheetMode } from "@/generated/prisma/enums";
import { db } from "@/lib/db";
import { formatKey } from "./chords";
import { emptySheet, parseSheetDocument, type SheetDocument } from "./model";

export interface SheetListQuery {
  q?: string;
  artist?: string;
  from?: Date;
  to?: Date;
  mode?: SheetMode;
  favoritesOnly?: boolean;
  page: number;
  pageSize: number;
}

export interface SheetListItem {
  id: string;
  title: string;
  artist: string | null;
  mode: SheetMode;
  source: string;
  keySignature: string | null;
  bpm: number | null;
  version: number;
  favorite: boolean;
  imageCount: number;
  createdAt: string;
  updatedAt: string;
}

export async function listSheets(userId: string, query: SheetListQuery) {
  const where: Prisma.ChordSheetWhereInput = {
    userId,
    deletedAt: null,
    ...(query.q ? { title: { contains: query.q, mode: "insensitive" } } : {}),
    ...(query.artist ? { artist: { contains: query.artist, mode: "insensitive" } } : {}),
    ...(query.mode ? { mode: query.mode } : {}),
    ...(query.from || query.to ? { updatedAt: { ...(query.from ? { gte: query.from } : {}), ...(query.to ? { lte: query.to } : {}) } } : {}),
    ...(query.favoritesOnly ? { favorites: { some: { userId } } } : {}),
  };
  const [total, rows] = await Promise.all([
    db().chordSheet.count({ where }),
    db().chordSheet.findMany({
      where,
      orderBy: { updatedAt: "desc" },
      skip: (query.page - 1) * query.pageSize,
      take: query.pageSize,
      select: {
        id: true,
        title: true,
        artist: true,
        mode: true,
        source: true,
        keySignature: true,
        bpm: true,
        version: true,
        createdAt: true,
        updatedAt: true,
        favorites: { where: { userId }, select: { id: true } },
        _count: { select: { images: { where: { isOriginal: true } } } },
      },
    }),
  ]);
  const items: SheetListItem[] = rows.map((r) => ({
    id: r.id,
    title: r.title,
    artist: r.artist,
    mode: r.mode,
    source: r.source,
    keySignature: r.keySignature,
    bpm: r.bpm,
    version: r.version,
    favorite: r.favorites.length > 0,
    imageCount: r._count.images,
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
  }));
  return { items, total, page: query.page, pageSize: query.pageSize };
}

export interface SheetDetail {
  id: string;
  title: string;
  artist: string | null;
  mode: SheetMode;
  source: string;
  version: number;
  songId: string | null;
  favorite: boolean;
  originalImageCount: number;
  content: SheetDocument;
  /** False when the stored content failed validation; `content` is then a blank fallback the user can save over. */
  contentValid: boolean;
  createdAt: string;
  updatedAt: string;
}

export async function getSheet(userId: string, id: string): Promise<SheetDetail | null> {
  const r = await db().chordSheet.findFirst({
    where: { id, userId, deletedAt: null },
    select: {
      id: true,
      title: true,
      artist: true,
      mode: true,
      source: true,
      version: true,
      songId: true,
      content: true,
      createdAt: true,
      updatedAt: true,
      favorites: { where: { userId }, select: { id: true } },
      _count: { select: { images: { where: { isOriginal: true } } } },
    },
  });
  if (!r) return null;
  let content: SheetDocument;
  let contentValid = true;
  try {
    content = parseSheetDocument(r.content);
  } catch {
    content = emptySheet(r.title, r.artist ?? undefined);
    contentValid = false;
  }
  return {
    id: r.id,
    title: r.title,
    artist: r.artist,
    mode: r.mode,
    source: r.source,
    version: r.version,
    songId: r.songId,
    favorite: r.favorites.length > 0,
    originalImageCount: r._count.images,
    content,
    contentValid,
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
  };
}

/** Columns mirrored from the document so lists and filters work without parsing JSON. */
function mirror(doc: SheetDocument) {
  return {
    title: doc.title,
    artist: doc.artist ?? null,
    keySignature: doc.key ? formatKey(doc.key) : null,
    transpose: doc.transpose,
    bpm: doc.bpm ?? null,
    timeSignature: `${doc.timeSignature.beats}/${doc.timeSignature.beatUnit}`,
    orientation: doc.layout.orientation,
    content: doc as unknown as Prisma.InputJsonObject,
  };
}

export async function createSheet(userId: string, input: { title: string; artist?: string; mode?: SheetMode }) {
  const doc = emptySheet(input.title, input.artist || undefined);
  doc.sections = [
    {
      id: "s1",
      kind: "VERSE",
      label: "Verse",
      repeat: 1,
      bars: Array.from({ length: 4 }, (_, i) => ({ id: `b${i + 1}`, chords: [] })),
    },
  ];
  const row = await db().chordSheet.create({
    data: { userId, mode: input.mode ?? "CHORD_SHEET", source: "MANUAL", ...mirror(doc) },
    select: { id: true, version: true },
  });
  return row;
}

export type UpdateResult =
  | { ok: true; version: number; updatedAt: string }
  | { ok: false; reason: "not_found" }
  | { ok: false; reason: "conflict"; currentVersion: number };

/** Optimistic concurrency: the write only succeeds when `expectedVersion` is still current. */
export async function updateSheet(
  userId: string,
  id: string,
  expectedVersion: number,
  data: { content: SheetDocument; mode?: SheetMode },
): Promise<UpdateResult> {
  const res = await db().chordSheet.updateMany({
    where: { id, userId, deletedAt: null, version: expectedVersion },
    data: { ...mirror(data.content), ...(data.mode ? { mode: data.mode } : {}), version: { increment: 1 } },
  });
  const current = await db().chordSheet.findFirst({
    where: { id, userId, deletedAt: null },
    select: { version: true, updatedAt: true },
  });
  if (!current) return { ok: false, reason: "not_found" };
  if (res.count === 0) return { ok: false, reason: "conflict", currentVersion: current.version };
  return { ok: true, version: current.version, updatedAt: current.updatedAt.toISOString() };
}

export async function softDeleteSheet(userId: string, id: string): Promise<boolean> {
  const res = await db().chordSheet.updateMany({ where: { id, userId, deletedAt: null }, data: { deletedAt: new Date() } });
  return res.count > 0;
}

export interface ExportItem {
  id: string;
  kind: PdfKind;
  format: "PDF" | "PNG";
  orientation: "PORTRAIT" | "LANDSCAPE";
  pageNumber: number | null;
  pageCount: number;
  sizeBytes: number;
  sheetVersion: number;
  createdAt: string;
}

export async function listExports(userId: string, sheetId: string, take = 30): Promise<ExportItem[]> {
  const rows = await db().generatedPdf.findMany({
    where: { userId, chordSheetId: sheetId, chordSheet: { deletedAt: null } },
    orderBy: [{ createdAt: "desc" }, { pageNumber: "asc" }],
    take,
    select: {
      id: true,
      kind: true,
      format: true,
      orientation: true,
      pageNumber: true,
      pageCount: true,
      sizeBytes: true,
      sheetVersion: true,
      createdAt: true,
    },
  });
  return rows.map((r) => ({ ...r, sizeBytes: Number(r.sizeBytes), createdAt: r.createdAt.toISOString() }));
}

export async function getExportForUser(userId: string, exportId: string) {
  return db().generatedPdf.findFirst({
    where: { id: exportId, userId, chordSheet: { deletedAt: null } },
    select: { id: true, storageKey: true, format: true, kind: true, pageNumber: true, chordSheet: { select: { title: true } } },
  });
}

/** Safe download filename: "Northern Lights - notation.pdf", "… - page 2.png". */
export function exportFileName(title: string, kind: PdfKind, format: "PDF" | "PNG", pageNumber?: number | null): string {
  const base = title.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 80) || "chord-sheet";
  const label = kind === "NOTATION" ? "notation" : kind === "ORIGINAL_IMAGE" ? "original" : "chords";
  const page = format === "PNG" && pageNumber ? ` - page ${pageNumber}` : "";
  return `${base} - ${label}${page}.${format === "PDF" ? "pdf" : "png"}`;
}
