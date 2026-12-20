const CACHE = "deliver-shell-v1";
const PRECACHE = ["/", "/manifest.webmanifest", "__JS_HREF__", "__CSS_HREF__", "/icons/192.v1.png", "/icons/512.v1.png"];
self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(PRECACHE)));
});
self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  if (url.pathname.startsWith("/api/")) return;
  event.respondWith(fetch(event.request).catch(() => caches.match(event.request)));
});
