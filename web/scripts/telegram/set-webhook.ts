/**
 * Register the production webhook and the bot's command menu.
 *   npm run bot:set-webhook                 → {APP_URL}/api/telegram/webhook
 *   npm run bot:set-webhook -- --url https://example.com/api/telegram/webhook
 *   npm run bot:set-webhook -- --delete     → remove the webhook (e.g. to use bot:dev)
 * Requires TELEGRAM_BOT_TOKEN and TELEGRAM_WEBHOOK_SECRET. The URL must be public HTTPS.
 */
import { Api } from "grammy";

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

async function main() {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  const secret = process.env.TELEGRAM_WEBHOOK_SECRET;
  const apiRoot = (process.env.TELEGRAM_API_ROOT || "https://api.telegram.org").replace(/\/+$/, "");
  if (!token) throw new Error("TELEGRAM_BOT_TOKEN is not set");
  const api = new Api(token, { apiRoot });

  if (process.argv.includes("--delete")) {
    await api.deleteWebhook();
    console.log("Webhook deleted.");
    return;
  }

  if (!secret || !/^[A-Za-z0-9_-]{16,256}$/.test(secret)) {
    throw new Error("TELEGRAM_WEBHOOK_SECRET must be 16-256 chars of A-Z a-z 0-9 _ -");
  }
  const appUrl = (process.env.APP_URL || "").replace(/\/+$/, "");
  const url = arg("url") ?? `${appUrl}/api/telegram/webhook`;
  if (!url.startsWith("https://")) throw new Error(`Webhook URL must be https (got ${url}). Set APP_URL or pass --url.`);

  await api.setWebhook(url, {
    secret_token: secret,
    allowed_updates: ["message", "callback_query"],
    drop_pending_updates: false,
    max_connections: 40,
  });
  await api.setMyCommands([
    { command: "start", description: "Connect your account and open the app" },
    { command: "library", description: "Your latest songs and chord sheets" },
    { command: "help", description: "How to use the bot" },
  ]);
  if (appUrl.startsWith("https://")) {
    await api.setChatMenuButton({ menu_button: { type: "web_app", text: "Open app", web_app: { url: `${appUrl}/tg` } } });
  }
  const info = await api.getWebhookInfo();
  console.log(`Webhook set: ${info.url} (pending updates: ${info.pending_update_count})`);
  if (info.last_error_message) console.log(`Last delivery error: ${info.last_error_message}`);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
