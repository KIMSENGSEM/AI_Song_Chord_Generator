import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  cacheComponents: true,
  partialPrefetching: true,
  // Native / WASM-heavy libraries used by OCR and PDF rendering. Today only the worker process loads them,
  // but keep them out of the server bundle if a route ever imports them.
  serverExternalPackages: ["@napi-rs/canvas", "pdfjs-dist", "tesseract.js", "pdfkit", "svg-to-pdfkit", "fontkit"],
  // Files read from disk at runtime (not imported), so the tracer can't see them: VexFlow's font modules
  // used by PDF/PNG export (src/lib/sheet/export.ts). Jobs run inside API routes on Vercel.
  outputFileTracingIncludes: {
    "/api/**": [
      "./node_modules/vexflow/build/esm/src/fonts/*.js",
      // tesseract.js runs OCR in a worker thread whose files are loaded only from inside that thread,
      // so the tracer never sees them. Ship the worker script, its helpers and every engine build: the
      // worker picks a build at runtime (SIMD support, LSTM or not), so a partial set fails on some hosts.
      "./node_modules/tesseract.js/src/**/*.js",
      "./node_modules/tesseract.js-core/*",
      "./node_modules/wasm-feature-detect/**/*",
      "./node_modules/bmp-js/**/*",
      "./node_modules/zlibjs/**/*",
    ],
  },
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
  async headers() {
    const common = [
      { key: "X-Content-Type-Options", value: "nosniff" },
      { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
    ];
    return [
      // Everything except the Telegram Mini App: never framed (clickjacking).
      {
        source: "/((?!tg(?:/|$)).*)",
        headers: [...common, { key: "X-Frame-Options", value: "DENY" }, { key: "Content-Security-Policy", value: "frame-ancestors 'none'" }],
      },
      // Mini App: Telegram Web (web.telegram.org) embeds it in an iframe; mobile/desktop clients use a webview.
      {
        source: "/tg/:path*",
        headers: [...common, { key: "Content-Security-Policy", value: "frame-ancestors 'self' https://web.telegram.org https://*.telegram.org" }],
      },
      {
        source: "/tg",
        headers: [...common, { key: "Content-Security-Policy", value: "frame-ancestors 'self' https://web.telegram.org https://*.telegram.org" }],
      },
      // Service worker: always revalidate so updates ship; it may only load same-origin scripts.
      {
        source: "/sw.js",
        headers: [
          { key: "Content-Type", value: "application/javascript; charset=utf-8" },
          { key: "Cache-Control", value: "no-cache, no-store, must-revalidate" },
          { key: "Content-Security-Policy", value: "default-src 'self'; script-src 'self'" },
        ],
      },
    ];
  },
};

export default nextConfig;
