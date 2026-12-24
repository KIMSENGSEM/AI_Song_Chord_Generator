import type { Metadata } from "next";
import { WifiOff } from "lucide-react";
import { Brand } from "@/components/brand";
import { RetryButton } from "./retry-button";

export const metadata: Metadata = { title: "Offline", robots: { index: false } };

/**
 * Fallback the service worker serves when a page is requested offline and was never cached.
 * Static (no session or data): precached at service-worker install.
 */
export default function OfflinePage() {
  return (
    <main className="flex min-h-dvh flex-col items-center justify-center gap-6 px-6 text-center">
      <Brand />
      <span className="flex size-14 items-center justify-center rounded-full bg-accent text-accent-foreground">
        <WifiOff className="size-6" aria-hidden />
      </span>
      <div className="max-w-sm">
        <h1 className="text-xl font-semibold tracking-tight">You&apos;re offline</h1>
        <p className="mt-2 text-muted-foreground">
          This page isn&apos;t saved on this device. Songs and chord sheets you opened while online are still available.
        </p>
      </div>
      <div className="flex flex-wrap justify-center gap-2">
        <RetryButton />
        {/* Plain <a> on purpose: a full navigation goes through the service worker's page cache, while a
            client-side <Link> would fetch an RSC payload the worker does not cache. */}
        {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
        <a href="/songs" className="rounded-lg border px-4 py-2 text-sm font-medium hover:bg-muted">
          My songs
        </a>
        {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
        <a href="/sheets" className="rounded-lg border px-4 py-2 text-sm font-medium hover:bg-muted">
          Chord sheets
        </a>
      </div>
    </main>
  );
}
