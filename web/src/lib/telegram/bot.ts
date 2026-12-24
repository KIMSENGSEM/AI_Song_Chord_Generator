/**
 * Telegram bot (grammY). Pure factory: every side effect (DB, storage, queue, rate limit, file
 * download) is injected, so the update logic is unit-tested with a fake API transport.
 * Production wiring lives in ./server.ts; the webhook is POST /api/telegram/webhook.
 *
 * Commands: /start (incl. account-link deep link), /library, /help. Audio messages (audio, voice,
 * audio documents) become songs and are analysed in the background; callback "pdf:<sheetId>" sends
 * or queues the chord PDF.
 */
import { Bot, GrammyError, InlineKeyboard, type Context } from "grammy";
import type { BotFullInfo } from "grammy/types";
import type { JobType } from "@/generated/prisma/enums";
import type { EnqueueOptions, JobPayloads } from "@/lib/queue/types";
import type { ObjectStorage } from "@/lib/storage/types";
import { BOT_API_DOWNLOAD_LIMIT_BYTES, SUPPORTED_FORMATS_LABEL, checkAudio, formatMb, titleFromFile } from "./audio";
import { escapeHtml } from "./format";
import { ingestAudio } from "./ingest";
import { BOT_LOGIN_CALLBACK_RE, BOT_LOGIN_START_PREFIX, type BotLoginRepo } from "./bot-login";
import { START_PARAM_PREFIX, verifyLinkToken } from "./link-token";
import { requestSheetPdf, sendPdfDocument } from "./pdf";
import type { LinkedTelegram, TelegramRepo } from "./types";

export type EnqueueFn = <T extends JobType>(
  userId: string,
  type: T,
  payload: JobPayloads[T],
  opts?: EnqueueOptions,
) => Promise<{ jobId: string }>;

export type RateLimitFn = (key: string, limit: number, windowSec: number) => Promise<{ ok: boolean; retryAfterSec: number }>;

export interface BotDeps {
  token: string;
  /** Bot API root, e.g. https://api.telegram.org (or a fake server in tests). */
  apiRoot: string;
  /** Public web app URL, no trailing slash. Buttons are only attached when it is https (Telegram rejects others). */
  appUrl: string;
  /** Secret used to verify account-link tokens (AUTH_SECRET). */
  linkSecret: string;
  repo: TelegramRepo;
  /** Website sign-in confirmed in the bot (optional; disabled when absent). */
  loginRepo?: BotLoginRepo;
  storage: Pick<ObjectStorage, "put" | "delete" | "getBuffer">;
  enqueue: EnqueueFn;
  rateLimit: RateLimitFn;
  /** Download a file by its Bot API file_path (max `maxBytes`). */
  downloadFile: (filePath: string, maxBytes: number) => Promise<Buffer>;
  /** Max accepted audio size; capped at the Bot API's 20 MB download limit. */
  maxUploadBytes: number;
  /** Pre-fetched getMe result; avoids a network call on cold start (required in tests). */
  botInfo?: BotFullInfo;
  log?: (level: "info" | "warn" | "error", event: string, meta?: Record<string, unknown>) => void;
}

export interface BotContextFlavor {
  account: LinkedTelegram | null;
}
export type BotContext = Context & BotContextFlavor;

/** Per-chat limits. */
export const CHAT_RATE_LIMIT = { limit: 30, windowSec: 60 };
export const UPLOAD_RATE_LIMIT = { limit: 10, windowSec: 60 * 60 };

const LINK_FAIL_TEXT: Record<string, string> = {
  malformed: "That connect link is not valid. Open Settings in the app and tap “Connect Telegram” again.",
  bad_signature: "That connect link is not valid. Open Settings in the app and tap “Connect Telegram” again.",
  expired: "That connect link has expired (links last 10 minutes). Open Settings in the app and tap “Connect Telegram” again.",
};

const HELP_TEXT = [
  "<b>AI Song Chord Generator</b>",
  "",
  "Send me a song as an audio file, a voice message or a document and I will detect its chords, key and tempo.",
  `Formats: ${SUPPORTED_FORMATS_LABEL}. Max ${formatMb(BOT_API_DOWNLOAD_LIMIT_BYTES)} (Telegram's limit for bots; upload bigger files in the app).`,
  "",
  "/library — your latest songs and chord sheets",
  "/start — connect your account and open the app",
  "/help — this message",
].join("\n");

export function createBot(deps: BotDeps): Bot<BotContext> {
  const log = deps.log ?? (() => undefined);
  const https = deps.appUrl.startsWith("https://");
  const miniAppUrl = `${deps.appUrl}/tg`;
  const maxBytes = Math.min(deps.maxUploadBytes, BOT_API_DOWNLOAD_LIMIT_BYTES);

  const bot = new Bot<BotContext>(deps.token, { botInfo: deps.botInfo, client: { apiRoot: deps.apiRoot } });

  /** Inline buttons pointing into the app, or null when APP_URL is not https (links go in the text instead). */
  function appKeyboard(opts: { miniAppPath?: string; extra?: InlineKeyboard } = {}): InlineKeyboard | undefined {
    const kb = opts.extra ?? new InlineKeyboard();
    if (https) kb.webApp("Open app", `${deps.appUrl}${opts.miniAppPath ?? "/tg"}`);
    return kb.inline_keyboard.flat().length ? kb : undefined;
  }
  const plainLink = (path: string) => (https ? "" : `\n${escapeHtml(`${deps.appUrl}${path}`)}`);

  async function promptToConnect(ctx: BotContext) {
    const kb = https
      ? new InlineKeyboard().webApp("Open app", miniAppUrl).row().url("Connect existing account", `${deps.appUrl}/settings`)
      : undefined;
    await ctx.reply(
      [
        "Your Telegram is not connected to an account yet.",
        "",
        "• <b>New here?</b> Tap “Open app” to sign in with Telegram.",
        "• <b>Already have an account?</b> Open <b>Settings → Connect Telegram</b> in the web app.",
        https ? "" : `\nApp: ${escapeHtml(miniAppUrl)}\nSettings: ${escapeHtml(`${deps.appUrl}/settings`)}`,
      ].join("\n"),
      { parse_mode: "HTML", reply_markup: kb },
    );
  }

  // ── Middleware ────────────────────────────────────────────────────────
  bot.use(async (ctx, next) => {
    // Only private chats: the bot handles personal libraries, never group content.
    if (ctx.chat && ctx.chat.type !== "private") return;
    const chatId = ctx.chat?.id ?? ctx.from?.id;
    if (chatId != null) {
      const rl = await deps.rateLimit(`tg:chat:${chatId}`, CHAT_RATE_LIMIT.limit, CHAT_RATE_LIMIT.windowSec);
      if (!rl.ok) {
        if (ctx.callbackQuery) await ctx.answerCallbackQuery({ text: `Too many requests. Try again in ${rl.retryAfterSec}s.` });
        else if (ctx.message) await ctx.reply(`You're sending messages too fast. Try again in ${rl.retryAfterSec} seconds.`);
        return;
      }
    }
    ctx.account = null;
    if (ctx.from) {
      const telegramId = BigInt(ctx.from.id);
      ctx.account = await deps.repo.findByTelegramId(telegramId);
      // Auto-link: an account already signed in with this Telegram id (Login Widget / Mini App) is linked;
      // remember the chat so notifications can reach it.
      if (ctx.account && ctx.chat && ctx.account.chatId !== BigInt(ctx.chat.id)) {
        await deps.repo.setChatId(telegramId, BigInt(ctx.chat.id));
        ctx.account = { ...ctx.account, chatId: BigInt(ctx.chat.id) };
      }
    }
    await next();
  });

  // ── /start [link_<token>] ─────────────────────────────────────────────
  bot.command("start", async (ctx) => {
    const payload = typeof ctx.match === "string" ? ctx.match.trim() : "";
    if (payload.startsWith(BOT_LOGIN_START_PREFIX) && ctx.from && deps.loginRepo) {
      const claimed = await deps.loginRepo.claim(payload.slice(BOT_LOGIN_START_PREFIX.length), BigInt(ctx.from.id));
      if (!claimed) {
        log("warn", "telegram.login.rejected", {});
        await ctx.reply("That sign-in link has expired or was already used. Go back to the website and tap “Log in with Telegram” again.");
        return;
      }
      await ctx.reply(
        [
          "<b>Sign in to AI Song Chord Generator?</b>",
          "",
          "Tap <b>Confirm</b> only if you just clicked “Log in with Telegram” on the website yourself.",
        ].join("\n"),
        {
          parse_mode: "HTML",
          reply_markup: new InlineKeyboard().text("✅ Confirm", `tgl:ok:${claimed.id}`).text("Cancel", `tgl:no:${claimed.id}`),
        },
      );
      return;
    }
    if (payload.startsWith(START_PARAM_PREFIX) && ctx.from && ctx.chat) {
      const verified = verifyLinkToken(payload.slice(START_PARAM_PREFIX.length), deps.linkSecret);
      if (!verified.ok) {
        log("warn", "telegram.link.rejected", { reason: verified.reason });
        await ctx.reply(LINK_FAIL_TEXT[verified.reason]);
        return;
      }
      const outcome = await deps.repo.linkAccount({
        userId: verified.userId,
        telegramId: BigInt(ctx.from.id),
        chatId: BigInt(ctx.chat.id),
        profile: { username: ctx.from.username, firstName: ctx.from.first_name, lastName: ctx.from.last_name },
      });
      log("info", "telegram.link", { outcome });
      const text: Record<typeof outcome, string> = {
        linked: "✅ Telegram connected. Send me a song and I'll find its chords.",
        already_linked: "✅ This Telegram account is already connected. Send me a song!",
        telegram_in_use:
          "This Telegram account is already connected to a different app account. Sign in with Telegram to use that account, or disconnect it there first.",
        user_has_other_telegram: "Your app account is already connected to another Telegram account. Disconnect it in Settings first.",
        user_not_found: "That account no longer exists.",
      };
      await ctx.reply(text[outcome], { reply_markup: outcome === "linked" || outcome === "already_linked" ? appKeyboard() : undefined });
      return;
    }

    if (!ctx.account) {
      await ctx.reply(`👋 Hi${ctx.from ? ` ${escapeHtml(ctx.from.first_name)}` : ""}! I turn songs into chord sheets.`, {
        parse_mode: "HTML",
      });
      await promptToConnect(ctx);
      return;
    }
    await ctx.reply(
      [
        `👋 Welcome back${ctx.from ? `, ${escapeHtml(ctx.from.first_name)}` : ""}!`,
        "",
        "Send me a song (audio file, voice message or document) and I'll detect its chords, key and tempo.",
        "Use /library to see your latest songs.",
      ].join("\n") + plainLink("/tg"),
      { parse_mode: "HTML", reply_markup: appKeyboard() },
    );
  });

  bot.command("help", (ctx) => ctx.reply(HELP_TEXT, { parse_mode: "HTML" }));

  // ── /library ──────────────────────────────────────────────────────────
  bot.command("library", async (ctx) => {
    if (!ctx.account) return promptToConnect(ctx);
    const lib = await deps.repo.recentLibrary(ctx.account.userId, 5);
    if (!lib.songs.length && !lib.sheets.length) {
      await ctx.reply("Your library is empty. Send me a song to get started.");
      return;
    }
    const link = (path: string, label: string) => `<a href="${escapeHtml(`${deps.appUrl}${path}`)}">${escapeHtml(label)}</a>`;
    const lines: string[] = [];
    if (lib.songs.length) {
      lines.push("<b>Latest songs</b>");
      for (const s of lib.songs) lines.push(`• ${link(`/songs/${s.id}`, s.title)}${s.artist ? ` — ${escapeHtml(s.artist)}` : ""}`);
    }
    if (lib.sheets.length) {
      if (lines.length) lines.push("");
      lines.push("<b>Latest chord sheets</b>");
      for (const s of lib.sheets) lines.push(`• ${link(`/sheets/${s.id}`, s.title)}${s.keySignature ? ` (${escapeHtml(s.keySignature)})` : ""}`);
    }
    await ctx.reply(lines.join("\n"), {
      parse_mode: "HTML",
      link_preview_options: { is_disabled: true },
      reply_markup: appKeyboard({ miniAppPath: "/tg/library" }),
    });
  });

  // ── Audio intake ──────────────────────────────────────────────────────
  bot.on(["message:audio", "message:voice", "message:document"], async (ctx) => {
    const msg = ctx.message;
    const file = msg.audio ?? msg.voice ?? msg.document;
    if (!file) return;
    const fileName = "file_name" in file ? file.file_name : undefined;
    const check = checkAudio({ mimeType: file.mime_type, fileName, sizeBytes: file.file_size }, maxBytes);

    if (!check.ok && check.reason === "unsupported_type") {
      await ctx.reply(`That doesn't look like an audio file. Send one of: ${SUPPORTED_FORMATS_LABEL}.`);
      return;
    }
    if (!ctx.account) return promptToConnect(ctx);
    if (!check.ok) {
      await ctx.reply(
        check.reason === "too_large"
          ? `That file is too big (${formatMb(file.file_size ?? 0)}). Bots can download up to ${formatMb(maxBytes)}; upload bigger files in the app.${plainLink("/upload")}`
          : "That file is empty.",
      );
      return;
    }
    const userId = ctx.account.userId;

    const quota = await deps.repo.quotaRemaining(userId);
    if (quota !== null && quota <= 0) {
      await ctx.reply("You've used all your analyses for this month. Your quota resets at the start of the next period.");
      return;
    }
    const rl = await deps.rateLimit(`tg:upload:${userId}`, UPLOAD_RATE_LIMIT.limit, UPLOAD_RATE_LIMIT.windowSec);
    if (!rl.ok) {
      await ctx.reply(`You've sent a lot of songs recently. Try again in ${Math.ceil(rl.retryAfterSec / 60)} minutes.`);
      return;
    }

    const status = await ctx.reply("⬇️ Receiving your song…");
    const edit = (text: string, extra: Parameters<typeof ctx.api.editMessageText>[3] = {}) =>
      ctx.api.editMessageText(status.chat.id, status.message_id, text, extra).catch(() => undefined);

    try {
      const tgFile = await ctx.api.getFile(file.file_id);
      if (!tgFile.file_path) throw new Error("Telegram returned no file_path");
      const data = await deps.downloadFile(tgFile.file_path, maxBytes);
      const meta = titleFromFile({
        title: msg.audio?.title,
        performer: msg.audio?.performer,
        fileName: fileName ?? (msg.voice ? `Voice message ${new Date(msg.date * 1000).toISOString().slice(0, 16).replace("T", " ")}` : undefined),
      });
      const originalFilename = fileName ?? `${msg.voice ? "voice" : "audio"}-${msg.message_id}.${check.ext}`;
      const { songId, jobId } = await ingestAudio(
        { repo: deps.repo, storage: deps.storage, enqueue: deps.enqueue },
        { userId, data, originalFilename, mimeType: check.mimeType, ext: check.ext, title: meta.title, artist: meta.artist },
      );
      log("info", "telegram.audio.queued", { songId, jobId, bytes: data.length });
      await edit(
        `🎧 <b>${escapeHtml(meta.title)}</b> received. Analyzing chords, key and tempo…\nI'll message you when it's done.${plainLink(`/songs/${songId}`)}`,
        { parse_mode: "HTML", reply_markup: appKeyboard({ miniAppPath: `/tg/songs/${songId}` }) },
      );
    } catch (err) {
      log("error", "telegram.audio.failed", { error: err instanceof Error ? err.message : String(err) });
      await edit("Sorry, I couldn't process that file. Please try again in a moment.");
    }
  });

  bot.on("message:text", async (ctx) => {
    if (ctx.message.text.startsWith("/")) {
      await ctx.reply("Unknown command. Try /help.");
      return;
    }
    await ctx.reply(ctx.account ? "Send me a song as an audio file and I'll find its chords. /help for more." : "Send /start to get going.");
  });

  // ── Callback: "tgl:ok|no:<requestId>" (website sign-in) ─────────────
  bot.callbackQuery(BOT_LOGIN_CALLBACK_RE, async (ctx) => {
    if (!deps.loginRepo || !ctx.from) {
      await ctx.answerCallbackQuery();
      return;
    }
    const [, action, id] = ctx.match;
    if (action === "no") {
      await deps.loginRepo.cancel(id, BigInt(ctx.from.id));
      await ctx.answerCallbackQuery({ text: "Cancelled." });
      await ctx.editMessageText("Sign-in cancelled.").catch(() => undefined);
      return;
    }
    const ok = await deps.loginRepo.confirm(id, {
      id: ctx.from.id,
      first_name: ctx.from.first_name,
      last_name: ctx.from.last_name,
      username: ctx.from.username,
    });
    log("info", "telegram.login.confirm", { ok });
    if (!ok) {
      await ctx.answerCallbackQuery({ text: "This sign-in request has expired. Start again on the website." });
      return;
    }
    await ctx.answerCallbackQuery({ text: "Signed in!" });
    await ctx.editMessageText("✅ You're signed in. Go back to your browser.").catch(() => undefined);
  });

  // ── Callback: "pdf:<sheetId>" ─────────────────────────────────────────
  bot.callbackQuery(/^pdf:([A-Za-z0-9_-]{1,60})$/, async (ctx) => {
    if (!ctx.account || !ctx.chat) {
      await ctx.answerCallbackQuery({ text: "Connect your account first: send /start." });
      return;
    }
    const sheetId = ctx.match[1];
    const result = await requestSheetPdf(
      { repo: deps.repo, enqueue: deps.enqueue },
      { userId: ctx.account.userId, sheetId, deliverToTelegram: true },
    );
    if (result.status === "not_found") {
      await ctx.answerCallbackQuery({ text: "That chord sheet no longer exists." });
      return;
    }
    if (result.status === "ready") {
      await ctx.answerCallbackQuery({ text: "Sending your PDF…" });
      await sendPdfDocument(ctx.api, deps.storage, ctx.chat.id, result.file);
      return;
    }
    await ctx.answerCallbackQuery({
      text: result.alreadyRunning ? "Your PDF is already being made." : "Making your PDF. I'll send it here when it's ready.",
    });
  });

  bot.on("callback_query", (ctx) => ctx.answerCallbackQuery());

  bot.catch((err) => {
    const e = err.error;
    log("error", "telegram.update.failed", {
      updateId: err.ctx.update.update_id,
      error: e instanceof GrammyError ? `${e.method}: ${e.description}` : e instanceof Error ? e.message : String(e),
    });
  });

  return bot;
}
