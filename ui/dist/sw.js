// What this does and why: ui/README.md, "Without a connection".
const CACHE = "novalit-shell-c7f6241e52944122";
const PRECACHE = ["/","/assets/archivo-X4N5P223.woff2","/assets/chunk-FDAIMOV5.js","/assets/main-NHIILNOZ.js","/assets/main-OITWXHHF.css","/assets/map-RXCWAMPU.js","/favicon.ico","/favicon.svg","/icons/192.png","/icons/512-maskable.png","/icons/512.png","/icons/apple-touch.png","/manifest.webmanifest"];
const NETWORK_FIRST = ["/","/favicon.ico","/favicon.svg","/icons/192.png","/icons/512-maskable.png","/icons/512.png","/icons/apple-touch.png","/manifest.webmanifest"];
const WAIT_MS = 3000;
const NO_SERVER = [502, 503, 504];

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(PRECACHE.map((url) => new Request(url, { cache: "no-cache" })))));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((names) => Promise.all(names.filter((name) => /^(novalit|deliver)-shell-/.test(name) && name !== CACHE).map((name) => caches.delete(name))))
      .then(() => self.clients.claim()),
  );
});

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

self.addEventListener("fetch", (event) => {
  const { request } = event;
  const { origin, pathname } = new URL(request.url);
  if (request.method !== "GET" || origin !== self.location.origin || request.headers.has("authorization") || !PRECACHE.includes(pathname)) return;
  event.respondWith(NETWORK_FIRST.includes(pathname) ? networkFirst(request, pathname) : kept(pathname).then((saved) => saved ?? fetch(request)));
});
