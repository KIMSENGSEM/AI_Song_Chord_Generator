"use client";

import { useEffect, useRef, useState } from "react";
import { renderSheetPagesInBrowser } from "@/app/(app)/sheets/_components/render-client";
import type { RenderKind } from "@/lib/sheet/layout";
import type { SheetDocument } from "@/lib/sheet/model";

export function PrintView({ doc, kind, sheetId, symbolGuide = false }: { doc: SheetDocument; kind: RenderKind; sheetId: string; symbolGuide?: boolean }) {
  const host = useRef<HTMLDivElement>(null);
  const [state, setState] = useState<"loading" | "ready" | "error">("loading");
  const landscape = doc.layout.orientation === "LANDSCAPE";

  useEffect(() => {
    let cancelled = false;
    renderSheetPagesInBrowser(doc, kind, undefined, { symbolGuide })
      .then(({ svgs }) => {
        if (cancelled || !host.current) return;
        host.current.replaceChildren(
          ...svgs.map((svg) => {
            svg.setAttribute("width", landscape ? "297mm" : "210mm");
            svg.setAttribute("height", landscape ? "210mm" : "297mm");
            const page = document.createElement("div");
            page.className = "print-page";
            page.appendChild(svg);
            return page;
          }),
        );
        setState("ready");
        // Give layout a frame before opening the dialog.
        requestAnimationFrame(() => window.print());
      })
      .catch(() => !cancelled && setState("error"));
    return () => {
      cancelled = true;
    };
  }, [doc, kind, landscape, symbolGuide]);

  return (
    <>
      <style>{`
        @page { size: A4 ${landscape ? "landscape" : "portrait"}; margin: 0; }
        html, body { background: #e5e5e5; }
        .print-page { width: ${landscape ? "297mm" : "210mm"}; height: ${landscape ? "210mm" : "297mm"}; margin: 12px auto; background: #fff; box-shadow: 0 1px 4px rgba(0,0,0,.15); overflow: hidden; }
        .print-page svg { display: block; }
        @media print {
          html, body { background: #fff; }
          .print-toolbar { display: none !important; }
          .print-page { margin: 0; box-shadow: none; break-after: page; page-break-after: always; }
          .print-page:last-child { break-after: auto; page-break-after: auto; }
        }
      `}</style>
      <div className="print-toolbar sticky top-0 z-10 flex items-center gap-3 border-b bg-white/90 px-4 py-2 text-sm backdrop-blur">
        <a href={`/sheets/${sheetId}`} className="text-neutral-600 hover:underline">
          ← Back to editor
        </a>
        <span className="flex-1 text-neutral-500" role="status">
          {state === "loading" ? "Preparing pages…" : state === "error" ? "Could not draw the sheet." : "Ready to print (A4)."}
        </span>
        <button type="button" onClick={() => window.print()} disabled={state !== "ready"} className="rounded-md bg-neutral-900 px-3 py-1 text-white disabled:opacity-50">
          Print
        </button>
      </div>
      <div ref={host} />
    </>
  );
}
