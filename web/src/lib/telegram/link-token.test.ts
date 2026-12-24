import { describe, expect, it } from "vitest";
import { LINK_TOKEN_TTL_SECONDS, linkDeepLink, signLinkToken, verifyLinkToken } from "./link-token";

const SECRET = "a-very-long-auth-secret-for-tests-0123456789";
const USER = "cmabc123def456ghi789jkl0m"; // cuid-shaped
const NOW = new Date("2026-12-24T10:00:00Z");

describe("link token", () => {
  it("round-trips and fits Telegram's 64-char start parameter", () => {
    const token = signLinkToken(USER, SECRET, NOW);
    expect(`link_${token}`.length).toBeLessThanOrEqual(64);
    expect(token).toMatch(/^[A-Za-z0-9_-]+$/);
    const r = verifyLinkToken(token, SECRET, new Date(NOW.getTime() + 60_000));
    expect(r).toMatchObject({ ok: true, userId: USER });
  });

  it("expires after the TTL", () => {
    const token = signLinkToken(USER, SECRET, NOW);
    expect(verifyLinkToken(token, SECRET, new Date(NOW.getTime() + (LINK_TOKEN_TTL_SECONDS - 1) * 1000)).ok).toBe(true);
    expect(verifyLinkToken(token, SECRET, new Date(NOW.getTime() + LINK_TOKEN_TTL_SECONDS * 1000))).toEqual({ ok: false, reason: "expired" });
  });

  it("rejects a token signed with another secret", () => {
    const token = signLinkToken(USER, "another-secret-another-secret-another", NOW);
    expect(verifyLinkToken(token, SECRET, NOW)).toEqual({ ok: false, reason: "bad_signature" });
  });

  it("rejects a token whose user id or expiry was changed", () => {
    const token = signLinkToken(USER, SECRET, NOW);
    const [, exp, ...rest] = token.split("_");
    const sig = rest.join("_");
    expect(verifyLinkToken(`otheruser_${exp}_${sig}`, SECRET, NOW)).toEqual({ ok: false, reason: "bad_signature" });
    const later = (parseInt(exp, 36) + 86400).toString(36);
    expect(verifyLinkToken(`${USER}_${later}_${sig}`, SECRET, NOW)).toEqual({ ok: false, reason: "bad_signature" });
  });

  it("rejects malformed input", () => {
    for (const t of ["", "abc", `${USER}_zz`, `${USER}_abc_short`, "a b_c_d", `${USER}_abc_${"x".repeat(40)}`]) {
      expect(verifyLinkToken(t, SECRET, NOW).ok).toBe(false);
    }
    expect(verifyLinkToken(signLinkToken(USER, SECRET, NOW), "", NOW)).toEqual({ ok: false, reason: "malformed" });
  });

  it("refuses non-alphanumeric user ids when signing", () => {
    expect(() => signLinkToken("bad_id", SECRET, NOW)).toThrow();
  });

  it("builds the bot deep link", () => {
    expect(linkDeepLink("@my_bot", "tok")).toBe("https://t.me/my_bot?start=link_tok");
  });
});
