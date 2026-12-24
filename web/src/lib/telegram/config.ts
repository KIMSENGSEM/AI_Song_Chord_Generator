import "server-only";
import { env } from "@/lib/env";

export const DEFAULT_TELEGRAM_API_ROOT = "https://api.telegram.org";

export interface TelegramConfig {
  token: string;
  /** Bot username without "@", used for t.me deep links. */
  botUsername: string;
  /** Secret Telegram echoes in X-Telegram-Bot-Api-Secret-Token. Unset = webhook disabled. */
  webhookSecret?: string;
  /** Bot API root, e.g. https://api.telegram.org or a local/fake server. No trailing slash. */
  apiRoot: string;
  /** Public base URL of the web app, no trailing slash. */
  appUrl: string;
}

/** Bot configuration from the environment, or null when the bot is not configured. */
export function telegramConfig(): TelegramConfig | null {
  const e = env();
  if (!e.TELEGRAM_BOT_TOKEN || !e.NEXT_PUBLIC_TELEGRAM_BOT_USERNAME) return null;
  return {
    token: e.TELEGRAM_BOT_TOKEN,
    botUsername: e.NEXT_PUBLIC_TELEGRAM_BOT_USERNAME.replace(/^@/, ""),
    webhookSecret: e.TELEGRAM_WEBHOOK_SECRET,
    apiRoot: (e.TELEGRAM_API_ROOT ?? DEFAULT_TELEGRAM_API_ROOT).replace(/\/+$/, ""),
    appUrl: e.APP_URL.replace(/\/+$/, ""),
  };
}
