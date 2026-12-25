"use client";

import { useState } from "react";
import { BookOpen } from "lucide-react";
import { KEYBOARD_REMINDERS, SYMBOL_GROUPS, SYMBOL_GUIDE_TITLE, type GlyphPart } from "@/lib/sheet/symbols";
import { KHMER_FONT } from "@/lib/sheet/text-fonts";
import { ensureGuideFonts } from "./render-client";

const KHMER_STYLE = { fontFamily: `"${KHMER_FONT}", sans-serif` } as const;

function Glyph({ parts }: { parts: GlyphPart[] }) {
  return (
    <span className="inline-flex min-w-12 items-center justify-center whitespace-nowrap" aria-hidden>
      {parts.map((p, i) =>
        "music" in p ? (
          <span key={i} style={{ fontFamily: "Bravura", fontSize: "1.6rem", lineHeight: 1 }}>
            {p.music}
          </span>
        ) : "tie" in p ? (
          <svg key={i} width="28" height="12" viewBox="0 0 28 12" className="text-foreground">
            <path d="M2 3 Q14 13 26 3 Q14 9 2 3 Z" fill="currentColor" />
          </svg>
        ) : (
          <span key={i} className={p.italic ? "font-serif italic" : "font-serif"} style={{ fontWeight: p.bold ? 700 : 400 }}>
            {p.text}
          </span>
        ),
      )}
    </span>
  );
}

/**
 * Collapsible symbol guide (legend): every sign the sheet can print, its English name, the Khmer meaning and how
 * to enter it here. Music glyphs use Bravura and Khmer uses the embedded Battambang, loaded when first opened.
 */
export function SymbolGuide() {
  const [fontState, setFontState] = useState<"idle" | "loading" | "ready" | "error">("idle");
  return (
    <details
      className="group rounded-xl border p-3"
      onToggle={(e) => {
        if ((e.currentTarget as HTMLDetailsElement).open && fontState === "idle") {
          setFontState("loading");
          ensureGuideFonts().then(
            () => setFontState("ready"),
            () => setFontState("error"),
          );
        }
      }}
    >
      <summary className="flex cursor-pointer items-center gap-2 text-sm font-semibold">
        <BookOpen className="size-4" aria-hidden />
        {SYMBOL_GUIDE_TITLE.en} / <span style={KHMER_STYLE}>{SYMBOL_GUIDE_TITLE.km}</span>
      </summary>
      {fontState === "loading" && <p className="mt-2 text-xs text-muted-foreground">Loading music and Khmer fonts…</p>}
      {fontState === "error" && <p className="mt-2 text-xs text-destructive">Fonts did not load; symbols may look wrong. Reload to try again.</p>}
      <div className="mt-3 flex flex-col gap-4">
        {SYMBOL_GROUPS.map((g, gi) => (
          <section key={g.id} aria-labelledby={`sym-${g.id}`}>
            <h3 id={`sym-${g.id}`} className="mb-1 text-xs font-semibold">
              {gi + 1}. {g.title} · <span style={KHMER_STYLE}>{g.khmerTitle}</span>
            </h3>
            <table className="w-full text-sm">
              <thead className="sr-only">
                <tr>
                  <th>Symbol</th>
                  <th>Name</th>
                  <th>Meaning (Khmer)</th>
                  <th>How to enter</th>
                </tr>
              </thead>
              <tbody>
                {g.entries.map((e) => (
                  <tr key={e.id} className="border-t align-middle">
                    <td className="py-1 pr-2">
                      <Glyph parts={e.glyph} />
                    </td>
                    <td className="py-1 pr-2 font-medium">{e.name}</td>
                    <td className="py-1 pr-2" style={KHMER_STYLE} lang="km">
                      {e.khmer}
                    </td>
                    <td className="py-1 text-xs text-muted-foreground">{e.howTo}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        ))}
        <section aria-labelledby="sym-keyboard" className="rounded-lg bg-muted/50 p-3">
          <h3 id="sym-keyboard" className="mb-1 text-xs font-semibold">
            {SYMBOL_GUIDE_TITLE.reminders} · <span style={KHMER_STYLE}>{SYMBOL_GUIDE_TITLE.remindersKm}</span>
          </h3>
          <ul className="grid gap-0.5 text-sm sm:grid-cols-2">
            {KEYBOARD_REMINDERS.map((r) => (
              <li key={r.term}>
                <span className="font-medium">{r.term}</span> = <span style={KHMER_STYLE} lang="km">{r.khmer}</span>
              </li>
            ))}
          </ul>
        </section>
      </div>
    </details>
  );
}
