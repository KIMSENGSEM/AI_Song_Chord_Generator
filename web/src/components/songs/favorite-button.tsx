"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Star } from "lucide-react";
import { Button } from "@/components/ui/button";
import { apiFetch } from "@/lib/client-api";

/** Star toggle for a song or chord sheet. Optimistic; reverts and reports on failure. */
export function FavoriteButton({
  target,
  initial,
  label,
}: {
  target: { songId: string } | { chordSheetId: string };
  initial: boolean;
  label: string;
}) {
  const [on, setOn] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const router = useRouter();

  const toggle = () => {
    const next = !on;
    setOn(next);
    setError(null);
    startTransition(async () => {
      try {
        await apiFetch("/api/favorites", { method: next ? "POST" : "DELETE", json: target });
        router.refresh();
      } catch (err) {
        setOn(!next);
        setError(err instanceof Error ? err.message : "Could not update favorites.");
      }
    });
  };

  return (
    <span className="inline-flex items-center gap-1">
      <Button
        variant="ghost"
        size="icon-sm"
        onClick={toggle}
        disabled={pending}
        aria-pressed={on}
        aria-label={on ? `Remove ${label} from favorites` : `Add ${label} to favorites`}
        title={error ?? (on ? "Remove from favorites" : "Add to favorites")}
      >
        <Star className={on ? "fill-amber-400 text-amber-500" : "text-muted-foreground"} aria-hidden />
      </Button>
      {error && <span className="sr-only" role="alert">{error}</span>}
    </span>
  );
}
