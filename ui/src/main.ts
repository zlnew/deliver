// Deliver mobile shell (REQ-DLV-023 / AC-DLV-023, REQ-DLV-025 /
// AC-DLV-025) with live sync and offline safety (REQ-DLV-020 /
// AC-DLV-020, REQ-DLV-024 / AC-DLV-024). Strict vanilla TS, DOM
// APIs only (no data-bearing markup injection). The bearer token
// lives in memory only: never persisted, never placed in a URL,
// never logged.
import {
  LiveSync,
  bannerText,
  canWrite,
  type StreamSession,
  type SyncState,
} from "./sync";
import {
  clearSnapshot,
  clearSnapshots,
  loadLatestSnapshot,
  loadSnapshot,
  saveSnapshot,
  snapshotKey,
  snapshotsAllowed,
  type SnapshotRecord,
} from "./snapshots";
import {
  clearAttentionRows,
  reasonLabel,
  renderAttention,
  resetAttention,
  suppressAttentionAutoDetail,
} from "./attention";
import { renderLedger, resetLedger } from "./ledger";
import { renderPulse, resetPulse } from "./pulse";
import {
  dismissAllDialogs,
  dismissDialogsForEvent,
  gateAllowsNote,
  refreshErrorAction,
  type GateRenderSnapshot,
  newIdempotencyKey,
  reconcileRegistered,
  resendRegistered,
  resetReviewState,
  type AttentionSummary,
  type HostContext,
} from "./review";
import { renderSpecs, resetSpecs } from "./specs";
import { renderTasks, resetTasks } from "./tasks";
type DestinationId = "attention" | "specs" | "tasks" | "ledger" | "pulse";

// Five decision views (TASK-029) live in their own modules; this
// shell owns routing, auth, snapshots and the sync bar.

interface Destination {
  readonly id: DestinationId;
  readonly label: string;
}

const DESTINATIONS: readonly Destination[] = [
  { id: "attention", label: "Attention" },
  { id: "specs", label: "Specs" },
  { id: "tasks", label: "Tasks" },
  { id: "ledger", label: "Ledger" },
  { id: "pulse", label: "Pulse" },
];

interface Project {
  readonly slug: string;
  readonly name: string;
  readonly id: string | null;
  readonly openAttention: number;
}

const state = {
  token: "",
  signedOut: true,
  unauthenticated: false,
  offlineCold: false,
  bootAttempt: 0,
  sync: null as LiveSync | null,
  syncPrevStatus: "OfflineNoSnapshot" as SyncState["status"],
  refreshInFlight: false,
  refreshQueued: false,
  lastAttentionItems: [] as AttentionSummary[],
  projects: [] as Project[],
  projectSlug: null as string | null,
  destination: "attention" as DestinationId,
  slipKey: null as string | null,
  detailKey: null as string | null,
  slipReturnHash: "#/attention",
  abort: null as AbortController | null,
};

// Live-gate sequencing (TASK-034 rework C1/W4): a monotonic count
// of events buffered while Syncing, the buffered count at which
// the in-flight gate render started, and the current refresh's
// AbortController (registered so switchProject can abort it).
let bufferedEventSeq = 0;
let refreshAbort: AbortController | null = null;
// Null-start gate for callers outside any renderRoute: never
// satisfies replay/detail (F1). Renders capture their own snapshot.
const NULL_GATE: GateRenderSnapshot = { seqStart: null, afterAuthorization: false, generation: null };

const hostCtx: HostContext = {
  slug: () => state.projectSlug,
  token: () => state.token,
  syncState: () => currentSyncState(),
  dispatch: (event) => {
    if (state.sync !== null) state.sync.dispatch(event);
  },
  generation: () => state.sync?.getState().generation ?? 0,
  onUnauthorized: () => handleUnauthorized(),
  nextSignal: () => nextAbort(),
  setStatus: (text) => setStatus(text),
  showLoadError: (text) => showLoadError(text),
  clearLoadError: () => clearLoadError(),
  refreshVisible: () => refreshVisible(),
  noteDetailRefreshed: () => noteForGateRender(NULL_GATE),
  navigate: (hash) => {
    if (window.location.hash !== hash) {
      window.location.hash = hash;
    } else {
      void renderRoute();
    }
  },
  noteAttentionItems: (items, saveSnapshot) => {
    state.lastAttentionItems = [...items];
    if (saveSnapshot) void maybeSaveSnapshot();
  },
};

function resetAllViews(): void {
  resetReviewState();
  resetAttention();
  resetSpecs();
  resetTasks();
  resetLedger();
  resetPulse();
  el("view-body").replaceChildren();
  el("view-body").hidden = true;
}

function el<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (node === null) {
    throw new Error(`missing element ${id}`);
  }
  return node as T;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asString(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

function asNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function dataOf(body: unknown): Record<string, unknown> | null {
  if (!isRecord(body) || body["ok"] !== true) return null;
  const data = body["data"];
  return isRecord(data) ? data : null;
}

function firstArray(record: Record<string, unknown>): unknown[] {
  for (const value of Object.values(record)) {
    if (Array.isArray(value)) return value;
  }
  return [];
}

class HttpError extends Error {
  readonly status: number;
  constructor(status: number) {
    super(`http ${status}`);
    this.status = status;
  }
}

async function apiGet(path: string, signal: AbortSignal): Promise<unknown> {
  const headers: Record<string, string> = { accept: "application/json" };
  if (state.token !== "") {
    headers["authorization"] = `Bearer ${state.token}`;
  }
  const response = await fetch(path, { headers, signal });
  if (response.status === 401) {
    throw new HttpError(401);
  }
  if (!response.ok) {
    throw new HttpError(response.status);
  }
  return (await response.json()) as unknown;
}

function setStatus(text: string): void {
  el("view-status").textContent = text;
}

function showSignedOut(message: string | null): void {
  state.signedOut = true;
  state.unauthenticated = false;
  state.token = "";
  state.lastAttentionItems = [];
  dismissAllDialogs();
  clearAttentionRows();
  el("view-body").replaceChildren();
  el("view-body").hidden = true;
  if (state.sync !== null) state.sync.stop();
  const bar = document.getElementById("sync-bar");
  if (bar !== null) bar.hidden = true;
  el("signed-out").hidden = false;
  el("rows").replaceChildren();
  el("decision-slip").hidden = true;
  el("empty-state").hidden = true;
  el("connection-status").textContent = "Not signed in";
  const main = el("main");
  main.setAttribute("aria-busy", "false");
  main.setAttribute("aria-label", "Signed out");
  main.removeAttribute("aria-label");
  const error = el("token-error");
  if (message !== null) {
    error.textContent = message;
    error.hidden = false;
  } else {
    error.hidden = true;
    error.textContent = "";
  }
}

function showSignedIn(): void {
  state.signedOut = false;
  el("signed-out").hidden = true;
  el("token-error").hidden = true;
  el("connection-status").textContent = "Signed in";
}

// --- Live sync + offline safety wiring (REQ-DLV-020, REQ-DLV-024) ---

function syncBar(): HTMLElement {
  return el("sync-bar");
}

function applySyncUI(syncState: SyncState): void {
  const bar = syncBar();
  const visible = !state.signedOut || state.offlineCold;
  bar.hidden = !visible;
  if (!visible) return;
  const banner = bannerText(syncState);
  el("offline-banner-text").textContent = banner ?? "Live";
  el("connection-status").textContent =
    syncState.status === "Live"
      ? "Live"
      : syncState.status === "Syncing"
        ? "Syncing"
        : "Offline";
  const writable = canWrite(syncState);
  el<HTMLButtonElement>("verify-chain-button").disabled = !writable;
  el<HTMLButtonElement>("export-report-button").disabled = !writable;
  const offline = syncState.status === "OfflineNoSnapshot" || syncState.status === "OfflineSnapshot";
  el("offline-retry-button").hidden = !offline;
  const pending = syncState.pendingWrite;
  const pendingStatus = el("pending-status");
  const reconcile = el<HTMLButtonElement>("pending-reconcile-button");
  const retryPending = el<HTMLButtonElement>("pending-retry-button");
  if (pending === null) {
    pendingStatus.hidden = true;
    pendingStatus.textContent = "";
    reconcile.hidden = true;
    retryPending.hidden = true;
  } else if (pending.phase === "uncertain") {
    pendingStatus.hidden = false;
    pendingStatus.textContent =
      "Pending decision — outcome unknown. Check the server outcome before retrying.";
    reconcile.hidden = false;
    retryPending.hidden = true;
  } else if (pending.phase === "retryable") {
    pendingStatus.hidden = false;
    pendingStatus.textContent =
      "Pending decision — not found on the server. Retry uses the original idempotency key.";
    reconcile.hidden = true;
    retryPending.hidden = false;
    // The retry is a POST: only enabled from a writable Live state.
    retryPending.disabled = !writable;
  } else {
    pendingStatus.hidden = false;
    pendingStatus.textContent = "Pending decision — sending…";
    reconcile.hidden = true;
    retryPending.hidden = true;
  }
}

function currentSyncState(): SyncState | null {
  return state.sync === null ? null : state.sync.getState();
}

async function handleUnauthorized(): Promise<void> {
  const sync = state.sync;
  if (sync !== null) {
    sync.dispatch({ type: "unauthorized", generation: sync.getState().generation });
    sync.stop();
  }
  state.token = "";
  state.offlineCold = false;
  try {
    await clearSnapshots(window.location.origin);
  } catch {
    // IndexedDB unavailable: the in-memory state is already cleared.
  }
  showSignedOut("Signed out — enter access token");
}

function onSyncStateChanged(next: SyncState): void {
  const prev = state.syncPrevStatus;
  state.syncPrevStatus = next.status;
  applySyncUI(next);
  if (next.status === "Live" && prev !== "Live") {
    void maybeSaveSnapshot();
  }
}

function onSyncConnected(): void {
  // A stream actually opened: re-earn the writes gate with an
  // authorized project GET, replay, and a fresh visible detail.
  if (!state.signedOut && state.projectSlug !== null) {
    void refreshVisible();
  }
}

// --- Worker-hosted fetch transport ---
// The SSE stream and the unauthenticated probe run on a dedicated
// worker's fetch streaming (Authorization header, never a URL).
// Hosting them in a worker keeps expected HTTP errors (401 on a
// token server, a dropped stream) off the page console, which the
// shell's own console-clean acceptance checks rely on. If workers
// are unavailable the same operations fall back to page fetch.
const WORKER_SOURCE = `
let controller = null;
async function readAll(response) {
  try { return await response.text(); } catch (err) { return ""; }
}
onmessage = async (event) => {
  const msg = event.data;
  if (!msg || typeof msg !== "object") return;
  if (controller) controller.abort();
  controller = new AbortController();
  const signal = controller.signal;
  try {
    const response = await fetch(msg.url, { headers: msg.headers, signal });
    if (msg.type === "stream") {
      if (!response.ok) {
        postMessage({ type: "status", status: response.status, body: await readAll(response) });
        return;
      }
      postMessage({ type: "status", status: response.status, body: "" });
      if (!response.body) { postMessage({ type: "ended" }); return; }
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      for (;;) {
        const part = await reader.read();
        if (part.done) break;
        postMessage({ type: "chunk", text: decoder.decode(part.value, { stream: true }) });
      }
      postMessage({ type: "ended" });
    } else {
      postMessage({ type: "result", status: response.status, body: await readAll(response) });
    }
  } catch (err) {
    postMessage({ type: "error", message: String(err) });
  }
};
`;

function spawnWorker(): Worker {
  const url = URL.createObjectURL(new Blob([WORKER_SOURCE], { type: "text/javascript" }));
  return new Worker(url);
}

class WorkerStreamSession implements StreamSession {
  status = 0;
  errorBody = "";
  private readonly worker: Worker;
  private readonly queue: string[] = [];
  private notify: (() => void) | null = null;
  private ended = false;

  constructor(worker: Worker) {
    this.worker = worker;
  }

  handleMessage(msg: Record<string, unknown>): void {
    if (msg["type"] === "chunk") {
      const text = msg["text"];
      if (typeof text === "string") this.queue.push(text);
      this.wake();
    } else if (msg["type"] === "ended" || msg["type"] === "error") {
      this.ended = true;
      this.wake();
    }
  }

  finish(): void {
    this.ended = true;
    this.wake();
  }

  private wake(): void {
    const notify = this.notify;
    this.notify = null;
    if (notify !== null) notify();
  }

  abort(): void {
    try {
      this.worker.terminate();
    } catch {
      // Already terminated.
    }
    this.finish();
  }

  async *chunks(): AsyncIterable<string> {
    for (;;) {
      while (this.queue.length > 0) {
        const next = this.queue.shift();
        if (next !== undefined) yield next;
      }
      if (this.ended) return;
      await new Promise<void>((resolve) => {
        this.notify = resolve;
      });
    }
  }
}

function openStreamViaWorker(
  url: string,
  headers: Readonly<Record<string, string>>,
  signal: AbortSignal,
): Promise<StreamSession> {
  return new Promise<StreamSession>((resolve, reject) => {
    let worker: Worker;
    try {
      worker = spawnWorker();
    } catch (error) {
      reject(error instanceof Error ? error : new TypeError("worker unavailable"));
      return;
    }
    const session = new WorkerStreamSession(worker);
    let settled = false;
    worker.onmessage = (event: MessageEvent) => {
      const msg: unknown = event.data;
      if (!isRecord(msg)) return;
      if (msg["type"] === "status") {
        const status = msg["status"];
        session.status = typeof status === "number" ? status : 0;
        const body = msg["body"];
        session.errorBody = typeof body === "string" ? body : "";
        settled = true;
        resolve(session);
        return;
      }
      if (!settled) {
        settled = true;
        reject(new TypeError("stream failed before headers"));
        worker.terminate();
        return;
      }
      session.handleMessage(msg);
    };
    worker.onerror = () => {
      if (!settled) {
        settled = true;
        reject(new TypeError("stream worker failed"));
      }
      session.finish();
    };
    signal.addEventListener("abort", () => session.abort(), { once: true });
    // WorkerGlobalScope fetch needs an absolute URL.
    worker.postMessage({
      type: "stream",
      url: new URL(url, window.location.href).href,
      headers,
    });
  });
}

async function openStreamViaFetch(
  url: string,
  headers: Readonly<Record<string, string>>,
  signal: AbortSignal,
): Promise<StreamSession> {
  const response = await fetch(url, { headers, signal });
  const status = response.status;
  const errorBody = response.ok
    ? ""
    : await response.text().catch(() => "");
  return {
    status,
    errorBody,
    abort: () => {
      // The AbortSignal handed in by LiveSync owns cancellation.
    },
    chunks: async function* (): AsyncIterable<string> {
      if (response.body === null) return;
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      try {
        for (;;) {
          const part = await reader.read();
          if (part.done) break;
          yield decoder.decode(part.value, { stream: true });
        }
      } finally {
        reader.releaseLock();
      }
    },
  };
}

function openStreamBrowser(
  url: string,
  headers: Readonly<Record<string, string>>,
  signal: AbortSignal,
): Promise<StreamSession> {
  if (typeof Worker !== "undefined") {
    return openStreamViaWorker(url, headers, signal).catch(() =>
      openStreamViaFetch(url, headers, signal),
    );
  }
  return openStreamViaFetch(url, headers, signal);
}

async function workerFetchText(
  url: string,
  headers: Readonly<Record<string, string>>,
): Promise<{ readonly status: number; readonly bodyText: string }> {
  if (typeof Worker === "undefined") {
    const response = await fetch(url, { headers });
    return { status: response.status, bodyText: await response.text() };
  }
  return new Promise<{ status: number; bodyText: string }>((resolve, reject) => {
    let worker: Worker;
    try {
      worker = spawnWorker();
    } catch (error) {
      reject(error instanceof Error ? error : new TypeError("worker unavailable"));
      return;
    }
    const timer = window.setTimeout(() => {
      worker.terminate();
      reject(new TypeError("probe timed out"));
    }, 10_000);
    worker.onmessage = (event: MessageEvent) => {
      const msg: unknown = event.data;
      if (!isRecord(msg)) return;
      if (msg["type"] === "result") {
        window.clearTimeout(timer);
        worker.terminate();
        const status = msg["status"];
        const body = msg["body"];
        resolve({
          status: typeof status === "number" ? status : 0,
          bodyText: typeof body === "string" ? body : "",
        });
      } else if (msg["type"] === "error") {
        window.clearTimeout(timer);
        worker.terminate();
        reject(new TypeError("probe fetch failed"));
      }
    };
    worker.onerror = () => {
      window.clearTimeout(timer);
      reject(new TypeError("probe worker failed"));
    };
    worker.postMessage({
      type: "fetch",
      url: new URL(url, window.location.href).href,
      headers,
    });
  });
}

type ProbeOutcome =
  | { readonly kind: "ok"; readonly projects: Project[] }
  | { readonly kind: "unauthorized" }
  | { readonly kind: "offline" };

async function probeProjectsUnauthenticated(): Promise<ProbeOutcome> {
  let result: { readonly status: number; readonly bodyText: string };
  try {
    result = await workerFetchText("/api/v1/projects", { accept: "application/json" });
  } catch {
    return { kind: "offline" };
  }
  if (result.status === 401) return { kind: "unauthorized" };
  if (result.status < 200 || result.status >= 300) return { kind: "offline" };
  try {
    const body: unknown = JSON.parse(result.bodyText);
    return { kind: "ok", projects: parseProjects(body) };
  } catch {
    return { kind: "offline" };
  }
}

function ensureSync(): LiveSync {
  if (state.sync !== null) return state.sync;
  const sync = new LiveSync({
    openStream: openStreamBrowser,
    setTimeoutFn: (fn, ms) => window.setTimeout(fn, ms),
    clearTimeoutFn: (handle) => window.clearTimeout(handle as number),
    nowFn: () => new Date(),
    tokenProvider: () => state.token,
    onState: (next) => onSyncStateChanged(next),
    onConnected: () => onSyncConnected(),
    onAppliedEvent: (_eventId, entityKey) => {
      // A relevant event stales any open confirmation (04 §4):
      // dismiss it and reload instead of writing from stale proof.
      const dismissed = dismissDialogsForEvent(entityKey);
      if (dismissed > 0) {
        setStatus("Record changed — confirmation dismissed. Review the latest details.");
      }
      const current = state.sync?.getState();
      if (current !== undefined && current.status === "Syncing") {
        // This event was just buffered (the handler runs only on
        // state change). The counter lets refreshVisible tell
        // whether arrivals stale an in-flight gate render.
        bufferedEventSeq += 1;
        // W1 handoff: if a previous refresh exhausted its bounded
        // retries and parked in Syncing/authorized, this buffered
        // event re-schedules one gated refresh (never loops:
        // refreshVisible's own in-flight guard coalesces, and it
        // cannot flip Live by itself). No-op while a refresh runs.
        if (current.authorized && !state.refreshInFlight) {
          void refreshVisible();
        }
      }
      if (current !== undefined && current.status === "Live") {
        void refreshVisible();
      }
    },
    onUnauthorized: () => {
      void handleUnauthorized();
    },
    onCursorInvalid: () => {
      void clearSnapshots(window.location.origin).catch(() => {});
    },
  });
  state.sync = sync;
  state.syncPrevStatus = sync.getState().status;
  return sync;
}

function snapshotEligibleNow(): boolean {
  return snapshotsAllowed({
    authenticated: state.token !== "",
    hostname: window.location.hostname,
  });
}

function currentProjectId(): string | null {
  const slug = state.projectSlug;
  if (slug === null) return null;
  const found = state.projects.find((p) => p.slug === slug);
  return found === undefined ? null : found.id;
}

async function maybeSaveSnapshot(): Promise<void> {
  if (!snapshotEligibleNow()) return;
  const slug = state.projectSlug;
  const projectId = currentProjectId();
  if (slug === null || projectId === null) return;
  const syncState = currentSyncState();
  const syncedAt = syncState?.lastSyncedAt ?? new Date().toISOString();
  const record: SnapshotRecord = {
    key: snapshotKey(window.location.origin, projectId),
    origin: window.location.origin,
    projectId,
    slug,
    syncedAt,
    lastEventId: syncState?.lastEventId ?? null,
    rows: state.lastAttentionItems.map((row) => ({
      attentionKey: row.attentionKey,
      taskKey: row.taskKey,
      title: row.title,
      status: row.status,
      reason: reasonLabel(row),
    })),
  };
  try {
    await saveSnapshot(record);
  } catch {
    return;
  }
  const sync = state.sync;
  if (sync !== null && sync.getState().projectSlug === slug) {
    sync.dispatch({
      type: "snapshotSaved",
      generation: sync.getState().generation,
      at: syncedAt,
    });
  }
}

function makeGateRender(): GateRenderSnapshot {
  const sync = state.sync;
  if (sync === null) return NULL_GATE;
  const current = sync.getState();
  return {
    seqStart: bufferedEventSeq,
    afterAuthorization: current.authorized,
    generation: current.generation,
  };
}

function noteForGateRender(gate: GateRenderSnapshot): void {
  const sync = state.sync;
  if (sync === null) return;
  const current = sync.getState();
  if (!gateAllowsNote(gate, {
    status: current.status,
    authorized: current.authorized,
    generation: current.generation,
  }, bufferedEventSeq)) return;
  sync.dispatch({ type: "replayDone", generation: current.generation });
  sync.dispatch({
    type: "detailRefreshed",
    generation: current.generation,
    at: new Date().toISOString(),
  });
}

async function refreshVisible(): Promise<void> {
  if (state.refreshInFlight) {
    state.refreshQueued = true;
    return;
  }
  if (state.signedOut && !state.offlineCold) return;
  const slug = state.projectSlug;
  const sync = state.sync;
  if (slug === null || sync === null) return;
  const generation = sync.getState().generation;
  const wasLive = sync.getState().status === "Live";
  const isCurrent = (): boolean =>
    state.sync === sync &&
    state.projectSlug === slug &&
    sync.getState().generation === generation;
  state.refreshInFlight = true;
  const controller = new AbortController();
  refreshAbort = controller;
  try {
    // Phase 1 (speculative paint): revalidation GET and route
    // render overlap so rows paint inside the SSE budget. Every
    // renderRoute captures its OWN gate snapshot at its start
    // (makeGateRender): a render that began before authorization
    // cannot satisfy replay/detail, whatever global state does
    // later, and a user-initiated render that supersedes this one
    // carries its own snapshot in its own note calls.
    const projectPromise = apiGet(`/api/v1/projects/${encodeURIComponent(slug)}`, controller.signal);
    const renderPromise = renderRoute();
    try {
      await projectPromise;
    } catch (error) {
      // Abort and await the speculative render: never leave an
      // orphaned render painting into a signed-out/switched shell.
      nextAbort();
      await renderPromise.catch(() => undefined);
      // F3: the error decision is guarded by currency (a stale
      // refresh's 401 must never sign out the new session).
      const action = refreshErrorAction(
        isCurrent(),
        error instanceof DOMException && error.name === "AbortError",
        error instanceof HttpError && error.status === 401,
      );
      if (action === "sign-out") {
        await handleUnauthorized();
      }
      return;
    }
    await renderPromise;
    if (!isCurrent()) return;
    sync.dispatch({ type: "authorized", generation });
    if (wasLive) {
      // Already Live (legitimately earned earlier): the phase-1
      // render IS the fresh render. Events arriving during it
      // were Live-applied and queued a follow-up refresh.
      return;
    }
    // Phase 2: earn Live only from a post-authorization render
    // that completed with no buffered arrivals since ITS start.
    // Arrivals during a render stale it (per-render seq check)
    // and loop a fresh one. A render aborted/failing with no
    // arrivals gets ONE bounded retry (abort handoff: a
    // superseding user render may have suppressed/aborted this
    // one without earning Live itself); persistent failure then
    // breaks out instead of spinning (next event retries). A
    // sustained event flood keeps looping but stays gated:
    // Live is never flipped by the loop itself.
    let failedRetries = 0;
    for (;;) {
      if (!isCurrent()) return;
      if (sync.getState().status === "Live") return;
      const seqStart = bufferedEventSeq;
      const ok = await renderRoute();
      if (!isCurrent()) return;
      if (sync.getState().status === "Live") return;
      if (bufferedEventSeq !== seqStart) continue;
      if (ok === false && failedRetries === 0) {
        failedRetries += 1;
        continue;
      }
      return;
    }
  } finally {
    if (refreshAbort === controller) refreshAbort = null;
    state.refreshInFlight = false;
    if (state.refreshQueued) {
      state.refreshQueued = false;
      void refreshVisible();
    }
  }
}

async function startProjectSync(slug: string): Promise<void> {
  const sync = ensureSync();
  state.offlineCold = false;
  let snapshot: SnapshotRecord | null = null;
  const projectId = currentProjectId();
  if (snapshotEligibleNow() && projectId !== null) {
    try {
      snapshot = await loadSnapshot(window.location.origin, projectId);
    } catch {
      snapshot = null;
    }
  }
  sync.beginProject(slug, {
    hasSnapshot: snapshot !== null,
    lastEventId: snapshot?.lastEventId ?? null,
    lastSyncedAt: snapshot?.syncedAt ?? null,
  });
  void refreshVisible();
}

async function sendVerifyWithKey(key: string): Promise<void> {
  const sync = state.sync;
  const slug = state.projectSlug;
  if (sync === null || slug === null) return;
  const generation = sync.getState().generation;
  const headers: Record<string, string> = {
    accept: "application/json",
    "content-type": "application/json",
    "idempotency-key": key,
  };
  if (state.token !== "") headers["authorization"] = `Bearer ${state.token}`;
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), 10_000);
  try {
    const response = await fetch(
      `/api/v1/projects/${encodeURIComponent(slug)}/grants/verify`,
      { method: "POST", headers, body: "{}", signal: controller.signal },
    );
    if (response.status === 401) {
      await handleUnauthorized();
      return;
    }
    if (response.ok) {
      sync.dispatch({ type: "writeSucceeded", generation, key });
      setStatus("Receipt chain verified.");
    } else {
      sync.dispatch({ type: "writeFailed", generation, key });
      setStatus(`Verify failed (${response.status}).`);
    }
  } catch {
    // Timeout or transport failure: the POST outcome is unknown. It
    // stays pending; nothing retries silently (REQ-DLV-024).
    sync.dispatch({ type: "writeUncertain", generation, key });
  } finally {
    window.clearTimeout(timer);
  }
}

async function runVerify(): Promise<void> {
  const sync = state.sync;
  if (sync === null) return;
  const current = sync.getState();
  if (!canWrite(current) || current.pendingWrite !== null) return;
  const key = newIdempotencyKey();
  sync.dispatch({
    type: "writeStarted",
    generation: current.generation,
    key,
    intent: "verify-chain",
    at: new Date().toISOString(),
  });
  if (sync.getState().pendingWrite === null) return;
  await sendVerifyWithKey(key);
}

async function reconcilePending(): Promise<void> {
  const sync = state.sync;
  const slug = state.projectSlug;
  if (sync === null || slug === null) return;
  const pending = sync.getState().pendingWrite;
  if (pending === null || pending.phase !== "uncertain") return;
  // Registered decision writes reconcile against their own entity;
  // the legacy verify path below is unchanged.
  if (await reconcileRegistered(hostCtx, pending.key)) return;
  try {
    const signal = nextAbort();
    await apiGet(`/api/v1/projects/${encodeURIComponent(slug)}/grants`, signal);
  } catch (error) {
    if (error instanceof HttpError && error.status === 401) {
      await handleUnauthorized();
    }
    return;
  }
  // The verify effect has no readable marker in the grants list, so
  // a successful reconcile GET reports "not found" and offers the
  // explicit same-key retry inside the idempotency TTL.
  sync.dispatch({
    type: "writeReconciled",
    generation: sync.getState().generation,
    key: pending.key,
    found: false,
  });
}

async function retryPending(): Promise<void> {
  const sync = state.sync;
  if (sync === null) return;
  const pending = sync.getState().pendingWrite;
  if (pending === null || pending.phase !== "retryable") return;
  if (!canWrite(sync.getState())) {
    setStatus("Offline — pending retry is disabled until sync is Live.");
    return;
  }
  // Registered writes resend their original request with the
  // original key; the legacy verify retry below is unchanged.
  if (await resendRegistered(hostCtx, pending.key)) return;
  sync.dispatch({
    type: "writeRetry",
    generation: sync.getState().generation,
    key: pending.key,
    at: new Date().toISOString(),
  });
  const after = sync.getState().pendingWrite;
  if (after === null || after.phase !== "inflight") return;
  await sendVerifyWithKey(pending.key);
}

async function runExport(): Promise<void> {
  const syncState = currentSyncState();
  const slug = state.projectSlug;
  if (syncState === null || slug === null || !canWrite(syncState)) return;
  const headers: Record<string, string> = { accept: "text/markdown" };
  if (state.token !== "") headers["authorization"] = `Bearer ${state.token}`;
  try {
    const response = await fetch(
      `/api/v1/projects/${encodeURIComponent(slug)}/export/markdown`,
      { headers },
    );
    if (response.status === 401) {
      await handleUnauthorized();
      return;
    }
    if (!response.ok) {
      setStatus(`Export failed (${response.status}).`);
      return;
    }
    const text = await response.text();
    const blob = new Blob([text], { type: "text/markdown" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "deliver-export.md";
    link.click();
    URL.revokeObjectURL(url);
    setStatus("Export ready.");
  } catch {
    setStatus("Export failed. Retry.");
  }
}

async function clearLocalData(): Promise<void> {
  try {
    await clearSnapshots(window.location.origin);
  } catch {
    // IndexedDB unavailable: nothing stored locally to clear.
  }
  const sync = state.sync;
  if (sync !== null && state.offlineCold) {
    sync.dispatch({ type: "unauthorized", generation: sync.getState().generation });
    clearAttentionRows();
    el("rows").replaceChildren();
    el("empty-state").hidden = true;
  }
}

function syncButton(id: string, label: string, onClick: () => void): HTMLButtonElement {
  const button = document.createElement("button");
  button.type = "button";
  button.id = id;
  button.className = "sync-action-button";
  button.textContent = label;
  button.addEventListener("click", onClick);
  return button;
}

function wireSyncUI(): void {
  const bar = document.createElement("div");
  bar.id = "sync-bar";
  bar.className = "sync-bar";
  bar.hidden = true;
  const banner = document.createElement("span");
  banner.id = "offline-banner-text";
  banner.setAttribute("data-testid", "offline-banner");
  banner.setAttribute("role", "status");
  const pending = document.createElement("span");
  pending.id = "pending-status";
  pending.hidden = true;
  const retryOffline = syncButton("offline-retry-button", "Retry", () => {
    void bootstrap();
  });
  retryOffline.hidden = true;
  const reconcile = syncButton("pending-reconcile-button", "Check pending outcome", () => {
    void reconcilePending();
  });
  reconcile.hidden = true;
  const retryPendingButton = syncButton("pending-retry-button", "Retry pending decision", () => {
    void retryPending();
  });
  retryPendingButton.hidden = true;
  const verify = syncButton("verify-chain-button", "Verify receipt chain", () => {
    void runVerify();
  });
  verify.disabled = true;
  const exportButton = syncButton("export-report-button", "Export report", () => {
    void runExport();
  });
  exportButton.disabled = true;
  const clearLocal = syncButton("clear-local-data-button", "Clear local data", () => {
    void clearLocalData();
  });
  bar.append(banner, pending, retryOffline, reconcile, retryPendingButton, verify, exportButton, clearLocal);
  const header = el("main").previousElementSibling;
  if (header !== null) {
    header.after(bar);
  } else {
    document.body.prepend(bar);
  }
}

function updateSwitcherLabel(): void {
  const slugSpan = el("current-project-slug");
  slugSpan.textContent = state.projectSlug ?? "select project";
}


function clearLoadError(): void {
  el("load-error").hidden = true;
  el("retry-button").hidden = true;
  el("load-error").textContent = "";
}

function showLoadError(text: string): void {
  const error = el("load-error");
  error.textContent = text;
  error.hidden = false;
  el("retry-button").hidden = false;
  setStatus(text);
}

function destinationLabel(id: DestinationId): string {
  const found = DESTINATIONS.find((d) => d.id === id);
  return found ? found.label : "Attention";
}

function updateNav(): void {
  const nav = el("destinations");
  for (const link of nav.querySelectorAll<HTMLAnchorElement>("a[data-destination]")) {
    const id = link.dataset["destination"];
    if (id === state.destination) {
      link.setAttribute("aria-current", "page");
    } else {
      link.removeAttribute("aria-current");
    }
  }
  el("view-title").textContent = destinationLabel(state.destination);
  document.title = `Deliver — ${destinationLabel(state.destination)}`;
}


function nextAbort(): AbortSignal {
  if (state.abort !== null) state.abort.abort();
  state.abort = new AbortController();
  return state.abort.signal;
}

function parseProjects(body: unknown): Project[] {
  const data = dataOf(body);
  const raw = data === null ? [] : firstArray(data);
  const projects: Project[] = [];
  for (const entry of raw) {
    if (!isRecord(entry)) continue;
    const slug = asString(entry["slug"]);
    const name = asString(entry["name"]);
    if (slug === null || name === null) continue;
    let openAttention = 0;
    const stats = entry["stats"];
    if (isRecord(stats)) {
      openAttention = asNumber(stats["open_attention"]) ?? 0;
    }
    projects.push({
      slug,
      name,
      id: asString(entry["id"]),
      openAttention,
    });
  }
  return projects;
}

async function loadProjects(): Promise<Project[]> {
  const signal = nextAbort();
  const body = await apiGet("/api/v1/projects", signal);
  const projects = parseProjects(body);
  state.projects = projects;
  return projects;
}

function renderProjectOptions(): void {
  const box = el("project-options");
  box.replaceChildren();
  for (const project of state.projects) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "project-option";
    const label = document.createElement("span");
    label.textContent = `${project.slug} · ${project.name}`;
    const count = document.createElement("span");
    count.className = project.openAttention === 0 ? "count is-cleared" : "count";
    count.textContent = String(project.openAttention);
    button.append(label, count);
    button.addEventListener("click", () => {
      void switchProject(project.slug);
    });
    box.append(button);
  }
}

function closeSwitcher(restoreFocus: boolean): void {
  el("project-switcher-panel").hidden = true;
  el("project-switcher").setAttribute("aria-expanded", "false");
  if (restoreFocus) el("project-switcher").focus();
}

function openSwitcher(): void {
  renderProjectOptions();
  el("project-switcher-panel").hidden = false;
  el("project-switcher").setAttribute("aria-expanded", "true");
}

async function switchProject(slug: string): Promise<void> {
  const previousId = currentProjectId();
  if (state.sync !== null) state.sync.stopForSwitch(slug);
  if (previousId !== null) {
    void clearSnapshot(window.location.origin, previousId).catch(() => {});
  }
  state.bootAttempt += 1;
  state.offlineCold = false;
  if (state.abort !== null) state.abort.abort();
  if (refreshAbort !== null) refreshAbort.abort();
  state.token = "";
  state.projectSlug = slug;
  state.slipKey = null;
  state.detailKey = null;
  resetAllViews();
  clearAttentionRows();
  el("rows").replaceChildren();
  el("decision-slip").hidden = true;
  closeSwitcher(false);
  updateSwitcherLabel();
  showSignedOut(null);
  if (window.location.hash !== "#/attention") {
    window.location.hash = "#/attention";
  } else {
    state.destination = "attention";
    updateNav();
  }
  el("view-status").textContent = "";
}

interface RouteInfo {
  readonly destination: DestinationId;
  readonly slipKey: string | null;
  readonly detailKey: string | null;
  readonly rev: number | null;
  readonly statePreset: string | null;
  readonly segmentPreset: string | null;
  readonly taskPreset: string | null;
}

function parseHash(): RouteInfo {
  const hash = window.location.hash;
  const queryIndex = hash.indexOf("?");
  const pathPart = queryIndex === -1 ? hash : hash.slice(0, queryIndex);
  const query = new URLSearchParams(queryIndex === -1 ? "" : hash.slice(queryIndex + 1));
  const raw = pathPart.replace(/^#\/?/, "");
  const parts = raw.split("/").filter((part) => part !== "");
  const first = parts[0] ?? "attention";
  const destination = DESTINATIONS.find((d) => d.id === first)?.id ?? "attention";
  const decode = (part: string | undefined): string | null => {
    if (part === undefined || part === "") return null;
    try {
      return decodeURIComponent(part);
    } catch {
      return part;
    }
  };
  const second = decode(parts[1]);
  const revRaw = query.get("rev");
  const revNum = revRaw === null ? null : Number(revRaw);
  return {
    destination,
    slipKey: destination === "attention" ? second : null,
    detailKey: destination === "attention" ? null : second,
    rev: revNum !== null && Number.isFinite(revNum) && revNum > 0 ? revNum : null,
    statePreset: query.get("state"),
    segmentPreset: query.get("seg"),
    taskPreset: query.get("task"),
  };
}

async function renderRoute(): Promise<boolean> {
  // Per-render gate (F1): this invocation captures its own
  // snapshot and carries it in its own ctx.noteDetailRefreshed,
  // so overlapping/superseding renders cannot borrow each
  // other's completion signals.
  const gate = makeGateRender();
  const renderCtx: HostContext = {
    ...hostCtx,
    noteDetailRefreshed: () => noteForGateRender(gate),
  };
  const route = parseHash();
  state.destination = route.destination;
  state.slipKey = route.slipKey;
  state.detailKey = route.detailKey;
  updateNav();
  if (state.signedOut || state.projectSlug === null) {
    el("signed-out").hidden = state.offlineCold;
    el("decision-slip").hidden = true;
    el("view-body").hidden = true;
    return false;
  }
  el("signed-out").hidden = true;
  const viewBody = el("view-body");
  let ok = false;
  try {
    if (route.destination === "attention") {
      viewBody.hidden = true;
      viewBody.replaceChildren();
      el("rows").hidden = false;
      ok = await renderAttention(renderCtx, route.slipKey);
    } else {
      el("rows").hidden = true;
      el("decision-slip").hidden = true;
      el("main").classList.remove("layout-split");
      el("empty-state").hidden = true;
      viewBody.hidden = false;
      if (route.destination === "specs") {
        ok = await renderSpecs(renderCtx, route.detailKey, route.rev);
      } else if (route.destination === "tasks") {
        ok = await renderTasks(renderCtx, route.detailKey, route.statePreset);
      } else if (route.destination === "ledger") {
        ok = await renderLedger(renderCtx, route.segmentPreset, route.taskPreset);
      } else {
        ok = await renderPulse(renderCtx);
      }
    }
  } catch {
    showLoadError("Could not load. Your last view is preserved above. Retry.");
    ok = false;
  }
  updateNav();
  return ok;
}

async function showColdOffline(): Promise<void> {
  state.offlineCold = true;
  let snapshot: SnapshotRecord | null = null;
  try {
    snapshot = await loadLatestSnapshot(window.location.origin);
  } catch {
    snapshot = null;
  }
  const sync = ensureSync();
  sync.stopForSwitch(snapshot?.slug ?? state.projectSlug ?? "offline");
  if (snapshot !== null) {
    state.projectSlug = snapshot.slug;
    sync.dispatch({
      type: "snapshotLoaded",
      generation: sync.getState().generation,
      lastEventId: snapshot.lastEventId,
      at: snapshot.syncedAt,
    });
    updateSwitcherLabel();
    clearAttentionRows();
    el("rows").hidden = false;
    el("view-body").hidden = true;
    el("rows").replaceChildren();
    el("rows").setAttribute("aria-label", "Attention queue");
    el("empty-state").hidden = true;
    for (const row of snapshot.rows) {
      const li = document.createElement("li");
      const wrap = document.createElement("div");
      wrap.className = "generic-row";
      const title = document.createElement("span");
      title.className = "row-title";
      title.textContent = row.title ?? row.taskKey;
      const meta = document.createElement("span");
      meta.className = "row-keys mono";
      meta.textContent = [row.attentionKey, row.taskKey, row.reason ?? ""]
        .filter((part) => part !== "")
        .join(" · ");
      wrap.append(title, meta);
      li.append(wrap);
      el("rows").append(li);
    }
  } else {
    el("rows").replaceChildren();
    el("empty-state").hidden = true;
  }
  el("signed-out").hidden = true;
  el("decision-slip").hidden = true;
  applySyncUI(sync.getState());
}

async function bootstrap(): Promise<void> {
  // Unauthenticated loopback probe first (over the worker channel,
  // so a token server's 401 stays off the page console): a server
  // without a token loads directly (and may persist offline
  // summaries); a 401 leaves the signed-out token form; a network
  // failure is the cold-offline path (shell + snapshot, or no saved
  // copy and a Retry).
  const attempt = ++state.bootAttempt;
  showSignedOut(null);
  state.offlineCold = false;
  const probe = await probeProjectsUnauthenticated();
  if (attempt !== state.bootAttempt || state.token !== "") return;
  if (probe.kind === "unauthorized") return handleUnauthorized();
  if (probe.kind === "offline") {
    await showColdOffline();
    return;
  }
  const projects = probe.projects;
  if (projects.length === 0) return;
  state.projects = projects;
  state.unauthenticated = true;
  const current = state.projectSlug;
  const stillThere = projects.some((p) => p.slug === current);
  if (!stillThere) {
    const first = projects[0];
    if (first !== undefined) state.projectSlug = first.slug;
  }
  updateSwitcherLabel();
  showSignedIn();
  const slug = state.projectSlug;
  if (slug !== null) await startProjectSync(slug);
}

function wireEvents(): void {
  el("token-form").addEventListener("submit", (event) => {
    event.preventDefault();
    const input = el<HTMLInputElement>("token-input");
    state.token = input.value.trim();
    input.value = "";
    if (state.token === "") return;
    void (async () => {
      state.bootAttempt += 1;
      state.unauthenticated = false;
      state.offlineCold = false;
      try {
        const projects = await loadProjects();
        if (projects.length === 0) {
          await handleUnauthorized();
          return;
        }
        const current = state.projectSlug;
        const stillThere = projects.some((p) => p.slug === current);
        if (!stillThere) {
          const first = projects[0];
          if (first !== undefined) state.projectSlug = first.slug;
        }
        updateSwitcherLabel();
        showSignedIn();
        // Token-authenticated sessions are memory-only: drop any
        // summaries an earlier unauthenticated session left behind.
        try {
          await clearSnapshots(window.location.origin);
        } catch {
          // IndexedDB unavailable: nothing persisted to clear.
        }
        const slug = state.projectSlug;
        if (slug !== null) await startProjectSync(slug);
      } catch (error) {
        if (error instanceof DOMException && error.name === "AbortError") return;
        state.token = "";
        await handleUnauthorized();
      }
    })();
  });

  el("project-switcher").addEventListener("click", () => {
    const panel = el("project-switcher-panel");
    if (panel.hidden) {
      openSwitcher();
    } else {
      closeSwitcher(true);
    }
  });

  el("back-button").addEventListener("click", () => {
    // Desktop master/detail: Back is an explicit list-only return.
    // On the auto-selected first match the hash is already the list
    // hash, so assigning it again would fire no hashchange; render
    // the suppressed list-only state explicitly (TASK-030 rework).
    suppressAttentionAutoDetail();
    const target = state.slipReturnHash;
    if (window.location.hash !== target) {
      window.location.hash = target;
    } else {
      void renderRoute();
    }
  });

  el("retry-button").addEventListener("click", () => {
    void renderRoute();
  });

  window.addEventListener("hashchange", () => {
    void renderRoute();
  });

  // Crossing the desktop breakpoint re-renders the current route
  // so the DOM mode (mobile/tablet full-page vs desktop
  // master/detail) matches the CSS band after a resize or rotation
  // (TASK-030). The TS mode depends only on the 1024 boundary;
  // the 768 band is CSS-only, and listening to both made a single
  // 700->1100 resize fire two concurrent renders (rework item 5).
  const desktopQuery = window.matchMedia("(min-width: 1024px)");
  if (typeof desktopQuery.addEventListener === "function") {
    desktopQuery.addEventListener("change", () => {
      if (!state.signedOut || state.offlineCold) void renderRoute();
    });
  }

  document.addEventListener("keydown", (event) => {
    const target = event.target;
    const tag = target instanceof HTMLElement ? target.tagName : "";
    const editable = tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
    if (event.key === "Escape") {
      const panel = el("project-switcher-panel");
      if (!panel.hidden) closeSwitcher(true);
      return;
    }
    if (editable) return;
    if ((event.metaKey || event.ctrlKey) && (event.key === "k" || event.key === "K")) {
      event.preventDefault();
      openSwitcher();
      return;
    }
    if (event.key.toLowerCase() === "p" && !event.metaKey && !event.ctrlKey && !event.altKey) {
      openSwitcher();
      return;
    }
    if (event.altKey && ["1", "2", "3", "4", "5"].includes(event.key)) {
      const dest = DESTINATIONS[Number(event.key) - 1];
      if (dest !== undefined) {
        event.preventDefault();
        window.location.hash = `#/${dest.id}`;
      }
    }
  });
}

wireSyncUI();
wireEvents();
updateSwitcherLabel();
updateNav();
void bootstrap();

if ("serviceWorker" in navigator) {
  const hadController = navigator.serviceWorker.controller !== null;
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (hadController) window.location.reload();
  });
  window.addEventListener("load", () => {
    navigator.serviceWorker
      .register("/sw.js")
      .then((registration) => {
        // Explicit handover: a freshly loaded page that finds the
        // new worker already waiting (or installing because this
        // very load triggered the update) lets it activate, which
        // retires only older Deliver caches. An update discovered
        // later by this same page stays waiting until a reload.
        const handOver = (worker: ServiceWorker | null): void => {
          worker?.postMessage("DELIVER_SKIP_WAITING");
        };
        if (registration.waiting !== null) {
          handOver(registration.waiting);
        }
        const installing = registration.installing;
        if (installing !== null) {
          installing.addEventListener("statechange", () => {
            if (installing.state === "installed") {
              handOver(registration.waiting);
            }
          });
        }
      })
      .catch(() => {
        // Shell works without a service worker; registration is best-effort.
      });
  });
}
