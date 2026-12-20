const CACHE = "deliver-shell-v1";
const PRECACHE = ["/", "/manifest.webmanifest", "/assets/ab1bf7a6b6004ecbdaecf2836884cf649568a93eb76b410b245b8ccbab55c7fc.js", "/assets/4aabadc0eda99216180324f6e6b0447e4b1ae8b1d7d9a720e81331a26afb20cd.css", "/icons/192.v1.png", "/icons/512.v1.png"];
self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(PRECACHE)));
});
self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  if (url.pathname.startsWith("/api/")) return;
  event.respondWith(fetch(event.request).catch(() => caches.match(event.request)));
});
