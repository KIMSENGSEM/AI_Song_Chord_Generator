"use client";

import { useSyncExternalStore } from "react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { cn } from "@/lib/utils";
import {
  DEFAULT_EXPORT_ORIENTATION,
  EXPORT_ORIENTATION_KEY,
  readExportOrientation,
  writeExportOrientation,
  type ExportOrientation,
} from "../preferences";

function subscribe(cb: () => void) {
  const onStorage = (e: StorageEvent) => e.key === EXPORT_ORIENTATION_KEY && cb();
  window.addEventListener("storage", onStorage);
  window.addEventListener("chords:preferences", cb);
  return () => {
    window.removeEventListener("storage", onStorage);
    window.removeEventListener("chords:preferences", cb);
  };
}

const OPTIONS: { value: ExportOrientation; label: string }[] = [
  { value: "PORTRAIT", label: "Portrait" },
  { value: "LANDSCAPE", label: "Landscape" },
];

/** Default PDF/PNG orientation. Stored in this browser only (localStorage) until account preferences exist. */
export function ExportPreferences() {
  const value = useSyncExternalStore(subscribe, readExportOrientation, () => DEFAULT_EXPORT_ORIENTATION);
  return (
    <Card>
      <CardHeader>
        <CardTitle>Export</CardTitle>
        <CardDescription>Default page orientation for new PDF and PNG exports. Saved on this device only.</CardDescription>
      </CardHeader>
      <CardContent>
        <div role="radiogroup" aria-label="Default orientation" className="inline-flex rounded-lg border p-1">
          {OPTIONS.map((o) => (
            <button
              key={o.value}
              type="button"
              role="radio"
              aria-checked={value === o.value}
              onClick={() => writeExportOrientation(o.value)}
              className={cn(
                "rounded-md px-4 py-1.5 text-sm font-medium transition-colors",
                value === o.value ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:bg-muted",
              )}
            >
              {o.label}
            </button>
          ))}
        </div>
      </CardContent>
    </Card>
  );
}
