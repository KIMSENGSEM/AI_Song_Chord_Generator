import { describe, expect, it } from "vitest";
import { nextPeriodEnd } from "./quota-period";

describe("nextPeriodEnd", () => {
  it("is the first of the next month (UTC)", () => {
    expect(nextPeriodEnd(new Date("2026-12-24T10:00:00Z")).toISOString()).toBe("2027-01-01T00:00:00.000Z");
    expect(nextPeriodEnd(new Date("2026-01-31T23:59:59Z")).toISOString()).toBe("2026-02-01T00:00:00.000Z");
  });
});
