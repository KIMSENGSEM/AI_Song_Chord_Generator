"use client";

import { useSyncExternalStore } from "react";
import { Download } from "lucide-react";
import { isIosSafari, useInstallPrompt } from "@/components/pwa/install-prompt";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";

const noop = () => () => undefined;

export function InstallApp() {
  const { canInstall, installed, promptInstall } = useInstallPrompt();
  const ios = useSyncExternalStore(noop, isIosSafari, () => false);

  return (
    <Card>
      <CardHeader>
        <CardTitle>Install the app</CardTitle>
        <CardDescription>Open Chord Generator from your home screen or dock, full screen, with your library available offline.</CardDescription>
      </CardHeader>
      <CardContent className="text-sm">
        {installed ? (
          <p className="text-muted-foreground">The app is installed on this device.</p>
        ) : canInstall ? (
          <Button size="lg" className="w-fit" onClick={() => void promptInstall()}>
            <Download /> Install app
          </Button>
        ) : ios ? (
          <p className="text-muted-foreground">
            On iPhone or iPad: tap <strong>Share</strong> in Safari, then <strong>Add to Home Screen</strong>.
          </p>
        ) : (
          <p className="text-muted-foreground">
            Your browser hasn&apos;t offered installation yet. In Chrome or Edge, use the install icon in the address bar or the browser
            menu → <strong>Install app</strong>.
          </p>
        )}
      </CardContent>
    </Card>
  );
}
