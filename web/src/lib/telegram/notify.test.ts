import { Api, GrammyError } from "grammy";
import { beforeEach, describe, expect, it } from "vitest";
import { createNotifier } from "./notify";
import { FakeRepo, FakeStorage, recordApi, type ApiCall } from "./testing/fakes";
import type { NotifyJob } from "./types";

function job(over: Partial<NotifyJob>): NotifyJob {
  return {
    id: "job1",
    type: "AUDIO_ANALYSIS",
    status: "COMPLETED",
    userId: "user1",
    chatId: null,
    payload: { songId: "song1", uploadId: "up1" },
    result: { analysisId: "an1", chordSheetId: "sheet1" },
    errorMessage: null,
    songId: "song1",
    songTitle: "Wonderwall",
    chordSheetId: null,
    ...over,
  };
}

describe("notifyJobFinished", () => {
  let repo: FakeRepo;
  let storage: FakeStorage;
  let api: Api;
  let calls: ApiCall[];
  let notify: ReturnType<typeof createNotifier>;

  beforeEach(() => {
    repo = new FakeRepo();
    storage = new FakeStorage();
    api = new Api("123:TEST", { apiRoot: "http://fake.invalid" });
    calls = recordApi(api);
    repo.telegram.push({ userId: "user1", telegramId: BigInt(555), chatId: BigInt(555) });
    notify = createNotifier({ api, repo, storage, appUrl: "https://chords.example" });
  });

  it("sends key, tempo and progression with PDF and app buttons", async () => {
    repo.jobs.set("job1", job({}));
    repo.analyses.set("an1", {
      userId: "user1",
      keySignature: "G major",
      bpm: 87.4,
      timeSignature: "4/4",
      progressions: [
        { section: "VERSE", ordinal: 1, chords: ["Em7", "Em7", "G", "Dsus4", "A7sus4"] },
        { section: "CHORUS", ordinal: 1, chords: ["C", "D", "Em"] },
        { section: "CHORUS", ordinal: 2, chords: ["C", "D", "Em"] },
      ],
      chords: [],
    });
    expect(await notify("job1")).toEqual({ sent: true, kind: "analysis" });
    const msg = calls[0];
    expect(msg.method).toBe("sendMessage");
    expect(msg.payload.chat_id).toBe("555");
    const text = String(msg.payload.text);
    expect(text).toContain("Key: <b>G major</b>");
    expect(text).toContain("87 BPM");
    expect(text).toContain("Em7 G Dsus4 A7sus4");
    expect(text.match(/Chorus/g)).toHaveLength(1); // repeated identical chorus collapsed
    const kb = JSON.stringify(msg.payload.reply_markup);
    expect(kb).toContain('"callback_data":"pdf:sheet1"');
    expect(kb).toContain("https://chords.example/tg/sheets/sheet1");
  });

  it("escapes HTML in titles", async () => {
    repo.jobs.set("job1", job({ status: "FAILED", songTitle: "<b>x</b> & y", errorMessage: "Engine not configured\nstack…" }));
    await notify("job1");
    expect(String(calls[0].payload.text)).toContain("&lt;b&gt;x&lt;/b&gt; &amp; y");
    expect(String(calls[0].payload.text)).not.toContain("stack");
  });

  it("sends nothing when the user has no chat with the bot", async () => {
    repo.telegram[0].chatId = null;
    repo.jobs.set("job1", job({}));
    expect(await notify("job1")).toEqual({ sent: false, reason: "no_chat" });
    expect(calls).toHaveLength(0);
  });

  it("ignores unfinished jobs and PDFs not requested via Telegram", async () => {
    repo.jobs.set("job1", job({ status: "PROCESSING" }));
    repo.jobs.set("job2", job({ id: "job2", type: "PDF_GENERATION", payload: { chordSheetId: "sheet1" }, result: { exportId: "e1" } }));
    expect((await notify("job1")).sent).toBe(false);
    expect(await notify("job2")).toEqual({ sent: false, reason: "not_applicable" });
    expect(calls).toHaveLength(0);
  });

  it("delivers a Telegram-requested PDF as a document from storage", async () => {
    storage.objects.set("users/user1/exports/sheet1/e1.pdf", Buffer.from("%PDF-1.7 test"));
    repo.pdfs.push({ id: "e1", userId: "user1", chordSheetId: "sheet1", storageKey: "users/user1/exports/sheet1/e1.pdf", sheetTitle: "Wonderwall", version: 1 });
    repo.jobs.set("job3", job({ id: "job3", type: "PDF_GENERATION", payload: { chordSheetId: "sheet1", notify: "telegram" }, result: { exportId: "e1" } }));
    expect(await notify("job3")).toEqual({ sent: true, kind: "pdf" });
    expect(calls[0].method).toBe("sendDocument");
    expect(calls[0].payload.chat_id).toBe("555");
  });

  it("clears the chat id when the user blocked the bot, and never throws", async () => {
    const blockedApi = new Api("123:TEST", { apiRoot: "http://fake.invalid" });
    recordApi(blockedApi, {
      sendMessage: (p) => new GrammyError("Forbidden", { ok: false, error_code: 403, description: "Forbidden: bot was blocked by the user" }, "sendMessage", p),
    });
    const n = createNotifier({ api: blockedApi, repo, storage, appUrl: "https://chords.example" });
    repo.jobs.set("job1", job({}));
    expect(await n("job1")).toEqual({ sent: false, reason: "blocked" });
    expect(repo.telegram[0].chatId).toBeNull();
  });
});
