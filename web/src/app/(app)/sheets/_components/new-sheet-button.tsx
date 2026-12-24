"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Loader2, Plus } from "lucide-react";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { apiFetch } from "@/lib/client-api";

/** Create a blank chord sheet and open it in the editor. */
export function NewSheetButton() {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const router = useRouter();

  const create = async (form: FormData) => {
    const title = String(form.get("title") ?? "").trim();
    const artist = String(form.get("artist") ?? "").trim();
    if (!title) return setError("Give the sheet a title.");
    setBusy(true);
    setError(null);
    try {
      const { id } = await apiFetch<{ id: string }>("/api/sheets", { method: "POST", json: { title, artist: artist || undefined } });
      router.push(`/sheets/${id}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not create the sheet.");
      setBusy(false);
    }
  };

  return (
    <AlertDialog open={open} onOpenChange={setOpen}>
      <AlertDialogTrigger render={<Button size="lg" className="h-10 px-4" />}>
        <Plus aria-hidden /> New sheet
      </AlertDialogTrigger>
      <AlertDialogContent>
        <form action={create} className="flex flex-col gap-4">
          <AlertDialogHeader>
            <AlertDialogTitle>New chord sheet</AlertDialogTitle>
            <AlertDialogDescription>Start from an empty verse. You can add sections and bars in the editor.</AlertDialogDescription>
          </AlertDialogHeader>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="new-title">Title</Label>
            <Input id="new-title" name="title" required maxLength={200} autoFocus />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="new-artist">Artist (optional)</Label>
            <Input id="new-artist" name="artist" maxLength={200} />
          </div>
          {error && <p className="text-sm text-destructive" role="alert">{error}</p>}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
            <Button type="submit" disabled={busy}>
              {busy && <Loader2 className="animate-spin" aria-hidden />} Create
            </Button>
          </AlertDialogFooter>
        </form>
      </AlertDialogContent>
    </AlertDialog>
  );
}
