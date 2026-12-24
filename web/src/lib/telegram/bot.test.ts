import { beforeEach, describe, expect, it, vi } from "vitest";
import { createBot, type BotDeps } from "./bot";
import { signLinkToken } from "./link-token";
import { BOT_INFO, FakeRepo, FakeStorage, callbackUpdate, messageUpdate, recordApi, textUpdate, type ApiCall } from "./testing/fakes";

const SECRET = "auth-secret-for-bot-tests-0123456789abcdef";

function setup(overrides: Partial<BotDeps> = {}) {
  const repo = new FakeRepo();
  const storage = new FakeStorage();
  const enqueue = vi.fn(async () => ({ jobId: `job${Math.random().toString(36).slice(2, 8)}` }));
  const downloadFile = vi.fn(async () => Buffer.from("ID3-fake-mp3-bytes"));
  const rateLimit = vi.fn(async () => ({ ok: true, retryAfterSec: 0 }));
  const bot = createBot({
    token: "123:TEST",
    apiRoot: "http://fake.invalid",
    appUrl: "https://chords.example",
    linkSecret: SECRET,
    repo,
    storage,
    enqueue: enqueue as unknown as BotDeps["enqueue"],
    rateLimit,
    downloadFile,
    maxUploadBytes: 50 * 1024 * 1024,
    botInfo: BOT_INFO,
    ...overrides,
  });
  const calls = recordApi(bot.api);
  return { bot, repo, storage, enqueue, downloadFile, rateLimit, calls };
}

const texts = (calls: ApiCall[]) => calls.filter((c) => c.method === "sendMessage" || c.method === "editMessageText").map((c) => String(c.payload.text));

describe("bot /start and linking", () => {
  let t: ReturnType<typeof setup>;
  beforeEach(() => (t = setup()));

  it("prompts unlinked users to connect, with Mini App and settings buttons", async () => {
    await t.bot.handleUpdate(textUpdate("/start"));
    const prompt = t.calls.find((c) => String(c.payload.text).includes("not connected"));
    expect(prompt).toBeDefined();
    const kb = JSON.stringify(prompt!.payload.reply_markup);
    expect(kb).toContain("https://chords.example/tg");
    expect(kb).toContain("https://chords.example/settings");
  });

  it("links the account from a valid deep-link token and stores the chat id", async () => {
    const token = signLinkToken("user1", SECRET);
    await t.bot.handleUpdate(textUpdate(`/start link_${token}`));
    expect(t.repo.telegram).toEqual([expect.objectContaining({ userId: "user1", telegramId: BigInt(555), chatId: BigInt(555) })]);
    expect(texts(t.calls).at(-1)).toContain("Telegram connected");
  });

  it("refuses an expired or forged token", async () => {
    const expired = signLinkToken("user1", SECRET, new Date(Date.now() - 60 * 60 * 1000));
    await t.bot.handleUpdate(textUpdate(`/start link_${expired}`));
    const forged = signLinkToken("user1", "some-other-secret-some-other-secret");
    await t.bot.handleUpdate(textUpdate(`/start link_${forged}`));
    expect(t.repo.telegram).toHaveLength(0);
    expect(texts(t.calls)[0]).toContain("expired");
    expect(texts(t.calls)[1]).toContain("not valid");
  });

  it("refuses to attach a Telegram account already linked to another user", async () => {
    t.repo.telegram.push({ userId: "user2", telegramId: BigInt(555), chatId: null });
    await t.bot.handleUpdate(textUpdate(`/start link_${signLinkToken("user1", SECRET)}`));
    expect(t.repo.telegram).toEqual([expect.objectContaining({ userId: "user2" })]);
    expect(texts(t.calls).at(-1)).toContain("different app account");
  });

  it("auto-links a user who signed in with Telegram before (same telegram id) and records the chat", async () => {
    t.repo.telegram.push({ userId: "user1", telegramId: BigInt(555), chatId: null });
    await t.bot.handleUpdate(textUpdate("/start"));
    expect(t.repo.telegram[0].chatId).toBe(BigInt(555));
    expect(texts(t.calls)[0]).toContain("Welcome back");
  });

  it("ignores group chats", async () => {
    const u = textUpdate("/start");
    (u.message!.chat as unknown as { type: string }).type = "group";
    await t.bot.handleUpdate(u);
    expect(t.calls).toHaveLength(0);
  });

  it("rate-limits per chat", async () => {
    t = setup({ rateLimit: async () => ({ ok: false, retryAfterSec: 30 }) });
    await t.bot.handleUpdate(textUpdate("/help"));
    expect(texts(t.calls)).toEqual([expect.stringContaining("too fast")]);
  });
});

describe("bot audio intake", () => {
  let t: ReturnType<typeof setup>;
  beforeEach(() => {
    t = setup();
    t.repo.telegram.push({ userId: "user1", telegramId: BigInt(555), chatId: BigInt(555) });
  });

  it("downloads an audio file, stores it, creates the song and queues analysis", async () => {
    await t.bot.handleUpdate(
      messageUpdate({ audio: { file_id: "F1", file_unique_id: "U1", duration: 180, mime_type: "audio/mpeg", file_size: 4_000_000, title: "Wonderwall", performer: "Oasis" } }),
    );
    expect(t.calls.map((c) => c.method)).toEqual(["sendMessage", "getFile", "editMessageText"]);
    expect(t.downloadFile).toHaveBeenCalledWith("music/file_1.mp3", 20 * 1024 * 1024);
    expect(t.repo.songs).toEqual([expect.objectContaining({ userId: "user1", title: "Wonderwall", artist: "Oasis" })]);
    const [key] = [...t.storage.objects.keys()];
    expect(key).toMatch(/^users\/user1\/audio\/[a-f0-9]+\/[a-f0-9]+\.mp3$/);
    expect(t.enqueue).toHaveBeenCalledWith("user1", "AUDIO_ANALYSIS", expect.objectContaining({ songId: t.repo.songs[0].id }), { songId: t.repo.songs[0].id });
    expect(texts(t.calls).at(-1)).toContain("Analyzing");
  });

  it("accepts audio sent as a document by extension", async () => {
    await t.bot.handleUpdate(messageUpdate({ document: { file_id: "F2", file_unique_id: "U2", file_name: "demo_take.flac", mime_type: "application/octet-stream", file_size: 1000 } }));
    expect(t.repo.songs[0]).toMatchObject({ title: "demo take" });
  });

  it("rejects non-audio documents and files over the 20 MB Bot API limit", async () => {
    await t.bot.handleUpdate(messageUpdate({ document: { file_id: "F3", file_unique_id: "U3", file_name: "notes.pdf", mime_type: "application/pdf", file_size: 1000 } }));
    await t.bot.handleUpdate(messageUpdate({ audio: { file_id: "F4", file_unique_id: "U4", duration: 1, mime_type: "audio/mpeg", file_size: 25 * 1024 * 1024 } }));
    expect(t.downloadFile).not.toHaveBeenCalled();
    expect(t.enqueue).not.toHaveBeenCalled();
    expect(texts(t.calls)[0]).toContain("doesn't look like an audio file");
    expect(texts(t.calls)[1]).toContain("too big");
  });

  it("asks unlinked users to connect instead of accepting audio", async () => {
    t.repo.telegram = [];
    await t.bot.handleUpdate(messageUpdate({ voice: { file_id: "F5", file_unique_id: "U5", duration: 3, mime_type: "audio/ogg", file_size: 100 } }));
    expect(t.downloadFile).not.toHaveBeenCalled();
    expect(texts(t.calls)[0]).toContain("not connected");
  });

  it("refuses when the monthly quota is used up", async () => {
    t.repo.quota = 0;
    await t.bot.handleUpdate(messageUpdate({ voice: { file_id: "F6", file_unique_id: "U6", duration: 3, mime_type: "audio/ogg", file_size: 100 } }));
    expect(t.downloadFile).not.toHaveBeenCalled();
    expect(texts(t.calls)[0]).toContain("used all your analyses");
  });

  it("cleans up the stored file when queueing fails", async () => {
    t.enqueue.mockRejectedValueOnce(new Error("db down"));
    await t.bot.handleUpdate(messageUpdate({ voice: { file_id: "F7", file_unique_id: "U7", duration: 3, mime_type: "audio/ogg", file_size: 100 } }));
    expect(t.storage.objects.size).toBe(0);
    expect(t.repo.songs).toHaveLength(0);
    expect(texts(t.calls).at(-1)).toContain("couldn't process");
  });
});

describe("bot /library and PDF callback", () => {
  let t: ReturnType<typeof setup>;
  beforeEach(() => {
    t = setup();
    t.repo.telegram.push({ userId: "user1", telegramId: BigInt(555), chatId: BigInt(555) });
    t.repo.sheets.push({ id: "sheet1", userId: "user1", title: "Wonderwall", version: 2, orientation: "PORTRAIT" });
    t.repo.sheets.push({ id: "sheetX", userId: "user2", title: "Not yours", version: 1, orientation: "PORTRAIT" });
  });

  it("lists only the user's items with app links", async () => {
    t.repo.songs.push({ id: "song1", userId: "user1", title: "Wonderwall", upload: null });
    await t.bot.handleUpdate(textUpdate("/library"));
    const text = texts(t.calls)[0];
    expect(text).toContain("https://chords.example/songs/song1");
    expect(text).toContain("https://chords.example/sheets/sheet1");
    expect(text).not.toContain("Not yours");
  });

  it("sends an existing PDF as a document", async () => {
    t.storage.objects.set("users/user1/exports/sheet1/e1.pdf", Buffer.from("%PDF-1.7"));
    t.repo.pdfs.push({ id: "e1", userId: "user1", chordSheetId: "sheet1", storageKey: "users/user1/exports/sheet1/e1.pdf", sheetTitle: "Wonderwall", version: 2 });
    await t.bot.handleUpdate(callbackUpdate("pdf:sheet1"));
    const doc = t.calls.find((c) => c.method === "sendDocument");
    expect(doc?.payload.chat_id).toBe(555);
    expect(t.enqueue).not.toHaveBeenCalled();
  });

  it("queues a PDF with the telegram delivery marker when none exists", async () => {
    await t.bot.handleUpdate(callbackUpdate("pdf:sheet1"));
    expect(t.enqueue).toHaveBeenCalledWith(
      "user1",
      "PDF_GENERATION",
      { chordSheetId: "sheet1", kind: "CHORD_ONLY", orientation: "PORTRAIT", notify: "telegram" },
      { chordSheetId: "sheet1" },
    );
    expect(t.calls.find((c) => c.method === "answerCallbackQuery")?.payload.text).toContain("Making your PDF");
  });

  it("does not touch another user's sheet", async () => {
    await t.bot.handleUpdate(callbackUpdate("pdf:sheetX"));
    expect(t.enqueue).not.toHaveBeenCalled();
    expect(t.calls.find((c) => c.method === "answerCallbackQuery")?.payload.text).toContain("no longer exists");
  });
});

describe("buttons on non-https APP_URL", () => {
  it("puts links in text instead of web_app buttons (Telegram rejects http buttons)", async () => {
    const t = setup({ appUrl: "http://localhost:3000" });
    t.repo.telegram.push({ userId: "user1", telegramId: BigInt(555), chatId: BigInt(555) });
    await t.bot.handleUpdate(textUpdate("/start"));
    expect(t.calls[0].payload.reply_markup).toBeUndefined();
    expect(String(t.calls[0].payload.text)).toContain("http://localhost:3000/tg");
  });
});
