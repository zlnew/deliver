// Keeps the files of the app on the device, so that it starts without a connection. The build writes
// the three values below: scripts/manifest.mjs. The rules are in the REST contract §6.9.
const CACHE = "deliver-shell-c79d171d1780e65e";
const PRECACHE = ["/","/assets/archivo-X4N5P223.woff2","/assets/chunk-FQN7A6GG.js","/assets/main-KP57GHUJ.css","/assets/main-VUJ44DDT.js","/assets/map-JZAL4VX7.js","/favicon.ico","/favicon.svg","/icons/192.png","/icons/512-maskable.png","/icons/512.png","/icons/apple-touch.png","/manifest.webmanifest"];
const NETWORK_FIRST = ["/","/favicon.ico","/favicon.svg","/icons/192.png","/icons/512-maskable.png","/icons/512.png","/icons/apple-touch.png","/manifest.webmanifest"];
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

// A tab of the old UI loads itself again as soon as another worker answers for it, and what is typed in
// it is lost. So this worker takes over early only from one of its own kind, which answers a question
// that the worker of the old UI does not know. No answer in time counts as old: then the browser
// changes the worker when all tabs are closed. The caches say nothing about this, because they can be
// deleted under a worker that goes on. The old page asks with a word of its own,
// DELIVER_SKIP_WAITING: no answer to that.
const ANSWER_MS = 1500;
const ownKind = (worker) => new Promise((done) => {
  const { port1, port2 } = new MessageChannel();
  port1.onmessage = () => done(true);
  setTimeout(done, ANSWER_MS, false);
  worker.postMessage("DELIVER_FILES", [port2]);
});
const takeOver = async () => {
  const { active } = self.registration;
  if (!active || (await ownKind(active))) await self.skipWaiting();
};

self.addEventListener("message", (event) => {
  if (event.data === "DELIVER_TAKE_OVER") event.waitUntil(takeOver());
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
