import { describe, expect, it } from "vitest";
import { createMemoryLimiter, rateLimit } from "./rate-limit";

describe("memory rate limiter (sliding window)", () => {
  it("allows `limit` hits per window, then reports when to retry", () => {
    let t = 1_000_000;
    const check = createMemoryLimiter({ now: () => t });
    for (let i = 0; i < 3; i++) expect(check("k", 3, 60).ok).toBe(true);
    const blocked = check("k", 3, 60);
    expect(blocked).toEqual({ ok: false, retryAfterSec: 60 });
    t += 30_000;
    expect(check("k", 3, 60)).toEqual({ ok: false, retryAfterSec: 30 });
    t += 30_001; // all three hits slid out of the window
    for (let i = 0; i < 3; i++) expect(check("k", 3, 60).ok).toBe(true);
    expect(check("k", 3, 60).ok).toBe(false);
  });

  it("slides instead of resetting at fixed boundaries", () => {
    let t = 0;
    const check = createMemoryLimiter({ now: () => t });
    t = 50_000;
    expect(check("k", 2, 60).ok).toBe(true);
    t = 59_000;
    expect(check("k", 2, 60).ok).toBe(true);
    t = 61_000; // a fixed window would have reset at 60 s
    expect(check("k", 2, 60).ok).toBe(false);
    t = 110_001;
    expect(check("k", 2, 60).ok).toBe(true);
  });

  it("keeps keys independent and bounds memory", () => {
    const check = createMemoryLimiter({ maxKeys: 2 });
    expect(check("a", 1, 60).ok).toBe(true);
    expect(check("b", 1, 60).ok).toBe(true);
    expect(check("a", 1, 60).ok).toBe(false);
    check("c", 1, 60); // over maxKeys: evicts the oldest entry ("a")
    expect(check("b", 1, 60).ok).toBe(false);
    expect(check("a", 1, 60).ok).toBe(true);
  });

  it("rateLimit() works without Redis", async () => {
    const key = `test:${Math.random()}`;
    expect((await rateLimit(key, 1, 60)).ok).toBe(true);
    const r = await rateLimit(key, 1, 60);
    expect(r.ok).toBe(false);
    expect(r.retryAfterSec).toBeGreaterThan(0);
  });
});
