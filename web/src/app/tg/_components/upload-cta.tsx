"use client";

import { useCallback } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Upload } from "lucide-react";
import { useMainButton } from "./mini-app-shell";

/** "Upload song" as Telegram's MainButton inside Telegram, and as a regular button everywhere. */
export function UploadCta() {
  const router = useRouter();
  const go = useCallback(() => router.push("/tg/upload"), [router]);
  useMainButton({ text: "Upload song", visible: true, onClick: go });
  return (
    <Link
      href="/tg/upload"
      className="flex items-center justify-center gap-2 rounded-xl bg-primary px-4 py-3 font-medium text-primary-foreground active:opacity-90"
    >
      <Upload className="size-4" aria-hidden /> Upload a song
    </Link>
  );
}
