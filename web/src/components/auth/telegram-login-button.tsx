"use client";

import { useEffect, useRef, useState } from "react";
import { signIn } from "next-auth/react";

type TelegramAuthUser = Record<string, string | number | undefined>;

declare global {
  interface Window {
    onTelegramAuth?: (user: TelegramAuthUser) => void;
  }
}

/**
 * Renders the official Telegram Login Widget. The signed payload is posted to the
 * "telegram" credentials provider, which verifies the hash server-side.
 * The bot's domain must be set with @BotFather → /setdomain.
 */
export function TelegramLoginButton({ botUsername, callbackUrl }: { botUsername: string; callbackUrl: string }) {
  const container = useRef<HTMLDivElement>(null);
  const [pending, setPending] = useState(false);

  useEffect(() => {
    window.onTelegramAuth = (user) => {
      setPending(true);
      const credentials = Object.fromEntries(
        Object.entries(user)
          .filter(([, v]) => v !== undefined)
          .map(([k, v]) => [k, String(v)]),
      );
      void signIn("telegram", { ...credentials, redirectTo: callbackUrl });
    };

    const script = document.createElement("script");
    script.src = "https://telegram.org/js/telegram-widget.js?22";
    script.async = true;
    script.setAttribute("data-telegram-login", botUsername);
    script.setAttribute("data-size", "large");
    script.setAttribute("data-radius", "10");
    script.setAttribute("data-request-access", "write"); // lets the bot message the user (job status, PDFs)
    script.setAttribute("data-onauth", "onTelegramAuth(user)");
    const node = container.current;
    node?.appendChild(script);

    return () => {
      delete window.onTelegramAuth;
      if (node) node.innerHTML = "";
    };
  }, [botUsername, callbackUrl]);

  return (
    <div className="flex min-h-10 justify-center" aria-busy={pending}>
      {pending ? <p className="text-sm text-muted-foreground">Signing you in…</p> : <div ref={container} />}
    </div>
  );
}
