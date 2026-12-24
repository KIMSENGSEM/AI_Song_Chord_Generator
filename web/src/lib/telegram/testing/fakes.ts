/**
 * Test doubles for the Telegram module: an in-memory TelegramRepo and a fake Bot API transport
 * (grammY transformer) that records every outgoing call and never touches the network.
 * Imported only by *.test.ts files.
 */
import type { Api, RawApi } from "grammy";
import type { BotFullInfo, Update } from "grammy/types";
import type { AnalysisSummary, ExportFile, LinkOutcome, NotifyJob, SheetRef, TelegramRepo, TgProfile } from "../types";

export interface ApiCall {
  method: string;
  payload: Record<string, unknown>;
}

let messageId = 1000;

/** Install a recording transport on an Api instance. Returns the call log. */
export function recordApi(api: Api<RawApi>, overrides: Record<string, (payload: Record<string, unknown>) => unknown> = {}): ApiCall[] {
  const calls: ApiCall[] = [];
  api.config.use(async (_prev, method, payload) => {
    const p = (payload ?? {}) as Record<string, unknown>;
    calls.push({ method, payload: p });
    if (overrides[method]) {
      const r = overrides[method](p);
      if (r instanceof Error) throw r;
      return { ok: true, result: r } as never;
    }
    let result: unknown = true;
    if (method === "sendMessage" || method === "sendDocument") {
      result = { message_id: ++messageId, date: 0, chat: { id: Number(p.chat_id), type: "private", first_name: "T" }, text: p.text };
    } else if (method === "getFile") {
      result = { file_id: p.file_id, file_unique_id: "u", file_path: "music/file_1.mp3" };
    }
    return { ok: true, result } as never;
  });
  return calls;
}

export const BOT_INFO = {
  id: 42,
  is_bot: true,
  first_name: "Chords Test Bot",
  username: "chords_test_bot",
  can_join_groups: false,
  can_read_all_group_messages: false,
  supports_inline_queries: false,
  can_connect_to_business: false,
  has_main_web_app: false,
} as unknown as BotFullInfo;

let updateId = 1;
const FROM = { id: 555, is_bot: false, first_name: "Ana", username: "ana" };

export function messageUpdate(message: Record<string, unknown>, from = FROM): Update {
  return {
    update_id: ++updateId,
    message: { message_id: ++messageId, date: Math.floor(Date.now() / 1000), chat: { id: from.id, type: "private", first_name: from.first_name }, from, ...message },
  } as unknown as Update;
}

export function textUpdate(text: string, from = FROM): Update {
  const entities = text.startsWith("/") ? [{ type: "bot_command", offset: 0, length: text.split(" ")[0].length }] : undefined;
  return messageUpdate({ text, entities }, from);
}

export function callbackUpdate(data: string, from = FROM): Update {
  return {
    update_id: ++updateId,
    callback_query: {
      id: `cq${updateId}`,
      from,
      chat_instance: "ci",
      data,
      message: { message_id: 1, date: 0, chat: { id: from.id, type: "private", first_name: from.first_name } },
    },
  } as unknown as Update;
}

interface TgRow {
  userId: string;
  telegramId: bigint;
  chatId: bigint | null;
  profile?: TgProfile;
}

/** In-memory TelegramRepo with the same link rules as the Prisma implementation. */
export class FakeRepo implements TelegramRepo {
  users = new Set<string>(["user1", "user2"]);
  telegram: TgRow[] = [];
  songs: { id: string; userId: string; title: string; artist?: string; upload: unknown }[] = [];
  sheets: (SheetRef & { userId: string })[] = [];
  pdfs: (ExportFile & { userId: string; version: number })[] = [];
  activePdfJobs: { id: string; userId: string; sheetId: string }[] = [];
  jobs = new Map<string, NotifyJob>();
  analyses = new Map<string, AnalysisSummary & { userId: string }>();
  quota: number | null = 10;

  async findByTelegramId(telegramId: bigint) {
    const r = this.telegram.find((t) => t.telegramId === telegramId);
    return r ? { userId: r.userId, chatId: r.chatId } : null;
  }
  async setChatId(telegramId: bigint, chatId: bigint) {
    const r = this.telegram.find((t) => t.telegramId === telegramId);
    if (r) r.chatId = chatId;
  }
  async clearChatId(userId: string) {
    for (const t of this.telegram) if (t.userId === userId) t.chatId = null;
  }
  async linkAccount(input: { userId: string; telegramId: bigint; chatId: bigint; profile: TgProfile }): Promise<LinkOutcome> {
    if (!this.users.has(input.userId)) return "user_not_found";
    const byTg = this.telegram.find((t) => t.telegramId === input.telegramId);
    if (byTg) {
      if (byTg.userId !== input.userId) return "telegram_in_use";
      byTg.chatId = input.chatId;
      return "already_linked";
    }
    if (this.telegram.some((t) => t.userId === input.userId)) return "user_has_other_telegram";
    this.telegram.push({ ...input });
    return "linked";
  }
  async recentLibrary(userId: string, take: number) {
    return {
      songs: this.songs.filter((s) => s.userId === userId).slice(0, take).map((s) => ({ id: s.id, title: s.title, artist: s.artist ?? null, createdAt: new Date() })),
      sheets: this.sheets.filter((s) => s.userId === userId).slice(0, take).map((s) => ({ id: s.id, title: s.title, keySignature: "G major", updatedAt: new Date() })),
    };
  }
  async quotaRemaining() {
    return this.quota;
  }
  async createSongWithUpload(input: { userId: string; songId: string; title: string; artist?: string; upload: unknown }) {
    this.songs.push({ id: input.songId, userId: input.userId, title: input.title, artist: input.artist, upload: input.upload });
  }
  async deleteSong(userId: string, songId: string) {
    this.songs = this.songs.filter((s) => !(s.id === songId && s.userId === userId));
  }
  async findSheetForUser(userId: string, sheetId: string) {
    const s = this.sheets.find((x) => x.id === sheetId && x.userId === userId);
    return s ? { id: s.id, title: s.title, version: s.version, orientation: s.orientation } : null;
  }
  async findReadyPdf(userId: string, sheet: SheetRef) {
    const p = this.pdfs.find((x) => x.userId === userId && x.chordSheetId === sheet.id && x.version === sheet.version);
    return p ? { id: p.id, storageKey: p.storageKey, chordSheetId: p.chordSheetId, sheetTitle: p.sheetTitle } : null;
  }
  async findActivePdfJob(userId: string, sheetId: string) {
    const j = this.activePdfJobs.find((x) => x.userId === userId && x.sheetId === sheetId);
    return j ? { id: j.id } : null;
  }
  async getJobForNotify(jobId: string) {
    const j = this.jobs.get(jobId);
    if (!j) return null;
    const tg = this.telegram.find((t) => t.userId === j.userId);
    return { ...j, chatId: tg?.chatId ?? null };
  }
  async getAnalysisSummary(userId: string, analysisId: string) {
    const a = this.analyses.get(analysisId);
    return a && a.userId === userId ? a : null;
  }
  async getExport(userId: string, exportId: string) {
    const p = this.pdfs.find((x) => x.id === exportId && x.userId === userId);
    return p ? { id: p.id, storageKey: p.storageKey, chordSheetId: p.chordSheetId, sheetTitle: p.sheetTitle } : null;
  }
}

export class FakeStorage {
  objects = new Map<string, Buffer>();
  async put(key: string, body: Buffer | Uint8Array) {
    const buf = Buffer.from(body as Uint8Array);
    this.objects.set(key, buf);
    return { key, size: buf.length };
  }
  async delete(key: string) {
    this.objects.delete(key);
  }
  async getBuffer(key: string) {
    const b = this.objects.get(key);
    if (!b) throw new Error(`missing ${key}`);
    return b;
  }
}
