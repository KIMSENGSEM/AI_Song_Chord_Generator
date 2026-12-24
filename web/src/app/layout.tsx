import { Suspense } from "react";
import type { Metadata, Viewport } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import { PwaProvider } from "@/components/pwa/pwa-provider";
import "./globals.css";

const geistSans = Geist({ variable: "--font-geist-sans", subsets: ["latin"] });
const geistMono = Geist_Mono({ variable: "--font-geist-mono", subsets: ["latin"] });

export const metadata: Metadata = {
  title: { default: "AI Song Chord Generator", template: "%s · AI Song Chord Generator" },
  description: "Upload a song, detect its chords, key and tempo, and export a printable chord sheet.",
  // PWA (Channels team): the manifest link is added automatically from app/manifest.ts.
  applicationName: "AI Song Chord Generator",
  appleWebApp: { capable: true, title: "Chords", statusBarStyle: "default" },
  icons: { icon: "/favicon.ico", apple: "/icons/apple-touch-icon.png" },
};

export const viewport: Viewport = { themeColor: "#7c3aed" };

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className={`${geistSans.variable} ${geistMono.variable} h-full antialiased`}>
      <body className="flex min-h-full flex-col">
        {children}
        {/* PWA (Channels team): service worker registration, update prompt, per-user cache hygiene. */}
        <Suspense fallback={null}>
          <PwaProvider />
        </Suspense>
      </body>
    </html>
  );
}
