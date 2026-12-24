import { Suspense } from "react";
import type { Metadata, Viewport } from "next";
import Script from "next/script";
import { MiniAppShell } from "./_components/mini-app-shell";

export const metadata: Metadata = {
  title: "Mini App",
  robots: { index: false, follow: false },
};

export const viewport: Viewport = { width: "device-width", initialScale: 1, maximumScale: 1, viewportFit: "cover" };

/**
 * Telegram Mini App layout: no sidebar/header, mobile-first, colours from Telegram's theme.
 * telegram-web-app.js sets --tg-theme-* variables on <html>; we map them onto the design tokens
 * used by the UI components, falling back to the app's own palette outside Telegram.
 */
const themeVars = {
  "--background": "var(--tg-theme-bg-color, oklch(0.985 0.002 286))",
  "--foreground": "var(--tg-theme-text-color, oklch(0.145 0 0))",
  // Older Telegram clients omit section/secondary colours: derive a surface from bg + text so cards stay
  // readable in dark themes.
  "--tg-surface": "color-mix(in oklch, var(--tg-theme-bg-color, oklch(1 0 0)) 90%, var(--tg-theme-text-color, oklch(0.145 0 0)))",
  "--card": "var(--tg-theme-section-bg-color, var(--tg-theme-secondary-bg-color, var(--tg-surface)))",
  "--card-foreground": "var(--tg-theme-text-color, oklch(0.145 0 0))",
  "--muted": "var(--tg-theme-secondary-bg-color, var(--tg-surface))",
  "--muted-foreground": "var(--tg-theme-hint-color, oklch(0.556 0 0))",
  "--primary": "var(--tg-theme-button-color, oklch(0.541 0.22 285))",
  "--primary-foreground": "var(--tg-theme-button-text-color, oklch(0.99 0 0))",
  "--accent": "var(--tg-theme-secondary-bg-color, var(--tg-surface))",
  "--accent-foreground": "var(--tg-theme-accent-text-color, var(--tg-theme-link-color, oklch(0.43 0.18 285)))",
  "--destructive": "var(--tg-theme-destructive-text-color, oklch(0.577 0.245 27.325))",
  "--border": "color-mix(in oklch, var(--tg-theme-hint-color, oklch(0.556 0 0)) 25%, transparent)",
} as React.CSSProperties;

export default function MiniAppLayout({ children }: LayoutProps<"/tg">) {
  return (
    <div style={themeVars} className="min-h-dvh bg-background text-foreground">
      <Script src="https://telegram.org/js/telegram-web-app.js" strategy="afterInteractive" />
      {/* The shell reads usePathname() and signs in client-side; keep it inside Suspense so routes prerender. */}
      <Suspense fallback={<p className="px-4 pt-8 text-center text-sm text-muted-foreground">Loading…</p>}>
        <MiniAppShell>
          <main className="mx-auto flex w-full max-w-xl flex-col gap-4 px-4 pt-4 pb-24">{children}</main>
        </MiniAppShell>
      </Suspense>
    </div>
  );
}
