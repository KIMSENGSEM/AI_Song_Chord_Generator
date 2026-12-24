"use client";

import { useEffect, useRef, useState } from "react";
import { signIn } from "next-auth/react";
import { Button } from "@/components/ui/button";

type Phase = "idle" | "starting" | "waiting" | "signing-in" | "expired" | "error";

const POLL_MS = 2000;

/**
 * "Log in with Telegram" through the bot: opens t.me/<bot>?start=login_…, the user taps Confirm in
 * the bot, and this page signs in. Needs no BotFather /setdomain (unlike the Login Widget).
 */
export function TelegramBotLoginButton({ callbackUrl, botUsername }: { callbackUrl: string; botUsername: string }) {
  const [phase, setPhase] = useState<Phase>("idle");
  const [deepLink, setDeepLink] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);

  async function poll() {
    try {
      const res = await fetch("/api/telegram/login/status", { cache: "no-store" });
      const { status } = (await res.json()) as { status: string };
      if (status === "confirmed") {
        setPhase("signing-in");
        await signIn("telegram-bot", { redirectTo: callbackUrl });
        return;
      }
      if (status !== "pending") {
        setPhase("expired");
        return;
      }
    } catch {
      // Network blip: keep polling.
    }
    timer.current = setTimeout(poll, POLL_MS);
  }

  async function start() {
    if (timer.current) clearTimeout(timer.current);
    setPhase("starting");
    setMessage(null);
    // Open the tab synchronously (inside the click) so popup blockers allow it; navigate it after.
    const tab = window.open("about:blank", "_blank");
    try {
      const res = await fetch("/api/telegram/login/start", { method: "POST" });
      const body = (await res.json()) as { deepLink?: string; error?: { message?: string } };
      if (!res.ok || !body.deepLink) throw new Error(body.error?.message ?? "Could not start Telegram sign-in.");
      setDeepLink(body.deepLink);
      if (tab) tab.location.href = body.deepLink;
      else window.location.href = body.deepLink;
      setPhase("waiting");
      timer.current = setTimeout(poll, POLL_MS);
    } catch (e) {
      tab?.close();
      setMessage(e instanceof Error ? e.message : "Could not start Telegram sign-in.");
      setPhase("error");
    }
  }

  if (phase === "waiting" || phase === "signing-in") {
    return (
      <div className="space-y-2 rounded-lg border bg-muted/40 px-3 py-3 text-center text-sm" aria-live="polite">
        {phase === "signing-in" ? (
          <p className="font-medium">Signing you in…</p>
        ) : (
          <>
            <p className="font-medium">Confirm in Telegram</p>
            <p className="text-muted-foreground">
              In the chat with @{botUsername.replace(/^@/, "")}, tap <span className="font-medium">Start</span>, then{" "}
              <span className="font-medium">Confirm</span>. This page signs you in automatically.
            </p>
            {deepLink && (
              <a href={deepLink} target="_blank" rel="noopener noreferrer" className="font-medium text-primary underline-offset-4 hover:underline">
                Open Telegram again
              </a>
            )}
          </>
        )}
      </div>
    );
  }

  return (
    <div className="space-y-2">
      <Button type="button" className="h-10 w-full bg-[#229ED9] text-white hover:bg-[#1c8cc2]" onClick={start} disabled={phase === "starting"}>
        {phase === "starting" ? "Opening Telegram…" : "Log in with Telegram"}
      </Button>
      {phase === "expired" && (
        <p role="alert" className="text-center text-sm text-muted-foreground">
          That sign-in request expired or was cancelled. Try again.
        </p>
      )}
      {phase === "error" && message && (
        <p role="alert" className="text-center text-sm text-destructive">
          {message}
        </p>
      )}
    </div>
  );
}
