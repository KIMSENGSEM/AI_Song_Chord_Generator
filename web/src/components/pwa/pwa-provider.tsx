"use client";

import { useEffect, useRef, useState } from "react";
import { usePathname } from "next/navigation";
import { RefreshCw, X } from "lucide-react";
import "./install-prompt"; // attach beforeinstallprompt listener as early as possible

/**
 * Registers /sw.js, shows an "update available" prompt when a new worker is waiting, and tells the
 * worker who is signed in so it can wipe cached private pages on sign-out or user switch.
 * Rendered once from the root layout. Skipped inside the Telegram Mini App (/tg).
 */
const PUBLIC_PATHS = new Set(["/", "/login"]);

async function hashUserId(id: string): Promise<string> {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`sw-user:${id}`));
  return Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** Ask Auth.js who is signed in (never cached by the worker) and pass a hash of the id to the worker. */
async function syncUser(sw: ServiceWorker | null | undefined) {
  if (!sw) return;
  try {
    const res = await fetch("/api/auth/session", { cache: "no-store", credentials: "same-origin" });
    const session = res.ok ? ((await res.json()) as { user?: { id?: string } } | null) : null;
    const id = session?.user?.id;
    sw.postMessage({ type: "SET_USER", user: id ? await hashUserId(id) : null });
  } catch {
    // Offline: keep the current cache owner.
  }
}

export function PwaProvider() {
  const pathname = usePathname();
  const [waiting, setWaiting] = useState<ServiceWorker | null>(null);
  const [dismissed, setDismissed] = useState(false);
  const reloading = useRef(false);
  const synced = useRef(false);
  const inMiniApp = pathname.startsWith("/tg");

  useEffect(() => {
    // In `next dev` the worker would serve stale /_next/static chunks; opt in with NEXT_PUBLIC_ENABLE_SW_IN_DEV=1.
    const enabled = process.env.NODE_ENV === "production" || process.env.NEXT_PUBLIC_ENABLE_SW_IN_DEV === "1";
    if (inMiniApp || !enabled || !("serviceWorker" in navigator)) return;
    let cancelled = false;

    const onControllerChange = () => {
      if (reloading.current) return;
      reloading.current = true;
      window.location.reload();
    };
    navigator.serviceWorker.addEventListener("controllerchange", onControllerChange);

    navigator.serviceWorker
      .register("/sw.js", { scope: "/", updateViaCache: "none" })
      .then((reg) => {
        if (cancelled) return;
        if (reg.waiting && navigator.serviceWorker.controller) setWaiting(reg.waiting);
        reg.addEventListener("updatefound", () => {
          const installing = reg.installing;
          installing?.addEventListener("statechange", () => {
            // "installed" with an existing controller = an update is ready (first install has no controller).
            if (installing.state === "installed" && navigator.serviceWorker.controller) setWaiting(installing);
          });
        });
        return navigator.serviceWorker.ready.then((ready) => {
          if (!cancelled && !synced.current) {
            synced.current = true;
            void syncUser(ready.active);
          }
        });
      })
      .catch(() => undefined);

    // Check for a new version when the tab becomes visible again.
    const onVisible = () => {
      if (document.visibilityState === "visible") void navigator.serviceWorker.getRegistration().then((r) => r?.update());
    };
    document.addEventListener("visibilitychange", onVisible);

    return () => {
      cancelled = true;
      navigator.serviceWorker.removeEventListener("controllerchange", onControllerChange);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [inMiniApp]);

  // After a soft navigation to a public page (e.g. the redirect that follows sign-out), re-check the user.
  useEffect(() => {
    if (inMiniApp || !synced.current || !PUBLIC_PATHS.has(pathname) || !("serviceWorker" in navigator)) return;
    void navigator.serviceWorker.ready.then((reg) => syncUser(reg.active));
  }, [pathname, inMiniApp]);

  if (!waiting || dismissed || inMiniApp) return null;
  return (
    <div
      role="status"
      className="fixed inset-x-4 bottom-4 z-50 mx-auto flex max-w-md items-center gap-3 rounded-xl border bg-card p-3 text-sm shadow-lg"
    >
      <RefreshCw className="size-4 shrink-0 text-primary" aria-hidden />
      <span className="flex-1">A new version of the app is available.</span>
      <button
        type="button"
        className="rounded-lg bg-primary px-3 py-1.5 font-medium text-primary-foreground"
        onClick={() => waiting.postMessage({ type: "SKIP_WAITING" })}
      >
        Reload
      </button>
      <button type="button" aria-label="Dismiss" className="rounded-lg p-1 text-muted-foreground hover:bg-muted" onClick={() => setDismissed(true)}>
        <X className="size-4" aria-hidden />
      </button>
    </div>
  );
}
