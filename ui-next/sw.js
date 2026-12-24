// Keeps the files of the app on the device, so that it starts without a connection. The build writes
// the three values below: scripts/manifest.mjs. The rules are in the REST contract §6.9.
const CACHE = "__CACHE__";
const PRECACHE = __PRECACHE__;
const NETWORK_FIRST = __NETWORK_FIRST__;
const WAIT_MS = 3000;
// What a proxy answers while the server behind it is stopped.
const NO_SERVER = [502, 503, 504];

// The only place that writes: all files or none.
self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(PRECACHE.map((url) => new Request(url, { cache: "no-cache" })))));
});

// Runs once no page uses the worker before it, or after a page handed over.
self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((names) => Promise.all(names.filter((name) => name.startsWith("deliver-shell-") && name !== CACHE).map((name) => caches.delete(name))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("message", (event) => {
  // The page of the old UI sends the same word.
  if (event.data === "DELIVER_SKIP_WAITING") self.skipWaiting();
  if (event.data === "DELIVER_FILES") event.ports[0]?.postMessage(PRECACHE);
});

const kept = (path) => caches.match(path, { cacheName: CACHE, ignoreVary: true });

async function networkFirst(request, path) {
  const answer = fetch(request);
  let timer;
  const late = new Promise((done) => { timer = setTimeout(done, WAIT_MS); });
  try {
    const first = await Promise.race([answer, late]);
    if (first && !NO_SERVER.includes(first.status)) return first;
    return (await kept(path)) ?? first ?? (await answer);
  } catch (error) {
    const saved = await kept(path);
    if (saved) return saved;
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

// Everything that is not in the list goes to the server as if there were no worker: the API, the
// event stream, this file. So does every write, and every request that carries a token.
self.addEventListener("fetch", (event) => {
  const { request } = event;
  const { origin, pathname } = new URL(request.url);
  if (request.method !== "GET" || origin !== self.location.origin || request.headers.has("authorization") || !PRECACHE.includes(pathname)) return;
  event.respondWith(NETWORK_FIRST.includes(pathname) ? networkFirst(request, pathname) : kept(pathname).then((saved) => saved ?? fetch(request)));
});
