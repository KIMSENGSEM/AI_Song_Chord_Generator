/** Minimal typings for the parts of https://telegram.org/js/telegram-web-app.js the Mini App uses. */
export interface TelegramBottomButton {
  setText(text: string): TelegramBottomButton;
  show(): TelegramBottomButton;
  hide(): TelegramBottomButton;
  enable(): TelegramBottomButton;
  disable(): TelegramBottomButton;
  showProgress(leaveActive?: boolean): TelegramBottomButton;
  hideProgress(): TelegramBottomButton;
  onClick(cb: () => void): TelegramBottomButton;
  offClick(cb: () => void): TelegramBottomButton;
}

export interface TelegramWebApp {
  initData: string;
  initDataUnsafe: { start_param?: string; user?: { id: number; first_name: string } };
  version: string;
  platform: string;
  colorScheme: "light" | "dark";
  ready(): void;
  expand(): void;
  isVersionAtLeast(version: string): boolean;
  BackButton: { show(): void; hide(): void; onClick(cb: () => void): void; offClick(cb: () => void): void };
  MainButton: TelegramBottomButton;
  HapticFeedback?: { notificationOccurred(type: "error" | "success" | "warning"): void };
  openLink(url: string): void;
  downloadFile?(params: { url: string; file_name: string }, cb?: (accepted: boolean) => void): void;
  showAlert(message: string, cb?: () => void): void;
}

declare global {
  interface Window {
    Telegram?: { WebApp?: TelegramWebApp };
  }
}

/** The WebApp object when running inside Telegram with signed initData; otherwise null. */
export function getWebApp(): TelegramWebApp | null {
  if (typeof window === "undefined") return null;
  const wa = window.Telegram?.WebApp;
  return wa && wa.initData ? wa : null;
}

/** Wait for telegram-web-app.js to load (it is injected after hydration). */
export function waitForWebApp(timeoutMs = 4000): Promise<TelegramWebApp | null> {
  return new Promise((resolve) => {
    const started = Date.now();
    const tick = () => {
      const loaded = typeof window !== "undefined" && window.Telegram?.WebApp;
      if (loaded) return resolve(getWebApp());
      if (Date.now() - started > timeoutMs) return resolve(null);
      setTimeout(tick, 50);
    };
    tick();
  });
}

/** Map a Mini App start parameter (t.me/<bot>/<app>?startapp=…) to a /tg route. */
export function routeForStartParam(param: string | undefined): string | null {
  if (!param) return null;
  const m = /^(song|sheet)_([A-Za-z0-9]{1,40})$/.exec(param);
  if (m) return m[1] === "song" ? `/tg/songs/${m[2]}` : `/tg/sheets/${m[2]}`;
  if (param === "upload") return "/tg/upload";
  return null;
}
