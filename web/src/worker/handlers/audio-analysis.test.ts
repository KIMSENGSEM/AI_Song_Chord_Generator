import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AnalysisResult } from "@/lib/analysis/engine";
import { PermanentJobError, type JobContext } from "@/lib/queue/types";
import { sheetDocumentSchema } from "@/lib/sheet/model";

const mocks = vi.hoisted(() => ({
  db: {} as Record<string, unknown>,
  signedGetUrl: vi.fn(async () => "https://storage.test/signed?x=1"),
  analyze: vi.fn(),
  engineConfigured: true,
}));

vi.mock("@/lib/db", () => ({ db: () => mocks.db }));
vi.mock("@/lib/storage", () => ({ getStorage: () => ({ signedGetUrl: mocks.signedGetUrl }) }));
vi.mock("@/lib/analysis/engine", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/analysis/engine")>();
  return {
    ...actual,
    getEngine: () => {
      if (!mocks.engineConfigured) throw new actual.EngineNotConfiguredError();
      return { id: "http", analyze: mocks.analyze, healthCheck: vi.fn() };
    },
  };
});

import { audioAnalysisHandler, buildChordRows, buildProgressionRows } from "./audio-analysis";

const RESULT: AnalysisResult = {
  engine: "librosa-hmm",
  engineVersion: "1.0.0",
  durationMs: 8000,
  key: { tonic: "D", mode: "minor", confidence: 0.4 },
  bpm: 120,
  timeSignature: "4/4",
  beatsMs: Array.from({ length: 16 }, (_, i) => i * 500),
  downbeatsMs: [0, 2000, 4000, 6000],
  chords: [
    { symbol: "Dm", root: "D", quality: "MINOR", startMs: 0, endMs: 2000, confidence: 0.8 },
    { symbol: "Bb", root: "Bb", quality: "MAJOR", startMs: 2000, endMs: 4000, confidence: 0.7 },
    { symbol: "F/A", root: "F", quality: "MAJOR", bass: "A", startMs: 4000, endMs: 6000, confidence: 0.6 },
    { symbol: "C", root: "C", quality: "MAJOR", startMs: 6000, endMs: 7999.6, confidence: 0.5 },
  ],
  sections: [
    { section: "VERSE", startMs: 0, endMs: 4000 },
    { section: "CHORUS", startMs: 4000, endMs: 8000 },
  ],
};

function ctx(overrides: Partial<JobContext<"AUDIO_ANALYSIS">> = {}): JobContext<"AUDIO_ANALYSIS"> {
  return {
    jobId: "job1",
    userId: "user1",
    payload: { songId: "song1", uploadId: "up1" },
    attempt: 1,
    progress: vi.fn(async () => {}),
    signal: new AbortController().signal,
    ...overrides,
  };
}

let tx: Record<string, Record<string, ReturnType<typeof vi.fn>>>;

beforeEach(() => {
  mocks.engineConfigured = true;
  mocks.analyze.mockReset().mockResolvedValue(RESULT);
  mocks.signedGetUrl.mockClear();
  tx = {
    audioAnalysis: { create: vi.fn(async () => ({ id: "an1" })) },
    detectedChord: { createMany: vi.fn(async () => ({ count: 4 })) },
    chordProgression: { createMany: vi.fn(async () => ({ count: 2 })) },
    chordSheet: { create: vi.fn(async () => ({ id: "sheet1" })) },
    song: { update: vi.fn(async () => ({})) },
    subscription: { updateMany: vi.fn(async () => ({ count: 1 })) },
    processingJob: { update: vi.fn(async () => ({})) },
  };
  mocks.db = {
    song: {
      findFirst: vi.fn(async () => ({ id: "song1", userId: "user1", title: "My Song", artist: null, durationMs: null })),
    },
    songUpload: {
      findFirst: vi.fn(async () => ({ id: "up1", storageKey: "users/user1/audio/song1/up1.mp3", mimeType: "audio/mpeg" })),
    },
    processingJob: { findUnique: vi.fn(async () => ({ result: null })) },
    $transaction: vi.fn(async (fn: (t: typeof tx) => unknown) => fn(tx)),
  };
});

describe("audioAnalysisHandler", () => {
  it("analyzes, persists everything in one transaction and returns ids", async () => {
    const c = ctx();
    const out = await audioAnalysisHandler(c);
    expect(out).toEqual({ analysisId: "an1", chordSheetId: "sheet1" });

    expect(mocks.signedGetUrl).toHaveBeenCalledWith("users/user1/audio/song1/up1.mp3", { expiresIn: 900 });
    expect(mocks.analyze).toHaveBeenCalledWith(
      { audioUrl: "https://storage.test/signed?x=1", mimeType: "audio/mpeg", durationMs: undefined },
      expect.objectContaining({ signal: c.signal }),
    );
    expect(mocks.db.$transaction).toHaveBeenCalledTimes(1);

    expect(tx.audioAnalysis.create.mock.calls[0][0].data).toMatchObject({
      songId: "song1",
      engine: "librosa-hmm",
      keySignature: "D minor",
      keyConfidence: 0.4,
      bpm: 120,
      timeSignature: "4/4",
    });
    const chordRows = tx.detectedChord.createMany.mock.calls[0][0].data;
    expect(chordRows).toHaveLength(4);
    expect(chordRows[2]).toMatchObject({ analysisId: "an1", symbol: "F/A", bass: "A", section: "CHORUS", position: 2 });
    expect(chordRows[3].endMs).toBe(8000);

    const progressions = tx.chordProgression.createMany.mock.calls[0][0].data;
    expect(progressions.map((p: { section: string; chords: string[] }) => [p.section, p.chords])).toEqual([
      ["VERSE", ["Dm", "Bb"]],
      ["CHORUS", ["F/A", "C"]],
    ]);

    const sheetData = tx.chordSheet.create.mock.calls[0][0].data;
    expect(sheetData).toMatchObject({
      userId: "user1",
      songId: "song1",
      analysisId: "an1",
      mode: "CHORD_SHEET",
      source: "AUDIO_ANALYSIS",
      keySignature: "D minor",
      bpm: 120,
      timeSignature: "4/4",
      title: "My Song",
    });
    const sheet = sheetDocumentSchema.parse(sheetData.content);
    expect(sheet.sections.map((s) => s.kind)).toEqual(["VERSE", "CHORUS"]);

    expect(tx.song.update).toHaveBeenCalledWith({ where: { id: "song1" }, data: { durationMs: 8000 } });
    expect(tx.subscription.updateMany).toHaveBeenCalledWith({
      where: { userId: "user1" },
      data: { usedThisPeriod: { increment: 1 } },
    });
    expect(c.progress).toHaveBeenLastCalledWith(100);
  });

  it("fails permanently when no engine is configured", async () => {
    mocks.engineConfigured = false;
    const err = await audioAnalysisHandler(ctx()).catch((e) => e);
    expect(err).toBeInstanceOf(PermanentJobError);
    expect(err.message).toMatch(/no analysis engine is configured/);
  });

  it("refuses songs owned by another user", async () => {
    const err = await audioAnalysisHandler(ctx({ userId: "intruder" })).catch((e) => e);
    expect(err).toBeInstanceOf(PermanentJobError);
    expect(mocks.signedGetUrl).not.toHaveBeenCalled();
    expect(mocks.analyze).not.toHaveBeenCalled();
  });

  it("refuses a missing upload", async () => {
    (mocks.db.songUpload as { findFirst: ReturnType<typeof vi.fn> }).findFirst.mockResolvedValueOnce(null);
    await expect(audioAnalysisHandler(ctx())).rejects.toBeInstanceOf(PermanentJobError);
  });

  it("refuses an upload whose key is outside the user's namespace", async () => {
    (mocks.db.songUpload as { findFirst: ReturnType<typeof vi.fn> }).findFirst.mockResolvedValueOnce({
      id: "up1",
      storageKey: "users/other/audio/song1/up1.mp3",
      mimeType: "audio/mpeg",
    });
    await expect(audioAnalysisHandler(ctx())).rejects.toBeInstanceOf(PermanentJobError);
  });

  it("propagates engine errors without writing anything", async () => {
    mocks.analyze.mockRejectedValueOnce(new PermanentJobError("No musical content was detected in this recording."));
    await expect(audioAnalysisHandler(ctx())).rejects.toThrow(/No musical content/);
    expect(mocks.db.$transaction).not.toHaveBeenCalled();
  });
});

describe("audioAnalysisHandler idempotency", () => {
  it("stores the result on the job row inside the same transaction", async () => {
    await audioAnalysisHandler(ctx());
    expect(tx.processingJob.update).toHaveBeenCalledWith({
      where: { id: expect.any(String) },
      data: { result: { analysisId: "an1", chordSheetId: "sheet1" } },
    });
  });

  it("returns the committed result on retry without analysing or counting usage again", async () => {
    (mocks.db.processingJob as { findUnique: ReturnType<typeof vi.fn> }).findUnique.mockResolvedValueOnce({
      result: { analysisId: "anPrev", chordSheetId: "sheetPrev" },
    });
    await expect(audioAnalysisHandler(ctx())).resolves.toEqual({ analysisId: "anPrev", chordSheetId: "sheetPrev" });
    expect(mocks.analyze).not.toHaveBeenCalled();
    expect(mocks.db.$transaction).not.toHaveBeenCalled();
  });
});

describe("row builders", () => {
  it("numbers repeated section kinds and collapses repeated symbols", () => {
    const rows = buildProgressionRows({
      ...RESULT,
      chords: [
        { symbol: "C", root: "C", quality: "MAJOR", startMs: 0, endMs: 1000 },
        { symbol: "C", root: "C", quality: "MAJOR", startMs: 1000, endMs: 2000 },
        { symbol: "G", root: "G", quality: "MAJOR", startMs: 2000, endMs: 3000 },
      ],
      sections: [
        { section: "VERSE", startMs: 0, endMs: 2000 },
        { section: "VERSE", startMs: 2000, endMs: 4000 },
      ],
    });
    expect(rows.map((r) => [r.ordinal, r.chords])).toEqual([
      [1, ["C"]],
      [2, ["G"]],
    ]);
  });

  it("leaves section null for chords outside every section", () => {
    const rows = buildChordRows({ ...RESULT, sections: [] });
    expect(rows.every((r) => r.section === null)).toBe(true);
    expect(rows.map((r) => r.position)).toEqual([0, 1, 2, 3]);
  });
});
