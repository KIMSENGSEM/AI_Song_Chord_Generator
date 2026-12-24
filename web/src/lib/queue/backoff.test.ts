import { describe, expect, it } from "vitest";
import { BACKOFF_BASE_MS, BACKOFF_MAX_MS, backoffMs, clampProgress, handlerPayload, jobErrorMessage, readMaxAttempts } from "./backoff";

describe("backoff", () => {
  it("doubles per attempt and caps", () => {
    const mid = () => 0.5; // no jitter
    expect(backoffMs(1, mid)).toBe(BACKOFF_BASE_MS);
    expect(backoffMs(2, mid)).toBe(BACKOFF_BASE_MS * 2);
    expect(backoffMs(3, mid)).toBe(BACKOFF_BASE_MS * 4);
    expect(backoffMs(30, mid)).toBe(BACKOFF_MAX_MS);
  });
  it("applies ±20 % jitter, never above the cap", () => {
    expect(backoffMs(1, () => 0)).toBe(BACKOFF_BASE_MS * 0.8);
    expect(backoffMs(1, () => 0.999999)).toBeCloseTo(BACKOFF_BASE_MS * 1.2, -1);
    expect(backoffMs(30, () => 0.999999)).toBe(BACKOFF_MAX_MS);
  });
});

describe("job helpers", () => {
  it("clamps progress", () => {
    expect(clampProgress(-5)).toBe(0);
    expect(clampProgress(42.6)).toBe(43);
    expect(clampProgress(1000)).toBe(100);
    expect(clampProgress(Number.NaN)).toBe(0);
  });
  it("keeps error messages to one bounded line", () => {
    expect(jobErrorMessage(new Error("boom\n    at x.ts:1"))).toBe("boom");
    expect(jobErrorMessage("x".repeat(900))).toHaveLength(500);
    expect(jobErrorMessage({})).toBe("Unknown error");
  });
  it("reads and strips the reserved max-attempts key", () => {
    expect(readMaxAttempts({ songId: "s" })).toBe(3);
    expect(readMaxAttempts({ songId: "s", __maxAttempts: 5 })).toBe(5);
    expect(readMaxAttempts({ __maxAttempts: 0 })).toBe(3);
    expect(handlerPayload({ songId: "s", __maxAttempts: 5 })).toEqual({ songId: "s" });
  });
});
