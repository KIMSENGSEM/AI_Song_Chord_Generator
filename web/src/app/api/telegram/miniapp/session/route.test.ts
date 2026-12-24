import { createHmac } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";

const TOKEN = "123456:TEST-bot-token";
const signIn = vi.fn();

vi.mock("server-only", () => ({}));
vi.mock("@/auth", () => ({ signIn: (...a: unknown[]) => signIn(...a) }));
vi.mock("@/lib/rate-limit", () => ({ rateLimit: async () => ({ ok: true, retryAfterSec: 0 }) }));
vi.mock("@/lib/telegram/config", () => ({ telegramConfig: () => ({ token: TOKEN }) }));
vi.mock("next/headers", () => ({ cookies: async () => ({ getAll: () => [], set: vi.fn() }) }));

const { POST } = await import("./route");

/** Sign initData exactly like Telegram does for Mini Apps. */
function initData(fields: Record<string, string>, botToken = TOKEN) {
  const check = Object.keys(fields)
    .sort()
    .map((k) => `${k}=${fields[k]}`)
    .join("\n");
  const secret = createHmac("sha256", "WebAppData").update(botToken).digest();
  const hash = createHmac("sha256", secret).update(check).digest("hex");
  return new URLSearchParams({ ...fields, hash }).toString();
}

const user = JSON.stringify({ id: 555, first_name: "Ana", username: "ana" });
const now = () => String(Math.floor(Date.now() / 1000));

function post(body: unknown) {
  return POST(new Request("http://localhost/api/telegram/miniapp/session", { method: "POST", body: JSON.stringify(body) }));
}

describe("POST /api/telegram/miniapp/session", () => {
  beforeEach(() => signIn.mockReset());

  it("signs in with valid, fresh initData", async () => {
    const data = initData({ auth_date: now(), query_id: "q1", user });
    const res = await post({ initData: data });
    expect(res.status).toBe(200);
    expect(signIn).toHaveBeenCalledWith("telegram-miniapp", { initData: data, redirect: false });
  });

  it("rejects a tampered payload", async () => {
    const data = initData({ auth_date: now(), user }).replace("Ana", "Eve");
    const res = await post({ initData: data });
    expect(res.status).toBe(401);
    expect((await res.json()).error.code).toBe("init_data_bad_hash");
    expect(signIn).not.toHaveBeenCalled();
  });

  it("rejects initData signed for another bot", async () => {
    const res = await post({ initData: initData({ auth_date: now(), user }, "999:OTHER") });
    expect(res.status).toBe(401);
    expect(signIn).not.toHaveBeenCalled();
  });

  it("rejects initData older than one hour", async () => {
    const old = String(Math.floor(Date.now() / 1000) - 2 * 60 * 60);
    const res = await post({ initData: initData({ auth_date: old, user }) });
    expect(res.status).toBe(401);
    expect((await res.json()).error.code).toBe("init_data_expired");
    expect(signIn).not.toHaveBeenCalled();
  });

  it("rejects missing or unsigned initData", async () => {
    expect((await post({})).status).toBe(400);
    expect((await post({ initData: `auth_date=${now()}&user=${encodeURIComponent(user)}` })).status).toBe(401);
  });

  it("returns 401 when the auth provider refuses", async () => {
    signIn.mockRejectedValueOnce(Object.assign(new Error("CredentialsSignin"), { name: "CredentialsSignin" }));
    const res = await post({ initData: initData({ auth_date: now(), user }) });
    expect(res.status).toBe(401);
  });
});
