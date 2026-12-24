import { beforeEach, describe, expect, it, vi } from "vitest";
import { isValidWebhookSecret } from "@/lib/telegram/webhook-auth";

const after = vi.fn();
const cfg = { current: null as null | { webhookSecret?: string } };

vi.mock("server-only", () => ({}));
vi.mock("next/server", async (orig) => ({ ...(await orig<typeof import("next/server")>()), after: (fn: () => unknown) => after(fn) }));
vi.mock("@/lib/telegram/config", () => ({ telegramConfig: () => cfg.current }));
vi.mock("@/lib/telegram/server", () => ({ handleTelegramUpdate: vi.fn() }));

const { POST } = await import("./route");

const SECRET = "s3cret_token-value-0123456789";
const update = { update_id: 1, message: { message_id: 1, date: 0, chat: { id: 1, type: "private" }, text: "/start" } };

function req(body: unknown, secret?: string) {
  return new Request("http://localhost/api/telegram/webhook", {
    method: "POST",
    headers: { "content-type": "application/json", ...(secret ? { "x-telegram-bot-api-secret-token": secret } : {}) },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

describe("isValidWebhookSecret", () => {
  it("accepts only the exact secret", () => {
    expect(isValidWebhookSecret(SECRET, SECRET)).toBe(true);
    expect(isValidWebhookSecret(`${SECRET}x`, SECRET)).toBe(false);
    expect(isValidWebhookSecret(SECRET.slice(0, -1), SECRET)).toBe(false);
    expect(isValidWebhookSecret("", SECRET)).toBe(false);
    expect(isValidWebhookSecret(null, SECRET)).toBe(false);
  });
  it("never accepts when no secret is configured", () => {
    expect(isValidWebhookSecret("", "")).toBe(false);
    expect(isValidWebhookSecret("x", undefined)).toBe(false);
  });
});

describe("POST /api/telegram/webhook", () => {
  beforeEach(() => {
    after.mockReset();
    cfg.current = { webhookSecret: SECRET };
  });

  it("returns 401 without the secret header and does not process the update", async () => {
    const res = await POST(req(update));
    expect(res.status).toBe(401);
    expect(after).not.toHaveBeenCalled();
  });

  it("returns 401 with a wrong secret", async () => {
    expect((await POST(req(update, "wrong-secret-wrong-secret"))).status).toBe(401);
    expect(after).not.toHaveBeenCalled();
  });

  it("accepts a valid update and defers processing with after()", async () => {
    const res = await POST(req(update, SECRET));
    expect(res.status).toBe(200);
    expect(after).toHaveBeenCalledOnce();
  });

  it("rejects bodies that are not updates", async () => {
    expect((await POST(req("{not json", SECRET))).status).toBe(400);
    expect((await POST(req({ hello: 1 }, SECRET))).status).toBe(400);
  });

  it("is disabled when no webhook secret is configured", async () => {
    cfg.current = {};
    expect((await POST(req(update, SECRET))).status).toBe(503);
    cfg.current = null;
    expect((await POST(req(update, SECRET))).status).toBe(404);
  });
});
