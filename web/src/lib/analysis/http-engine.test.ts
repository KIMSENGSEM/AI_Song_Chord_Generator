import { afterEach, describe, expect, it, vi } from "vitest";
import { PermanentJobError } from "@/lib/queue/types";
import { EngineNotConfiguredError, getEngine } from "./engine";
import { createHttpEngineFromEnv, ensureEnginesRegistered, HttpChordAnalysisEngine, MAX_MELODY_EVENTS, sanitizeMelody } from "./http-engine";

const okBody = {
  engine: "librosa-hmm",
  engineVersion: "1.0.0",
  durationMs: 10000,
  key: { tonic: "D", mode: "minor", confidence: 0.4 },
  bpm: 96,
  timeSignature: "4/4",
  beatsMs: [0, 625, 1250],
  downbeatsMs: [0],
  chords: [
    { symbol: "Dm", root: "D", quality: "MINOR", startMs: 0, endMs: 2500, confidence: 0.75 },
    { symbol: "C/E", root: "C", quality: "MAJOR", bass: "E", startMs: 2500, endMs: 5000, confidence: 0.6 },
  ],
  sections: [{ section: "VERSE", startMs: 0, endMs: 10000 }],
};

function json(status: number, body: unknown) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

function engineWith(fetchImpl: typeof fetch, timeoutMs?: number) {
  return new HttpChordAnalysisEngine({ baseUrl: "http://engine.test/", token: "secret", fetch: fetchImpl, timeoutMs });
}

const input = { audioUrl: "https://storage.test/a.mp3?sig=1", mimeType: "audio/mpeg", durationMs: 10000 };

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("HttpChordAnalysisEngine.analyze", () => {
  it("posts the contract request and returns the validated result", async () => {
    const fetchMock = vi.fn(async () => json(200, okBody));
    const progress: number[] = [];
    const result = await engineWith(fetchMock as unknown as typeof fetch).analyze(input, { onProgress: (p) => progress.push(p) });

    expect(result.chords).toHaveLength(2);
    expect(result.chords[1].bass).toBe("E");
    expect(result.key).toEqual({ tonic: "D", mode: "minor", confidence: 0.4 });
    expect(progress).toEqual([5, 95]);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("http://engine.test/v1/analyze");
    expect(init.method).toBe("POST");
    expect((init.headers as Record<string, string>).authorization).toBe("Bearer secret");
    expect(JSON.parse(init.body as string)).toEqual({
      audio_url: input.audioUrl,
      mime_type: "audio/mpeg",
      duration_ms: 10000,
    });
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it("maps null optional fields (Python None) to undefined", async () => {
    const result = await engineWith((async () => json(200, { ...okBody, bpm: null, key: null })) as typeof fetch).analyze(input);
    expect(result.bpm).toBeUndefined();
    expect(result.key).toBeUndefined();
  });

  it("parses melody events and leaves old responses without melody untouched", async () => {
    const melody = [
      { startMs: 0, endMs: 400, midi: 74, confidence: 0.9 },
      { startMs: 400, endMs: 900, midi: 72 },
    ];
    const withMelody = await engineWith((async () => json(200, { ...okBody, melody })) as typeof fetch).analyze(input);
    expect(withMelody.melody).toEqual(melody);
    const without = await engineWith((async () => json(200, okBody)) as typeof fetch).analyze(input);
    expect(without.melody).toBeUndefined();
    expect(without.chords).toHaveLength(2);
  });

  it("a malformed melody never fails the analysis", async () => {
    const bad = await engineWith((async () => json(200, { ...okBody, melody: "nope" })) as typeof fetch).analyze(input);
    expect(bad.melody).toBeUndefined();
    const mixed = await engineWith(
      (async () => json(200, { ...okBody, melody: [{ startMs: 0, endMs: 100, midi: "C4" }, null, { startMs: 5, endMs: 300, midi: 60.4 }] })) as typeof fetch,
    ).analyze(input);
    expect(mixed.melody).toEqual([{ startMs: 5, endMs: 300, midi: 60 }]);
  });

  it.each([
    [400, "unsupported_audio", /could not be decoded/],
    [401, "unauthorized", /credentials/],
    [413, "too_large", /too large/],
    [422, "no_musical_content", /No musical content/],
  ])("HTTP %i is a PermanentJobError", async (status, code, message) => {
    const engine = engineWith((async () => json(status, { error: code })) as typeof fetch);
    const err = await engine.analyze(input).catch((e) => e);
    expect(err).toBeInstanceOf(PermanentJobError);
    expect(err.message).toMatch(message);
  });

  it.each([500, 502, 503])("HTTP %i is retryable (plain Error)", async (status) => {
    const engine = engineWith((async () => json(status, { error: "internal" })) as typeof fetch);
    const err = await engine.analyze(input).catch((e) => e);
    expect(err).toBeInstanceOf(Error);
    expect(err).not.toBeInstanceOf(PermanentJobError);
    expect(err.message).toContain(String(status));
  });

  it("network failures are retryable", async () => {
    const engine = engineWith((async () => {
      throw new TypeError("fetch failed");
    }) as typeof fetch);
    const err = await engine.analyze(input).catch((e) => e);
    expect(err).not.toBeInstanceOf(PermanentJobError);
    expect(err.message).toMatch(/unreachable/);
  });

  it("rejects responses that violate the contract", async () => {
    const bad = { ...okBody, chords: [{ ...okBody.chords[0], quality: "WEIRD" }] };
    const err = await engineWith((async () => json(200, bad)) as typeof fetch).analyze(input).catch((e) => e);
    expect(err).toBeInstanceOf(PermanentJobError);
    expect(err.message).toMatch(/contract/);
  });

  it("rejects chords whose end is before their start", async () => {
    const bad = { ...okBody, chords: [{ ...okBody.chords[0], startMs: 100, endMs: 50 }] };
    const err = await engineWith((async () => json(200, bad)) as typeof fetch).analyze(input).catch((e) => e);
    expect(err).toBeInstanceOf(PermanentJobError);
  });

  function hangingFetch(): typeof fetch {
    return ((_url: string, init: RequestInit) =>
      new Promise((_resolve, reject) => {
        init.signal?.addEventListener("abort", () => reject(init.signal?.reason));
      })) as unknown as typeof fetch;
  }

  it("times out and reports a retryable error", async () => {
    const err = await engineWith(hangingFetch(), 20).analyze(input).catch((e) => e);
    expect(err).not.toBeInstanceOf(PermanentJobError);
    expect(err.message).toMatch(/timed out/);
  });

  it("honours the caller's AbortSignal", async () => {
    const ac = new AbortController();
    const p = engineWith(hangingFetch()).analyze(input, { signal: ac.signal }).catch((e) => e);
    ac.abort(new Error("shutdown"));
    const err = await p;
    expect(err.message).toBe("shutdown");
  });
});

describe("healthCheck", () => {
  it("reports ok with version", async () => {
    const engine = engineWith((async () => json(200, { ok: true, engine: "librosa-hmm", version: "1.0.0" })) as typeof fetch);
    expect(await engine.healthCheck()).toEqual({ ok: true, version: "1.0.0", detail: "librosa-hmm" });
  });

  it("reports failures without throwing", async () => {
    expect(await engineWith((async () => json(401, { error: "unauthorized" })) as typeof fetch).healthCheck()).toEqual({
      ok: false,
      detail: "HTTP 401",
    });
    const down = engineWith((async () => {
      throw new Error("ECONNREFUSED");
    }) as typeof fetch);
    expect(await down.healthCheck()).toEqual({ ok: false, detail: "ECONNREFUSED" });
  });
});

describe("registration", () => {
  it("returns null without ANALYSIS_ENGINE_URL", () => {
    expect(createHttpEngineFromEnv({})).toBeNull();
  });

  it("getEngine() fails loudly when no URL is configured and works once it is", () => {
    ensureEnginesRegistered();
    ensureEnginesRegistered(); // idempotent
    vi.stubEnv("ANALYSIS_ENGINE_URL", "");
    expect(() => getEngine()).toThrow(EngineNotConfiguredError);
    vi.stubEnv("ANALYSIS_ENGINE_URL", "http://localhost:8001");
    vi.stubEnv("ANALYSIS_ENGINE_TOKEN", "t");
    expect(getEngine()).toBeInstanceOf(HttpChordAnalysisEngine);
  });
});

describe("sanitizeMelody", () => {
  it("drops invalid events, clamps confidence, sorts and removes overlaps", () => {
    expect(
      sanitizeMelody([
        { startMs: 1000, endMs: 1500, midi: 67, confidence: 1.7 },
        { startMs: 0, endMs: 600, midi: 62 },
        { startMs: 500, endMs: 900, midi: 64 }, // overlaps the previous one → previous trimmed
        { startMs: 500, endMs: 700, midi: 65 }, // same onset → dropped
        { startMs: 2000, endMs: 2000, midi: 60 }, // zero length
        { startMs: -5, endMs: 10, midi: 60 }, // negative time
        { startMs: 3000, endMs: 3100, midi: 200 }, // not MIDI
        { startMs: Number.NaN, endMs: 3100, midi: 60 },
        { startMs: 4000, endMs: 4100, midi: 60, confidence: null },
      ]),
    ).toEqual([
      { startMs: 0, endMs: 500, midi: 62 },
      { startMs: 500, endMs: 900, midi: 64 },
      { startMs: 1000, endMs: 1500, midi: 67, confidence: 1 },
      { startMs: 4000, endMs: 4100, midi: 60 },
    ]);
  });

  it("caps the number of events", () => {
    const many = Array.from({ length: MAX_MELODY_EVENTS + 500 }, (_, i) => ({ startMs: i * 10, endMs: i * 10 + 5, midi: 60 }));
    expect(sanitizeMelody(many)).toHaveLength(MAX_MELODY_EVENTS);
  });

  it("returns undefined for non-arrays", () => {
    expect(sanitizeMelody(undefined)).toBeUndefined();
    expect(sanitizeMelody({})).toBeUndefined();
  });
});
