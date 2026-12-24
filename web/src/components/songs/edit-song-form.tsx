"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Loader2, Pencil } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { apiFetch } from "@/lib/client-api";

/** Title + artist heading with inline editing (PATCH /api/songs/:id). */
export function EditableSongHeading({ songId, title, artist }: { songId: string; title: string; artist: string | null }) {
  const [editing, setEditing] = useState(false);
  const [t, setT] = useState(title);
  const [a, setA] = useState(artist ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const router = useRouter();

  if (!editing) {
    return (
      <div className="flex min-w-0 items-start gap-2">
        <div className="min-w-0">
          <h1 className="truncate text-2xl font-semibold tracking-tight">{title}</h1>
          <p className="mt-1 text-muted-foreground">{artist ?? "Unknown artist"}</p>
        </div>
        <Button variant="ghost" size="icon-sm" onClick={() => setEditing(true)} aria-label="Edit title and artist">
          <Pencil aria-hidden />
        </Button>
      </div>
    );
  }

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!t.trim()) return setError("Title is required.");
    setBusy(true);
    setError(null);
    try {
      await apiFetch(`/api/songs/${songId}`, { method: "PATCH", json: { title: t.trim(), artist: a.trim() || null } });
      setEditing(false);
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={save} className="flex w-full max-w-xl flex-col gap-3">
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="edit-title">Title</Label>
          <Input id="edit-title" value={t} onChange={(e) => setT(e.target.value)} maxLength={200} autoFocus />
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="edit-artist">Artist</Label>
          <Input id="edit-artist" value={a} onChange={(e) => setA(e.target.value)} maxLength={200} />
        </div>
      </div>
      {error && <p className="text-sm text-destructive" role="alert">{error}</p>}
      <div className="flex gap-2">
        <Button type="submit" disabled={busy}>
          {busy && <Loader2 className="animate-spin" aria-hidden />} Save
        </Button>
        <Button type="button" variant="ghost" onClick={() => { setEditing(false); setT(title); setA(artist ?? ""); }}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
