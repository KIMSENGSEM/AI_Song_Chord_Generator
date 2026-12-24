/**
 * Client-side user preferences (Channels team, /settings).
 * Stored in localStorage for now — per browser, not synced across devices — until the schema has a
 * user-preferences table. The Sheets team can read the default with `readExportOrientation()` when
 * creating an export: import { readExportOrientation } from "@/app/(app)/settings/preferences".
 */
export type ExportOrientation = "PORTRAIT" | "LANDSCAPE";
export const EXPORT_ORIENTATION_KEY = "chords:export-orientation";
export const DEFAULT_EXPORT_ORIENTATION: ExportOrientation = "PORTRAIT";

export function readExportOrientation(): ExportOrientation {
  try {
    const v = window.localStorage.getItem(EXPORT_ORIENTATION_KEY);
    return v === "LANDSCAPE" || v === "PORTRAIT" ? v : DEFAULT_EXPORT_ORIENTATION;
  } catch {
    return DEFAULT_EXPORT_ORIENTATION; // storage disabled (private mode, embedded webview)
  }
}

export function writeExportOrientation(value: ExportOrientation): void {
  try {
    window.localStorage.setItem(EXPORT_ORIENTATION_KEY, value);
  } catch {
    return;
  }
  window.dispatchEvent(new Event("chords:preferences"));
}
