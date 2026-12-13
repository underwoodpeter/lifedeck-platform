// Minimal offline-shell service worker.
//
// Without this, opening the app with zero connectivity (airplane mode mid-
// flight is the case that actually surfaced this) fails outright -- Safari
// can't even load index.html, so there's no way to see already-synced trip
// data even though it's sitting right there in localStorage (see api.js's
// readCache/writeCache). This only caches the same-origin app shell (HTML/
// JS/CSS/icons) as a network-first, cache-as-fallback layer; cross-origin
// API calls are left alone entirely -- the app's own localStorage cache
// already handles offline data.
//
// Network-first (not cache-first) so a normal online load always gets the
// latest deploy; the cache is purely what's served when the network fetch
// itself fails. Every successful online load refreshes the cache, so it's
// always a snapshot of whatever was last actually loaded -- no manual
// versioning needed, and no risk of an index.html/JS mismatch, since both
// get cached together from the same online session.

// Dec 2026: airplane mode still showed a blank page. Only files this phone
// had loaded since the last deploy were saved, so a tab not opened since
// (each tab is its own lazily loaded file) had nothing to fall back on, and
// a failed load blanked the whole app. Now every online page load also saves
// the whole build -- every file listed in /precache.json, written by
// vite.config.js -- and drops files from older builds once the new ones are
// in. Saves are awaited (waitUntil) so iOS can't stop the worker mid-save.

const CACHE_NAME = "lifedeck-shell-v1";
const ASSET = /^\/assets\//;

// Save every file of the current build that isn't saved yet; then forget
// assets no build in use needs any more.
async function precacheAll() {
  try {
    const res = await fetch("/precache.json", { cache: "no-store" });
    if (!res.ok) return;
    const files = await res.json();
    const cache = await caches.open(CACHE_NAME);
    const have = new Set((await cache.keys()).map(r => new URL(r.url).pathname));
    const missing = files.filter(f => f !== "/" && !have.has(f));
    const results = await Promise.allSettled(missing.map(async f => {
      const r = await fetch(f, { cache: "no-store" });
      if (!r.ok) throw new Error(`${f} ${r.status}`);
      await cache.put(f, r);
    }));
    // The page itself, and pruning, only once every file of this build is
    // in -- so offline never opens a page whose files weren't saved.
    if (results.every(x => x.status === "fulfilled")) {
      const page = await fetch("/", { cache: "no-store" });
      if (!page.ok) return;
      await cache.put("/", page.clone());
      await cache.put("/index.html", page);
      const keep = new Set(files);
      for (const req of await cache.keys()) {
        const path = new URL(req.url).pathname;
        if (ASSET.test(path) && !keep.has(path)) await cache.delete(req);
      }
    }
  } catch { /* offline or no list -- try again on the next load */ }
}

self.addEventListener("install", (event) => {
  self.skipWaiting();
  event.waitUntil(precacheAll());
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;

  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return; // API Gateway etc -- not our concern here
  if (url.pathname === "/precache.json") return;

  event.respondWith(
    fetch(req)
      .then((res) => {
        // A page (navigation) is saved by precacheAll, after its files.
        if (res.ok && req.mode !== "navigate") {
          const clone = res.clone();
          event.waitUntil(caches.open(CACHE_NAME).then((cache) => cache.put(req, clone)));
        }
        // Each online page load: make sure the whole build is saved.
        if (res.ok && req.mode === "navigate") event.waitUntil(precacheAll());
        return res;
      })
      .catch(async () => {
        const cached = await caches.match(req, { ignoreSearch: req.mode === "navigate" });
        if (cached) return cached;
        // Navigation request (e.g. a fresh tab) with nothing cached yet for
        // this exact URL -- fall back to the cached app shell so the app at
        // least loads, rather than Safari's hard "not connected" page.
        if (req.mode === "navigate") {
          const shell = (await caches.match("/")) || (await caches.match("/index.html"));
          if (shell) return shell;
        }
        return Response.error();
      })
  );
});
