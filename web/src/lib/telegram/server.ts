import "server-only";
import { Api, type Bot } from "grammy";
import type { Update } from "grammy/types";
import { env } from "@/lib/env";
import { logger } from "@/lib/logger";
import { enqueueJob } from "@/lib/queue";
import { rateLimit } from "@/lib/rate-limit";
import { getStorage } from "@/lib/storage";
import { createBot, type BotContext, type BotDeps } from "./bot";
import { telegramConfig } from "./config";
import { downloadTelegramFile } from "./download";
import { createNotifier, type NotifyResult } from "./notify";
import { prismaBotLoginRepo } from "./bot-login-repo";
import { prismaTelegramRepo } from "./repo";

/**
 * Production wiring of the bot and notifier (real DB, storage, queue, rate limiter).
 * One bot instance per process; `init()` (getMe) runs once and is memoised.
 */
const g = globalThis as unknown as {
  __tgBot?: { bot: Bot<BotContext>; ready: Promise<void>; key: string };
  __tgApi?: { api: Api; key: string };
};

const log: BotDeps["log"] = (level, event, meta) => logger[level](event, meta);

export function buildBotDeps(): BotDeps | null {
  const cfg = telegramConfig();
  if (!cfg) return null;
  return {
    token: cfg.token,
    apiRoot: cfg.apiRoot,
    appUrl: cfg.appUrl,
    linkSecret: env().AUTH_SECRET,
    repo: prismaTelegramRepo,
    loginRepo: prismaBotLoginRepo,
    storage: getStorage(),
    enqueue: enqueueJob,
    rateLimit,
    downloadFile: (filePath, maxBytes) => downloadTelegramFile({ apiRoot: cfg.apiRoot, token: cfg.token }, filePath, maxBytes),
    maxUploadBytes: env().MAX_AUDIO_UPLOAD_MB * 1024 * 1024,
    log,
  };
}

/** The initialised bot, or null when TELEGRAM_BOT_TOKEN / bot username are not set. */
export async function getBot(): Promise<Bot<BotContext> | null> {
  const deps = buildBotDeps();
  if (!deps) return null;
  const key = `${deps.apiRoot}|${deps.token}`;
  if (!g.__tgBot || g.__tgBot.key !== key) {
    const bot = createBot(deps);
    g.__tgBot = { bot, key, ready: bot.init() };
    g.__tgBot.ready.catch(() => {
      // Let the next update retry getMe instead of caching a failed init forever.
      if (g.__tgBot?.bot === bot) g.__tgBot = undefined;
    });
  }
  await g.__tgBot.ready;
  return g.__tgBot.bot;
}

/** Process one update (called from the webhook after the HTTP response is sent). */
export async function handleTelegramUpdate(update: Update): Promise<void> {
  const bot = await getBot();
  if (!bot) return;
  await bot.handleUpdate(update);
}

/** A bare Bot API client (no update handling), e.g. for the worker and Mini App endpoints. */
export function getBotApi(): Api | null {
  const cfg = telegramConfig();
  if (!cfg) return null;
  const key = `${cfg.apiRoot}|${cfg.token}`;
  if (!g.__tgApi || g.__tgApi.key !== key) g.__tgApi = { api: new Api(cfg.token, { apiRoot: cfg.apiRoot }), key };
  return g.__tgApi.api;
}

export function getNotifier(): ((jobId: string) => Promise<NotifyResult>) | null {
  const cfg = telegramConfig();
  const api = getBotApi();
  if (!cfg || !api) return null;
  return createNotifier({ api, repo: prismaTelegramRepo, storage: getStorage(), appUrl: cfg.appUrl, log });
}
