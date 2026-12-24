import { Suspense } from "react";
import type { Metadata } from "next";
import { getSession } from "@/auth";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { getTelegramConnection } from "@/lib/telegram/account";
import { isTelegramConfigured } from "@/lib/env";
import { ConnectTelegram, DisconnectTelegram } from "./_components/telegram-connect";
import { ExportPreferences } from "./_components/export-preferences";
import { InstallApp } from "./_components/install-app";

export const metadata: Metadata = { title: "Settings" };

export default function SettingsPage() {
  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-6">
      <h1 className="text-2xl font-semibold tracking-tight">Settings</h1>
      <Suspense fallback={<Skeleton className="h-40" />}>
        <TelegramCard />
      </Suspense>
      <InstallApp />
      <ExportPreferences />
    </div>
  );
}

async function TelegramCard() {
  const session = await getSession();
  const userId = session!.user.id; // guaranteed by (app)/layout
  const configured = isTelegramConfigured();
  const tg = await getTelegramConnection(userId);
  const botUsername = process.env.NEXT_PUBLIC_TELEGRAM_BOT_USERNAME?.replace(/^@/, "");

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          Telegram
          {tg.connected ? <Badge>Connected</Badge> : <Badge variant="outline">Not connected</Badge>}
        </CardTitle>
        <CardDescription>
          Send songs to the bot from your phone, get a message when the chords are ready, and receive chord PDFs in the chat.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4 text-sm">
        {!configured ? (
          <p className="text-muted-foreground">The Telegram bot is not set up on this server.</p>
        ) : tg.connected ? (
          <>
            <div className="grid gap-2">
              <Row label="Account">{tg.username ? `@${tg.username}` : (tg.firstName ?? "Connected")}</Row>
              <Row label="Bot messages">
                {tg.botStarted ? (
                  <Badge variant="secondary">On</Badge>
                ) : (
                  <span className="text-muted-foreground">
                    Open{" "}
                    <a className="font-medium text-primary underline-offset-4 hover:underline" href={`https://t.me/${botUsername}`} target="_blank" rel="noreferrer">
                      @{botUsername}
                    </a>{" "}
                    and press Start
                  </span>
                )}
              </Row>
            </div>
            {tg.canDisconnect ? (
              <DisconnectTelegram />
            ) : (
              <p className="text-muted-foreground">Telegram is your only sign-in method, so it can&apos;t be disconnected.</p>
            )}
          </>
        ) : (
          <ConnectTelegram />
        )}
      </CardContent>
    </Card>
  );
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-4">
      <span className="text-muted-foreground">{label}</span>
      <span>{children}</span>
    </div>
  );
}
