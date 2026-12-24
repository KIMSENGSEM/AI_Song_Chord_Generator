"use client";

import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import { routeForStartParam, waitForWebApp, type TelegramWebApp } from "../_lib/webapp";

type Status = "loading" | "signed_in" | "outside_telegram" | "error";

interface MiniAppState {
  status: Status;
  error: string | null;
  webApp: TelegramWebApp | null;
  retry: () => void;
}

const MiniAppContext = createContext<MiniAppState>({ status: "loading", error: null, webApp: null, retry: () => undefined });

export const useMiniApp = () => useContext(MiniAppContext);

const ROOT_PATHS = new Set(["/tg", "/tg/library"]);

/**
 * Client shell for every /tg page:
 *  - waits for telegram-web-app.js, calls ready()/expand()
 *  - exchanges initData for a session once per app open (POST /api/telegram/miniapp/session), then
 *    refreshes the server components so they render with the new cookie
 *  - honours the start parameter (startapp=song_<id> | sheet_<id> | upload)
 *  - drives Telegram's native BackButton
 * Colours come from Telegram's --tg-theme-* CSS variables (see layout.tsx).
 */
export function MiniAppShell({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const [state, setState] = useState<Omit<MiniAppState, "retry">>({ status: "loading", error: null, webApp: null });
  const startHandled = useRef(false);

  const signIn = useCallback(async () => {
    setState((s) => ({ ...s, status: "loading", error: null }));
    const wa = await waitForWebApp();
    if (!wa) {
      setState({ status: "outside_telegram", error: null, webApp: null });
      return;
    }
    wa.ready();
    wa.expand();
    try {
      const res = await fetch("/api/telegram/miniapp/session", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ initData: wa.initData }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
        setState({ status: "error", error: body?.error?.message ?? `Sign-in failed (${res.status})`, webApp: wa });
        return;
      }
      setState({ status: "signed_in", error: null, webApp: wa });
      // The start parameter applies once per Mini App launch (it stays in initData across reloads).
      let target: string | null = null;
      if (!startHandled.current && !sessionStorage.getItem("tg:start-handled")) {
        target = routeForStartParam(wa.initDataUnsafe.start_param);
        sessionStorage.setItem("tg:start-handled", "1");
      }
      startHandled.current = true;
      if (target) router.replace(target);
      else router.refresh();
    } catch {
      setState({ status: "error", error: "Network error. Check your connection.", webApp: wa });
    }
  }, [router]);

  useEffect(() => {
    // Async sign-in on mount; state updates happen after awaits, not synchronously in the effect.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void signIn();
  }, [signIn]);

  // Native BackButton on inner screens.
  useEffect(() => {
    const wa = state.webApp;
    if (!wa) return;
    if (ROOT_PATHS.has(pathname)) {
      wa.BackButton.hide();
      return;
    }
    const back = () => (window.history.length > 1 ? router.back() : router.push("/tg/library"));
    wa.BackButton.onClick(back);
    wa.BackButton.show();
    return () => wa.BackButton.offClick(back);
  }, [pathname, router, state.webApp]);

  return <MiniAppContext.Provider value={{ ...state, retry: () => void signIn() }}>{children}</MiniAppContext.Provider>;
}

/** Shown by server pages when there is no session yet. */
export function NeedsSession() {
  const { status, error, retry } = useMiniApp();
  if (status === "outside_telegram") {
    return (
      <div className="flex flex-col gap-3 py-10 text-center">
        <p className="font-medium">Open this inside Telegram</p>
        <p className="text-sm text-muted-foreground">This is the Telegram Mini App. In a browser, use the web app instead.</p>
        <a href="/dashboard" className="text-sm font-medium text-primary underline-offset-4 hover:underline">
          Go to the web app
        </a>
      </div>
    );
  }
  if (status === "error") {
    return (
      <div className="flex flex-col items-center gap-3 py-10 text-center">
        <p className="font-medium">Couldn&apos;t sign you in</p>
        <p className="text-sm text-muted-foreground">{error}</p>
        <button type="button" onClick={retry} className="rounded-lg bg-primary px-4 py-2 text-sm font-medium text-primary-foreground">
          Try again
        </button>
      </div>
    );
  }
  return (
    <div className="py-10 text-center text-sm text-muted-foreground" aria-busy="true">
      Signing you in…
    </div>
  );
}

/** Telegram MainButton bound to a callback while mounted (no-op outside Telegram). */
export function useMainButton(opts: { text: string; visible: boolean; busy?: boolean; onClick: () => void }) {
  const { webApp } = useMiniApp();
  const { text, visible, busy, onClick } = opts;
  useEffect(() => {
    if (!webApp) return;
    const mb = webApp.MainButton;
    if (!visible) {
      mb.hide();
      return;
    }
    mb.setText(text);
    if (busy) mb.showProgress(false).disable();
    else mb.hideProgress().enable();
    mb.onClick(onClick);
    mb.show();
    return () => {
      mb.offClick(onClick);
      mb.hide();
    };
  }, [webApp, text, visible, busy, onClick]);
  return Boolean(webApp);
}
