// Deliver service worker (REQ-DLV-020 / AC-DLV-020, REQ-DLV-024 /
// AC-DLV-024). Precaches ONLY the exact public shell allowlist
// (REST §3.11): /, manifest, versioned hashed JS/CSS, icons.
// cache.addAll is atomic, so a missing asset fails install.
// Older Deliver caches retire only on activate, which happens
// after old clients close or after an explicit handover message
// from a freshly loaded page; this worker never skipWaits on its
// own. It NEVER intercepts /api/*, the SSE stream, any request
// carrying Authorization, or any non-GET, and it does no
// background sync.
const CACHE = "deliver-shell-v3";
const PRECACHE = ["/", "/manifest.webmanifest", "/assets/94f4a57771f5af86dc8249745b0556c0138de88f2e953ef954ba5376acfd8ef3.js", "/assets/d7750801d03dbb15c6053779c4231d2f5275df995879f42a415ca04ea8a65937.css", "/icons/192.v2.png", "/icons/512.v2.png"];

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(PRECACHE)));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    Promise.all([
      caches.keys().then((names) => Promise.all(names.filter((name) => name.startsWith("deliver-shell-") && name !== CACHE).map((name) => caches.delete(name)))),
      self.clients.claim(),
    ]),
  );
});

self.addEventListener("message", (event) => {
  if (event.data === "DELIVER_SKIP_WAITING") {
    self.skipWaiting();
  }
});

self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== "GET") return;
  if (url.origin !== self.location.origin) return;
  if (url.pathname === "/api" || url.pathname.startsWith("/api/")) return;
  if (url.pathname === "/api/v1/events") return;
  if (event.request.headers.has("authorization")) return;
  const accept = event.request.headers.get("accept") ?? "";
  if (accept.includes("text/event-stream")) return;
  if (!PRECACHE.includes(url.pathname)) return;
  event.respondWith(caches.match(event.request).then((cached) => cached ?? fetch(event.request)));
});
