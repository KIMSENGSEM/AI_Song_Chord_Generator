import { createHash, createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { verifyTelegramInitData, verifyTelegramLogin } from "./telegram";

const BOT_TOKEN = "123456:TEST-token-not-real";
const NOW = new Date("2026-12-23T10:00:00Z");
const nowSec = Math.floor(NOW.getTime() / 1000);

function dcs(fields: Record<string, string>) {
  return Object.keys(fields).sort().map((k) => `${k}=${fields[k]}`).join("\n");
}
function signLogin(fields: Record<string, string>, token = BOT_TOKEN) {
  const secret = createHash("sha256").update(token).digest();
  return { ...fields, hash: createHmac("sha256", secret).update(dcs(fields)).digest("hex") };
}
function signInitData(fields: Record<string, string>, token = BOT_TOKEN) {
  const secret = createHmac("sha256", "WebAppData").update(token).digest();
  const hash = createHmac("sha256", secret).update(dcs(fields)).digest("hex");
  return new URLSearchParams({ ...fields, hash }).toString();
}

const loginFields = { id: "42", first_name: "Ada", username: "ada", auth_date: String(nowSec - 30) };

describe("verifyTelegramLogin", () => {
  it("accepts a correctly signed, fresh payload", () => {
    const r = verifyTelegramLogin(signLogin(loginFields), { botToken: BOT_TOKEN, now: NOW });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.user).toMatchObject({ id: 42, first_name: "Ada", username: "ada" });
  });

  it("rejects a tampered field", () => {
    const signed = signLogin(loginFields);
    const r = verifyTelegramLogin({ ...signed, id: "43" }, { botToken: BOT_TOKEN, now: NOW });
    expect(r).toEqual({ ok: false, reason: "bad_hash" });
  });

  it("rejects a payload signed with another bot token", () => {
    const r = verifyTelegramLogin(signLogin(loginFields, "999:other"), { botToken: BOT_TOKEN, now: NOW });
    expect(r).toEqual({ ok: false, reason: "bad_hash" });
  });

  it("rejects a missing hash", () => {
    expect(verifyTelegramLogin(loginFields, { botToken: BOT_TOKEN, now: NOW })).toEqual({ ok: false, reason: "missing_hash" });
  });

  it("rejects a malformed hash without throwing", () => {
    const r = verifyTelegramLogin({ ...loginFields, hash: "zz" }, { botToken: BOT_TOKEN, now: NOW });
    expect(r).toEqual({ ok: false, reason: "bad_hash" });
  });

  it("rejects an expired auth_date (replay protection)", () => {
    const old = signLogin({ ...loginFields, auth_date: String(nowSec - 2 * 86400) });
    expect(verifyTelegramLogin(old, { botToken: BOT_TOKEN, now: NOW })).toEqual({ ok: false, reason: "expired" });
  });

  it("rejects an auth_date in the future", () => {
    const future = signLogin({ ...loginFields, auth_date: String(nowSec + 3600) });
    expect(verifyTelegramLogin(future, { botToken: BOT_TOKEN, now: NOW })).toEqual({ ok: false, reason: "future_date" });
  });
});

describe("verifyTelegramInitData", () => {
  const user = JSON.stringify({ id: 7, first_name: "Lin", username: "lin" });
  const fields = { query_id: "AAE", user, auth_date: String(nowSec - 10) };

  it("accepts valid Mini App initData", () => {
    const r = verifyTelegramInitData(signInitData(fields), { botToken: BOT_TOKEN, now: NOW });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.user.id).toBe(7);
  });

  it("does not accept a Login-Widget-style signature for initData", () => {
    const loginSigned = signLogin(fields);
    const r = verifyTelegramInitData(new URLSearchParams(loginSigned).toString(), { botToken: BOT_TOKEN, now: NOW });
    expect(r).toEqual({ ok: false, reason: "bad_hash" });
  });

  it("rejects tampered user JSON", () => {
    const qs = new URLSearchParams(signInitData(fields));
    qs.set("user", JSON.stringify({ id: 8, first_name: "Eve" }));
    expect(verifyTelegramInitData(qs.toString(), { botToken: BOT_TOKEN, now: NOW })).toEqual({ ok: false, reason: "bad_hash" });
  });
});
