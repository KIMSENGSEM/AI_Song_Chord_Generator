"use client";

import { useEffect, useState, useTransition } from "react";
import { Send } from "lucide-react";
import { Button, buttonVariants } from "@/components/ui/button";
import { createTelegramLink, disconnectTelegramAction } from "../actions";

/** Issues a 10-minute deep link (t.me/<bot>?start=link_…) and shows it as a button. */
export function ConnectTelegram() {
  const [pending, start] = useTransition();
  const [link, setLink] = useState<{ url: string; expiresAt: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (!link) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [link]);

  const expired = link != null && now >= link.expiresAt;
  const minutesLeft = link ? Math.max(0, Math.ceil((link.expiresAt - now) / 60000)) : 0;

  return (
    <div className="flex flex-col gap-3">
      {link && !expired ? (
        <>
          <a href={link.url} target="_blank" rel="noreferrer" className={buttonVariants({ size: "lg", className: "w-fit" })}>
            <Send /> Open Telegram to connect
          </a>
          <p className="text-muted-foreground">
            Telegram opens the bot; press <strong>Start</strong> to finish. The link works once and expires in {minutesLeft} min. Reload this
            page afterwards.
          </p>
        </>
      ) : (
        <Button
          size="lg"
          className="w-fit"
          disabled={pending}
          onClick={() =>
            start(async () => {
              setError(null);
              const res = await createTelegramLink();
              if (res.ok) {
                setNow(Date.now());
                setLink({ url: res.url, expiresAt: new Date(res.expiresAt).getTime() });
              } else setError(res.error);
            })
          }
        >
          <Send /> {expired ? "Link expired: get a new one" : pending ? "Creating link…" : "Connect Telegram"}
        </Button>
      )}
      {error && (
        <p className="text-destructive" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

export function DisconnectTelegram() {
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  return (
    <div className="flex flex-col gap-2">
      <Button
        variant="outline"
        className="w-fit"
        disabled={pending}
        onClick={() =>
          start(async () => {
            if (!window.confirm("Disconnect Telegram? The bot will stop messaging you.")) return;
            const res = await disconnectTelegramAction();
            if (!res.ok) setError(res.error);
          })
        }
      >
        {pending ? "Disconnecting…" : "Disconnect Telegram"}
      </Button>
      {error && (
        <p className="text-destructive" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
