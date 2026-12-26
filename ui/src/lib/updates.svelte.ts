import { untrack } from 'svelte';

/** What `sw.js` understands. The words are older than the name NovaLit and have to stay: pages and workers of
 *  before talk with them to the ones of now. */
const TAKE_OVER = 'DELIVER_TAKE_OVER';
const FILES = 'DELIVER_FILES';
/** If the new worker does not take over in this time, the page is loaded again all the same. */
const PATIENCE_MS = 3000;

/** The code and styles that this page runs, as their addresses on the server. */
const running = (): string[] =>
  [...document.querySelectorAll<HTMLScriptElement | HTMLLinkElement>('script[src], link[rel=stylesheet]')].map((e) => new URL('src' in e ? e.src : e.href).pathname);

const filesOf = (worker: ServiceWorker): Promise<string[]> => new Promise((resolve) => {
  const { port1, port2 } = new MessageChannel();
  port1.onmessage = (e) => resolve(e.data as string[]);
  worker.postMessage(FILES, [port2]);
});
const whenInstalled = (worker: ServiceWorker): Promise<void> => new Promise((resolve) => {
  const look = (): void => {
    if (worker.state === 'installed') resolve();
  };
  worker.addEventListener('statechange', look);
  look();
});

/**
 * The service worker, seen from the page. A new one waits until it may take over:
 * - This page runs the new files already, because they came from the server: then at once.
 * - This page runs older files: it goes on with them and says that there is a new version. Nothing is
 *   loaded again unless somebody asks for it.
 */
class Updates {
  /** There is a new version, and this page is not it. */
  ready = $state(false);
  loading = $state(false);
  #registration: ServiceWorkerRegistration | null = null;

  /** A page that is loaded again loses what it did not finish. So this counts what is under way: writes
   *  that wait for an answer, or that got none and can be sent again with the same key. */
  #unfinished = $state(0);
  get safe(): boolean {
    return this.#unfinished === 0;
  }
  /** Returns the end of it. */
  hold(): () => void {
    untrack(() => (this.#unfinished += 1));
    return () => untrack(() => (this.#unfinished -= 1));
  }

  /** Called once by the real entry. The page works without a worker too, so a failure is no news. */
  start(): void {
    if (!('serviceWorker' in navigator)) return;
    const register = (): void => void this.#register().catch(() => undefined);
    // The files of the page come first.
    if (document.readyState === 'complete') register();
    else addEventListener('load', register, { once: true });
  }
  /** Asks the server for a new version. */
  check(): void {
    this.#registration?.update().catch(() => undefined);
  }
  load(): void {
    this.loading = true;
    const again = (): void => location.reload();
    const waiting = this.#registration?.waiting;
    // Another tab has handed over already.
    if (!waiting) return again();
    navigator.serviceWorker.addEventListener('controllerchange', again, { once: true });
    waiting.postMessage(TAKE_OVER);
    setTimeout(again, PATIENCE_MS);
  }

  async #register(): Promise<void> {
    // 'none': the browser always compares the worker with the one on the server.
    const registration = await navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' });
    this.#registration = registration;
    registration.addEventListener('updatefound', () => void this.#consider(registration.installing));
    void this.#consider(registration.waiting ?? registration.installing);
    this.check();
  }
  async #consider(worker: ServiceWorker | null): Promise<void> {
    // The very first worker replaces nothing.
    if (!worker || !this.#registration?.active) return;
    await whenInstalled(worker);
    const files = await filesOf(worker);
    if (running().every((path) => files.includes(path))) worker.postMessage(TAKE_OVER);
    else this.ready = true;
  }
}
export const updates = new Updates();
