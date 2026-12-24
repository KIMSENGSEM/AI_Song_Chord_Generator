"use client";

import { useEffect, useRef, useState } from "react";
import { signIn } from "next-auth/react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { Send } from "lucide-react";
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
  const reduce = useReducedMotion();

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

  const waiting = phase === "waiting" || phase === "signing-in";

  return (
    <AnimatePresence mode="wait" initial={false}>
      {waiting ? (
        <motion.div
          key="waiting"
          initial={reduce ? false : { opacity: 0, y: 8 }}
          animate={{ opacity: 1, y: 0 }}
          exit={reduce ? undefined : { opacity: 0, y: -8 }}
          transition={{ duration: 0.22, ease: "easeOut" }}
          className="rounded-xl border bg-card px-4 py-4 text-sm"
          aria-live="polite"
        >
          <p className="flex items-center gap-2.5 font-medium">
            <span className="relative flex size-2.5">
              {!reduce && <span className="absolute inline-flex size-full animate-ping rounded-full bg-[#229ED9] opacity-60" />}
              <span className="relative inline-flex size-2.5 rounded-full bg-[#229ED9]" />
            </span>
            {phase === "signing-in" ? "Signing you in…" : "Waiting for you to confirm in Telegram"}
          </p>
          {phase === "waiting" && (
            <>
              <p className="mt-2 text-muted-foreground">
                In the chat with @{botUsername.replace(/^@/, "")}, tap <span className="font-medium text-foreground">Start</span>, then{" "}
                <span className="font-medium text-foreground">Confirm</span>. This page continues on its own.
              </p>
              {deepLink && (
                <a
                  href={deepLink}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="mt-3 inline-block font-medium text-primary underline-offset-4 hover:underline"
                >
                  Open Telegram again
                </a>
              )}
            </>
          )}
        </motion.div>
      ) : (
        <motion.div key="idle" initial={reduce ? false : { opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className="space-y-2">
          <Button
            type="button"
            className="press h-11 w-full rounded-xl bg-[#229ED9] text-[0.95rem] text-white hover:bg-[#1c8cc2]"
            onClick={start}
            disabled={phase === "starting"}
          >
            <Send className="size-4" aria-hidden />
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
        </motion.div>
      )}
    </AnimatePresence>
  );
}
