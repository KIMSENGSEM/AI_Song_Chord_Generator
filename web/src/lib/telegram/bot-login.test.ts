import { describe, expect, it, vi } from "vitest";
import { createBot, type BotDeps } from "./bot";
import {
  BOT_LOGIN_CALLBACK_RE,
  botLoginDeepLink,
  hashSecret,
  isWellFormedSecret,
  newSecret,
  readCookie,
  statusOf,
  type BotLoginProfile,
  type BotLoginRepo,
} from "./bot-login";
import { BOT_INFO, FakeRepo, FakeStorage, callbackUpdate, recordApi, textUpdate, type ApiCall } from "./testing/fakes";

/** In-memory BotLoginRepo with the same rules as the Prisma implementation. */
class FakeLoginRepo implements BotLoginRepo {
  rows: { id: string; startToken: string; telegramId: bigint | null; profile: BotLoginProfile | null; confirmed: boolean; consumed: boolean; expiresAt: Date }[] = [];
  add(startToken: string, expiresAt = new Date(Date.now() + 60_000)) {
    const id = `req${this.rows.length}aaaaaaaaaaaaaaaaaaaa`;
    this.rows.push({ id, startToken, telegramId: null, profile: null, confirmed: false, consumed: false, expiresAt });
    return id;
  }
  async claim(startToken: string, telegramId: bigint, now = new Date()) {
    const r = this.rows.find((x) => x.startToken === startToken);
    if (!r || r.consumed || r.confirmed || r.expiresAt <= now || (r.telegramId !== null && r.telegramId !== telegramId)) return null;
    r.telegramId = telegramId;
    return { id: r.id };
  }
  async confirm(id: string, from: BotLoginProfile, now = new Date()) {
    const r = this.rows.find((x) => x.id === id);
    if (!r || r.telegramId !== BigInt(from.id) || r.confirmed || r.consumed || r.expiresAt <= now) return false;
    r.confirmed = true;
    r.profile = from;
    return true;
  }
  async cancel(id: string, telegramId: bigint) {
    const r = this.rows.find((x) => x.id === id && x.telegramId === telegramId);
    if (r) r.consumed = true;
  }
}

function setup() {
  const loginRepo = new FakeLoginRepo();
  const bot = createBot({
    token: "123:TEST",
    apiRoot: "http://fake.invalid",
    appUrl: "https://chords.example",
    linkSecret: "auth-secret-for-bot-tests-0123456789abcdef",
    repo: new FakeRepo(),
    loginRepo,
    storage: new FakeStorage(),
    enqueue: vi.fn() as unknown as BotDeps["enqueue"],
    rateLimit: vi.fn(async () => ({ ok: true, retryAfterSec: 0 })),
    downloadFile: vi.fn(),
    maxUploadBytes: 1,
    botInfo: BOT_INFO,
  });
  return { bot, loginRepo, calls: recordApi(bot.api) };
}

const texts = (calls: ApiCall[]) => calls.filter((c) => c.method === "sendMessage" || c.method === "editMessageText").map((c) => String(c.payload.text));
const OTHER = { id: 777, is_bot: false, first_name: "Mallory", username: "mallory" };

describe("bot-confirmed website sign-in", () => {
  it("asks for confirmation with Confirm/Cancel buttons, then confirms", async () => {
    const t = setup();
    const token = newSecret();
    const id = t.loginRepo.add(token);
    await t.bot.handleUpdate(textUpdate(`/start login_${token}`));
    const prompt = t.calls.find((c) => c.method === "sendMessage");
    expect(String(prompt!.payload.text)).toContain("Sign in to AI Song Chord Generator?");
    expect(JSON.stringify(prompt!.payload.reply_markup)).toContain(`tgl:ok:${id}`);

    await t.bot.handleUpdate(callbackUpdate(`tgl:ok:${id}`));
    expect(t.loginRepo.rows[0]).toMatchObject({ confirmed: true, profile: expect.objectContaining({ id: 555 }) });
    expect(texts(t.calls).at(-1)).toContain("signed in");
  });

  it("rejects unknown, expired or already-used links", async () => {
    const t = setup();
    const expired = newSecret();
    t.loginRepo.add(expired, new Date(Date.now() - 1000));
    await t.bot.handleUpdate(textUpdate(`/start login_${expired}`));
    await t.bot.handleUpdate(textUpdate(`/start login_${newSecret()}`));
    expect(texts(t.calls)).toHaveLength(2);
    for (const text of texts(t.calls)) expect(text).toContain("expired or was already used");
  });

  it("does not let another Telegram user confirm someone else's request", async () => {
    const t = setup();
    const token = newSecret();
    const id = t.loginRepo.add(token);
    await t.bot.handleUpdate(textUpdate(`/start login_${token}`));
    await t.bot.handleUpdate(callbackUpdate(`tgl:ok:${id}`, OTHER));
    expect(t.loginRepo.rows[0].confirmed).toBe(false);
    // And a second user cannot claim a link someone already opened.
    await t.bot.handleUpdate(textUpdate(`/start login_${token}`, OTHER));
    expect(texts(t.calls).at(-1)).toContain("expired or was already used");
  });

  it("cancels on Cancel", async () => {
    const t = setup();
    const token = newSecret();
    const id = t.loginRepo.add(token);
    await t.bot.handleUpdate(textUpdate(`/start login_${token}`));
    await t.bot.handleUpdate(callbackUpdate(`tgl:no:${id}`));
    expect(t.loginRepo.rows[0]).toMatchObject({ consumed: true, confirmed: false });
    expect(texts(t.calls).at(-1)).toContain("cancelled");
  });
});

describe("bot-login helpers", () => {
  it("makes secrets that fit Telegram's 64-char start parameter", () => {
    const s = newSecret();
    expect(isWellFormedSecret(s)).toBe(true);
    expect(`login_${s}`.length).toBeLessThanOrEqual(64);
    expect(isWellFormedSecret("short")).toBe(false);
    expect(isWellFormedSecret(undefined)).toBe(false);
    expect(hashSecret(s)).toMatch(/^[0-9a-f]{64}$/);
    expect(hashSecret(s)).not.toBe(s);
  });

  it("builds the deep link and parses cookies and callbacks", () => {
    expect(botLoginDeepLink("@chord_login_bot", "abc")).toBe("https://t.me/chord_login_bot?start=login_abc");
    expect(readCookie("a=1; tg_bot_login=xyz; b=2", "tg_bot_login")).toBe("xyz");
    expect(readCookie(null, "tg_bot_login")).toBeUndefined();
    expect(BOT_LOGIN_CALLBACK_RE.test("tgl:ok:cmabcdefghijklmnopqrstuv")).toBe(true);
    expect(BOT_LOGIN_CALLBACK_RE.test("tgl:ok:../../x")).toBe(false);
  });

  it("derives request status", () => {
    const now = new Date();
    const later = new Date(now.getTime() + 1000);
    expect(statusOf(null, now)).toBe("unknown");
    expect(statusOf({ confirmedAt: null, consumedAt: null, expiresAt: later }, now)).toBe("pending");
    expect(statusOf({ confirmedAt: now, consumedAt: null, expiresAt: later }, now)).toBe("confirmed");
    expect(statusOf({ confirmedAt: now, consumedAt: now, expiresAt: later }, now)).toBe("unknown");
    expect(statusOf({ confirmedAt: null, consumedAt: null, expiresAt: now }, now)).toBe("expired");
  });
});
