/**
 * Mini App session rules (used by the `telegram-miniapp` provider in src/auth.ts and by
 * POST /api/telegram/miniapp/session).
 *
 * initData is signed by Telegram when the Mini App opens; it is only exchanged for a session right
 * after launch, so a short freshness window limits replay of a leaked initData string.
 */
export const MINIAPP_INIT_DATA_MAX_AGE_SECONDS = 60 * 60;
export const MINIAPP_PROVIDER_ID = "telegram-miniapp";
/** Telegram caps initData well below this; anything larger is not genuine. */
export const MAX_INIT_DATA_LENGTH = 8192;

/** Auth.js session cookie names (plain http in dev, __Secure- prefix on https), incl. chunks ".0", ".1"… */
export function isSessionCookieName(name: string): boolean {
  return /^(__Secure-)?authjs\.session-token(\.\d+)?$/.test(name);
}
