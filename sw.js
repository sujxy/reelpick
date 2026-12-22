// ReelPick service worker: cache the app shell so it opens offline.
// Film data itself is cached by the app in localStorage.
const CACHE = "reelpick-v5";
const SHELL = ["./", "index.html", "styles.css", "js/app.js",
  "js/recommender.js", "data/seed.js", "icon.svg", "icon-192.png",
  "icon-512.png", "icon-maskable-512.png", "apple-touch-icon.png",
  "manifest.webmanifest"];
self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys().then((keys) =>
    Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))));
});
self.addEventListener("fetch", (e) => {
  if (e.request.method !== "GET") return;
  const url = new URL(e.request.url);
  if (url.origin !== self.location.origin) return; // live data: network only
  e.respondWith(
    fetch(e.request).then((res) => {
      const copy = res.clone();
      caches.open(CACHE).then((c) => c.put(e.request, copy));
      return res;
    }).catch(() => caches.match(e.request, { ignoreSearch: true }))
  );
});
