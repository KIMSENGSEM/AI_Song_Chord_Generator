/*
 * Service worker — AI Song Chord Generator (Channels team).
 * Registered by src/components/pwa/pwa-provider.tsx with scope "/" and updateViaCache "none".
 *
 * Strategies
 *  - Navigations: network-first. Successful library pages (/dashboard, /songs, /sheets, /favorites and
 *    their detail pages) are cached per user so they can be read offline; when the network fails we
 *    serve the cached page, else /offline.
 *  - GET JSON from /api/songs and /api/sheets: network-first with the same per-user cache.
 *  - Static assets (/_next/static, /icons, manifest): stale-while-revalidate.
 *  - Never cached: non-GET, cross-origin, /api/auth, /api/uploads, /api/files, /api/exports, /api/jobs,
 *    /api/telegram, the Mini App (/tg), anything with a signed-URL query (X-Amz-*, signature, sig, token,
 *    expires), RSC payloads, and responses marked no-store on non-library routes.
 *  - Privacy: user caches are tagged with a hash of the signed-in user id. The page tells us who is
 *    signed in (SET_USER); a different user or a sign-out (null user, or a redirect to /login) wipes them.
 *
 * Bump VERSION to invalidate every cache; old caches are deleted on activate. A new worker waits until
 * the page asks it to take over (SKIP_WAITING) so the user sees an "update available" prompt.
 */
const VERSION = "v1";
const PREFIX = "chords-";
const STATIC_CACHE = `${PREFIX}static-${VERSION}`;
const USER_CACHE = `${PREFIX}user-${VERSION}`;
const META_CACHE = `${PREFIX}meta`;
const META_USER_KEY = "/__sw/user";
const OFFLINE_URL = "/offline";

const PRECACHE = [
  OFFLINE_URL,
  "/manifest.webmanifest",
  "/icons/icon-192.png",
  "/icons/icon-512.png",
  "/icons/apple-touch-icon.png",
];

const LIBRARY_PAGE = /^\/(dashboard|favorites|songs|sheets)(\/[^/]+)?\/?$/;
const LIBRARY_JSON = /^\/api\/(songs|sheets)(\/[^/]+)?\/?$/;
const NEVER = /^\/(api\/(auth|uploads|files|exports|jobs|telegram)|tg)(\/|$)/;
const SIGNED_PARAM = /^(x-amz-|x-goog-)|^(signature|sig|token|expires|exp)$/i;

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(STATIC_CACHE)
      .then((cache) => cache.addAll(PRECACHE.map((url) => new Request(url, { cache: "reload" })))),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const keep = new Set([STATIC_CACHE, USER_CACHE, META_CACHE]);
      for (const name of await caches.keys()) {
        if (name.startsWith(PREFIX) && !keep.has(name)) await caches.delete(name);
      }
      if (self.registration.navigationPreload) await self.registration.navigationPreload.enable();
      await self.clients.claim();
    })(),
  );
});

async function clearUserData() {
  await caches.delete(USER_CACHE);
}

async function setUser(userKey) {
  const meta = await caches.open(META_CACHE);
  const prev = await meta.match(META_USER_KEY);
  const prevKey = prev ? await prev.text() : "";
  const next = userKey || "";
  if (prevKey !== next) {
    await clearUserData();
    await meta.put(META_USER_KEY, new Response(next));
  }
}

self.addEventListener("message", (event) => {
  const data = event.data || {};
  if (data.type === "SKIP_WAITING") self.skipWaiting();
  else if (data.type === "SET_USER") event.waitUntil(setUser(typeof data.user === "string" ? data.user : null));
  else if (data.type === "CLEAR_USER_DATA") event.waitUntil(setUser(null));
});

function hasSignedParams(url) {
  for (const key of url.searchParams.keys()) if (SIGNED_PARAM.test(key)) return true;
  return false;
}

function isStatic(url) {
  return (
    url.pathname.startsWith("/_next/static/") ||
    url.pathname.startsWith("/icons/") ||
    url.pathname === "/manifest.webmanifest" ||
    url.pathname === "/favicon.ico"
  );
}

async function currentUserKnown() {
  const meta = await caches.open(META_CACHE);
  const res = await meta.match(META_USER_KEY);
  return Boolean(res && (await res.text()));
}

async function networkFirstNavigation(event) {
  const req = event.request;
  const url = new URL(req.url);
  try {
    const preload = await event.preloadResponse;
    const res = preload || (await fetch(req));
    const finalPath = res.url ? new URL(res.url).pathname : url.pathname;
    if (res.redirected && finalPath === "/login") {
      // Signed out (or session expired): drop any cached private pages.
      await setUser(null);
    } else if (res.ok && !res.redirected && LIBRARY_PAGE.test(url.pathname) && (await currentUserKnown())) {
      const cache = await caches.open(USER_CACHE);
      await cache.put(url.pathname + url.search, res.clone());
    }
    return res;
  } catch {
    const cache = await caches.open(USER_CACHE);
    const cached = (await cache.match(url.pathname + url.search)) || (await cache.match(url.pathname));
    if (cached) return cached;
    const offline = await caches.match(OFFLINE_URL, { cacheName: STATIC_CACHE });
    return offline || new Response("You are offline.", { status: 503, headers: { "Content-Type": "text/plain" } });
  }
}

async function networkFirstJson(req) {
  const url = new URL(req.url);
  const key = url.pathname + url.search;
  const cache = await caches.open(USER_CACHE);
  try {
    const res = await fetch(req);
    const type = res.headers.get("content-type") || "";
    if (res.ok && type.includes("application/json") && (await currentUserKnown())) await cache.put(key, res.clone());
    return res;
  } catch {
    const cached = await cache.match(key);
    if (cached) return cached;
    return new Response(JSON.stringify({ error: { code: "offline", message: "You are offline." } }), {
      status: 503,
      headers: { "Content-Type": "application/json" },
    });
  }
}

async function staleWhileRevalidate(event) {
  const cache = await caches.open(STATIC_CACHE);
  const cached = await cache.match(event.request);
  const network = fetch(event.request)
    .then(async (res) => {
      if (res.ok && res.type === "basic") await cache.put(event.request, res.clone());
      return res;
    })
    .catch(() => undefined);
  if (cached) {
    event.waitUntil(network);
    return cached;
  }
  return (await network) || new Response("", { status: 504 });
}

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname === "/sw.js" || NEVER.test(url.pathname) || hasSignedParams(url)) return;

  if (req.mode === "navigate") {
    event.respondWith(networkFirstNavigation(event));
    return;
  }
  // React Server Component payloads (client-side navigation): not cached; on failure Next falls back to
  // a full navigation, which the handler above serves from cache.
  if (req.headers.get("RSC") || url.searchParams.has("_rsc")) return;

  if (isStatic(url)) {
    event.respondWith(staleWhileRevalidate(event));
    return;
  }
  if (LIBRARY_JSON.test(url.pathname)) {
    event.respondWith(networkFirstJson(req));
  }
});
