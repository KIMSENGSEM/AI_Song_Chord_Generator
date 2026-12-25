/**
 * AUDIO_ANALYSIS job (Analysis team).
 *
 * song + upload (owned by the job's user) → short-lived signed URL → ChordAnalysisEngine →
 * ONE transaction: audio_analysis, detected_chords, chord_progressions, chord_sheets (CHORD_SHEET /
 * AUDIO_ANALYSIS, content = analysisToSheet), songs.duration_ms, subscriptions.used_this_period += 1.
 */
import type { Prisma } from "@/generated/prisma/client";
import type { AnalysisResult, SongSection } from "@/lib/analysis/engine";
import { EngineNotConfiguredError, getEngine } from "@/lib/analysis/engine";
import { ensureEnginesRegistered } from "@/lib/analysis/http-engine";
import type { MelodyQuality } from "@/lib/analysis/melody-quantize";
import { analysisToSheet } from "@/lib/analysis/to-sheet";
import { db } from "@/lib/db";
import { logger } from "@/lib/logger";
import { PermanentJobError, type JobHandler } from "@/lib/queue/types";
import { getStorage } from "@/lib/storage";

/** Signed URL lifetime handed to the engine (it downloads immediately). */
const SIGNED_URL_TTL_S = 900;

export interface DetectedChordRow {
  position: number;
  symbol: string;
  root: string;
  quality: AnalysisResult["chords"][number]["quality"];
  bass: string | null;
  startMs: number;
  endMs: number;
  confidence: number | null;
  section: SongSection | null;
}

export interface ProgressionRow {
  section: SongSection;
  ordinal: number;
  startMs: number;
  endMs: number;
  chords: string[];
}

/** Section whose range contains the chord's start (the first one starting after it, if in a gap). */
function sectionAt(result: AnalysisResult, ms: number): SongSection | null {
  const s = result.sections.find((x) => ms >= x.startMs && ms < x.endMs);
  return s ? s.section : null;
}

/** Pure: detected_chords rows in time order (positions 0..n-1), times rounded to ints. */
export function buildChordRows(result: AnalysisResult): DetectedChordRow[] {
  return [...result.chords]
    .sort((a, b) => a.startMs - b.startMs)
    .map((c, i) => ({
      position: i,
      symbol: c.symbol,
      root: c.root,
      quality: c.quality,
      bass: c.bass ?? null,
      startMs: Math.round(c.startMs),
      endMs: Math.round(c.endMs),
      confidence: c.confidence ?? null,
      section: sectionAt(result, c.startMs),
    }));
}

/**
 * Pure: one chord_progressions row per analysis section, in order. `ordinal` counts occurrences of
 * the same section kind (Verse 1, Verse 2…). `chords` = symbols starting inside the section, with
 * consecutive repeats collapsed.
 */
export function buildProgressionRows(result: AnalysisResult): ProgressionRow[] {
  const counts = new Map<SongSection, number>();
  const chords = [...result.chords].sort((a, b) => a.startMs - b.startMs);
  return [...result.sections]
    .sort((a, b) => a.startMs - b.startMs)
    .map((s) => {
      const ordinal = (counts.get(s.section) ?? 0) + 1;
      counts.set(s.section, ordinal);
      const symbols: string[] = [];
      for (const c of chords) {
        if (c.startMs >= s.startMs && c.startMs < s.endMs && symbols[symbols.length - 1] !== c.symbol) symbols.push(c.symbol);
      }
      return { section: s.section, ordinal, startMs: Math.round(s.startMs), endMs: Math.round(s.endMs), chords: symbols };
    });
}

export const keySignatureText = (key: AnalysisResult["key"]) => (key ? `${key.tonic} ${key.mode}` : null);

/** Result of an earlier attempt whose transaction committed (stored on the job row in that transaction). */
function committedResult(value: unknown): { analysisId: string; chordSheetId: string } | null {
  const r = value as { analysisId?: unknown; chordSheetId?: unknown } | null;
  return r && typeof r.analysisId === "string" && typeof r.chordSheetId === "string"
    ? { analysisId: r.analysisId, chordSheetId: r.chordSheetId }
    : null;
}

export const audioAnalysisHandler: JobHandler<"AUDIO_ANALYSIS"> = async (ctx) => {
  const { songId, uploadId } = ctx.payload;

  // Idempotency: if a previous attempt committed its results but the job was not marked COMPLETED
  // (worker crash, timeout after commit), return that result instead of analysing again — no duplicate
  // analysis/sheet and no double-counted usage.
  const previous = await db().processingJob.findUnique({ where: { id: ctx.jobId }, select: { result: true } });
  const done = committedResult(previous?.result);
  if (done) return done;

  ensureEnginesRegistered();
  let engine;
  try {
    engine = getEngine();
  } catch (err) {
    if (err instanceof EngineNotConfiguredError) {
      throw new PermanentJobError("Chord analysis is not available: no analysis engine is configured (ANALYSIS_ENGINE_URL).");
    }
    throw err;
  }

  const song = await db().song.findFirst({
    where: { id: songId, deletedAt: null },
    select: { id: true, userId: true, title: true, artist: true, durationMs: true },
  });
  if (!song || song.userId !== ctx.userId) throw new PermanentJobError("Song not found.");
  const upload = await db().songUpload.findFirst({
    where: { id: uploadId, songId: song.id },
    select: { id: true, storageKey: true, mimeType: true },
  });
  if (!upload) throw new PermanentJobError("Audio upload not found.");
  // Defence in depth: keys are namespaced by owner (see storageKeys).
  if (!upload.storageKey.startsWith(`users/${ctx.userId}/`)) throw new PermanentJobError("Audio upload not found.");
  await ctx.progress(5);

  const audioUrl = await getStorage().signedGetUrl(upload.storageKey, { expiresIn: SIGNED_URL_TTL_S });
  await ctx.progress(10);

  const started = Date.now();
  const result = await engine.analyze(
    { audioUrl, mimeType: upload.mimeType, durationMs: song.durationMs ?? undefined },
    { signal: ctx.signal, onProgress: (pct) => void ctx.progress(10 + Math.round(pct * 0.8)) },
  );
  logger.info("analysis.engine_done", {
    jobId: ctx.jobId,
    engine: engine.id,
    ms: Date.now() - started,
    chords: result.chords.length,
    sections: result.sections.length,
    melodyNotes: result.melody?.length ?? 0,
  });
  if (ctx.signal.aborted) throw ctx.signal.reason ?? new Error("aborted");
  await ctx.progress(90);

  // Melody verdict (readable lead sheet or none): logged, and kept next to the engine result in
  // raw_result (free JSON) so an omitted melody can be explained later.
  let melodyQuality: MelodyQuality | undefined;
  const sheet = analysisToSheet(
    result,
    { title: song.title, artist: song.artist ?? undefined },
    { onMelody: (q) => (melodyQuality = q) },
  );
  if (melodyQuality) {
    const q = melodyQuality;
    logger.info(q.ok ? "analysis.melody_kept" : "analysis.melody_omitted", {
      jobId: ctx.jobId,
      reason: q.reason,
      score: Math.round(q.score * 100) / 100,
      events: q.events,
      barsWithMelody: q.barsWithMelody,
      gatedBars: q.gatedBars,
    });
  }
  const chordRows = buildChordRows(result);
  const progressionRows = buildProgressionRows(result);
  const keySignature = keySignatureText(result.key);
  const durationMs = result.durationMs !== undefined ? Math.round(result.durationMs) : undefined;

  const { analysisId, chordSheetId } = await db().$transaction(async (tx) => {
    const analysis = await tx.audioAnalysis.create({
      data: {
        songId: song.id,
        engine: result.engine,
        engineVersion: result.engineVersion,
        keySignature,
        keyConfidence: result.key?.confidence ?? null,
        bpm: result.bpm ?? null,
        timeSignature: result.timeSignature ?? null,
        rawResult: (melodyQuality ? { ...result, melodyQuality } : result) as unknown as Prisma.InputJsonValue,
      },
      select: { id: true },
    });
    if (chordRows.length) {
      await tx.detectedChord.createMany({ data: chordRows.map((r) => ({ ...r, analysisId: analysis.id })) });
    }
    if (progressionRows.length) {
      await tx.chordProgression.createMany({ data: progressionRows.map((r) => ({ ...r, analysisId: analysis.id })) });
    }
    const chordSheet = await tx.chordSheet.create({
      data: {
        userId: ctx.userId,
        songId: song.id,
        analysisId: analysis.id,
        title: sheet.title,
        artist: sheet.artist ?? null,
        mode: "CHORD_SHEET",
        source: "AUDIO_ANALYSIS",
        keySignature,
        bpm: sheet.bpm ?? null,
        timeSignature: `${sheet.timeSignature.beats}/${sheet.timeSignature.beatUnit}`,
        orientation: sheet.layout.orientation,
        content: sheet as unknown as Prisma.InputJsonValue,
      },
      select: { id: true },
    });
    if (durationMs !== undefined && durationMs > 0) {
      await tx.song.update({ where: { id: song.id }, data: { durationMs } });
    }
    // A user without a subscription row is on the implicit free plan: nothing to increment.
    await tx.subscription.updateMany({ where: { userId: ctx.userId }, data: { usedThisPeriod: { increment: 1 } } });
    const out = { analysisId: analysis.id, chordSheetId: chordSheet.id };
    // Committed together with the results: a retry of this job sees it and returns early (see above).
    await tx.processingJob.update({ where: { id: ctx.jobId }, data: { result: out } });
    return out;
  });

  await ctx.progress(100);
  return { analysisId, chordSheetId };
};
