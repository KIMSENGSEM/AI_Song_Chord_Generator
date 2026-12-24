"use client";

import { useSyncExternalStore } from "react";

/**
 * `beforeinstallprompt` capture (Chromium-based browsers only; Safari/iOS have no install API, users
 * use Share → Add to Home Screen). The event fires early, so the listener is attached at module load.
 */
interface BeforeInstallPromptEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

type Snapshot = { canInstall: boolean; installed: boolean };

let deferred: BeforeInstallPromptEvent | null = null;
let snapshot: Snapshot = { canInstall: false, installed: false };
const listeners = new Set<() => void>();

function set(next: Partial<Snapshot>) {
  snapshot = { ...snapshot, ...next };
  listeners.forEach((l) => l());
}

if (typeof window !== "undefined") {
  const standalone =
    window.matchMedia?.("(display-mode: standalone)").matches ||
    (navigator as Navigator & { standalone?: boolean }).standalone === true;
  if (standalone) snapshot = { canInstall: false, installed: true };
  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault(); // keep it for our own button instead of the mini-infobar
    deferred = e as BeforeInstallPromptEvent;
    set({ canInstall: true });
  });
  window.addEventListener("appinstalled", () => {
    deferred = null;
    set({ canInstall: false, installed: true });
  });
}

const SERVER: Snapshot = { canInstall: false, installed: false };

export function useInstallPrompt() {
  const state = useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => snapshot,
    () => SERVER,
  );
  return {
    ...state,
    async promptInstall(): Promise<"accepted" | "dismissed" | "unavailable"> {
      if (!deferred) return "unavailable";
      const e = deferred;
      deferred = null;
      set({ canInstall: false });
      await e.prompt();
      const { outcome } = await e.userChoice;
      if (outcome === "accepted") set({ installed: true });
      return outcome;
    },
  };
}

export function isIosSafari(): boolean {
  if (typeof navigator === "undefined") return false;
  return /iPad|iPhone|iPod/.test(navigator.userAgent);
}
