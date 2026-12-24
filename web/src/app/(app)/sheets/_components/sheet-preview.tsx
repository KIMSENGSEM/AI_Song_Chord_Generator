"use client";

import { useEffect, useRef, useState } from "react";
import { Loader2 } from "lucide-react";
import type { RenderKind } from "@/lib/sheet/layout";
import type { SheetDocument } from "@/lib/sheet/model";
import { renderSheetPagesInBrowser } from "./render-client";

/** Live A4 preview of a sheet; re-renders (debounced) whenever the document changes. */
export function SheetPreview({ doc, kind }: { doc: SheetDocument; kind: RenderKind }) {
  const host = useRef<HTMLDivElement>(null);
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [pages, setPages] = useState(0);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    const timer = setTimeout(async () => {
      try {
        const { svgs, pageCount } = await renderSheetPagesInBrowser(doc, kind);
        if (cancelled || !host.current) return;
        const frames = svgs.map((svg) => {
          svg.setAttribute("width", "100%");
          svg.removeAttribute("height");
          svg.style.display = "block";
          const frame = document.createElement("div");
          frame.className = "overflow-hidden rounded-md border bg-white shadow-sm";
          frame.appendChild(svg);
          return frame;
        });
        host.current.replaceChildren(...frames);
        setPages(pageCount);
        setStatus("ready");
        setError(null);
      } catch (err) {
        if (cancelled) return;
        setStatus("error");
        setError(err instanceof Error ? err.message : "Could not draw the preview.");
      }
    }, 180);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [doc, kind]);

  return (
    <div className="flex flex-col gap-3" aria-busy={status === "loading"}>
      <div className="flex items-center justify-between text-xs text-muted-foreground">
        <span>{status === "ready" ? `${pages} A4 ${pages === 1 ? "page" : "pages"}` : status === "loading" ? "Drawing preview…" : ""}</span>
        {status === "loading" && <Loader2 className="size-3.5 animate-spin" aria-hidden />}
      </div>
      {error && (
        <p className="rounded-md border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive" role="alert">
          {error}
        </p>
      )}
      <div ref={host} className="flex flex-col gap-4" />
    </div>
  );
}
