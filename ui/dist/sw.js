const CACHE = "deliver-shell-v2";
const PRECACHE = ["/", "/manifest.webmanifest", "/assets/7214dbfa37b95b6537b7652073d63f71c969b3f9bb72849a8aa4f0792f31b951.js", "/assets/369f3ef8f50f80138a5f4d3965b07456d8bb74a70ac636c0d396457f2a88f699.css", "/icons/192.v2.png", "/icons/512.v2.png"];
self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(PRECACHE)));
});
self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((names) => Promise.all(names.filter((name) => name.startsWith("deliver-shell-") && name !== CACHE).map((name) => caches.delete(name)))),
  );
});
self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== "GET") return;
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith("/api/")) return;
  if (event.request.headers.has("authorization")) return;
  if (!PRECACHE.includes(url.pathname)) return;
  event.respondWith(caches.match(event.request).then((cached) => cached ?? fetch(event.request)));
});
