/**
 * Local development: run the bot with long polling (no public HTTPS URL needed).
 *   npm run bot:dev
 * Uses the same handlers, DB, storage and queue as the webhook. Long polling and a webhook can't be
 * active at the same time, so this deletes any registered webhook first (re-register with
 * `npm run bot:set-webhook` when you deploy). Stop with Ctrl+C.
 */
import { getBot } from "@/lib/telegram/server";

async function main() {
  const bot = await getBot();
  if (!bot) {
    console.error("TELEGRAM_BOT_TOKEN and NEXT_PUBLIC_TELEGRAM_BOT_USERNAME must be set (see .env.example).");
    process.exit(1);
  }
  await bot.api.deleteWebhook({ drop_pending_updates: false });
  const stop = () => void bot.stop();
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  console.log(`@${bot.botInfo.username} is polling for updates. Ctrl+C to stop.`);
  await bot.start({ allowed_updates: ["message", "callback_query"] });
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
