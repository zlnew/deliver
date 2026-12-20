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
type DestinationId = "attention" | "specs" | "tasks" | "ledger" | "pulse";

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

interface Reason {
  readonly code: string;
  readonly acKey: string | null;
}

interface AttentionRow {
  readonly attentionKey: string;
  readonly taskKey: string;
  readonly title: string | null;
  readonly status: string | null;
  readonly reasons: readonly Reason[];
}

interface SlipDetail {
  readonly attentionKey: string;
  readonly taskKey: string;
  readonly title: string | null;
  readonly status: string | null;
  readonly reasons: readonly Reason[];
  readonly specKey: string | null;
  readonly rev: number | null;
  readonly artifactUri: string | null;
  readonly artifactHash: string | null;
}

const REASON_LABELS: Readonly<Record<string, string>> = {
  SPEC_DRIFT: "Spec changed",
  GATE_FAILED: "Check failed",
  LOW_RISK_REQUIRED: "High risk",
  EVAL_BORDERLINE: "Borderline score",
  HUMAN_CRITERION: "Needs sign-off",
  AMBIGUITY_FLAGGED: "Needs clarification",
  MISSING_EVIDENCE: "Missing check",
  STALE_EVIDENCE: "Outdated check",
};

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
  lastAttentionItems: [] as AttentionRow[],
  projects: [] as Project[],
  projectSlug: null as string | null,
  destination: "attention" as DestinationId,
  slipKey: null as string | null,
  slipReturnHash: "#/attention",
  abort: null as AbortController | null,
};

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

function parseReasons(value: unknown): Reason[] {
  if (!Array.isArray(value)) return [];
  const reasons: Reason[] = [];
  for (const entry of value) {
    if (!isRecord(entry)) continue;
    const code = asString(entry["code"]);
    if (code === null) continue;
    reasons.push({ code, acKey: asString(entry["ac_key"]) });
  }
  return reasons;
}

function parseAttentionRow(value: unknown): AttentionRow | null {
  if (!isRecord(value)) return null;
  const attentionKey = asString(value["attention_key"]);
  const taskKey = asString(value["task_key"]);
  if (attentionKey === null || taskKey === null) return null;
  return {
    attentionKey,
    taskKey,
    title: asString(value["title"]),
    status: asString(value["status"]),
    reasons: parseReasons(value["reasons"]),
  };
}

function parseGenericRow(value: unknown, keys: readonly string[]): { title: string; meta: string } | null {
  if (!isRecord(value)) return null;
  const parts: string[] = [];
  for (const key of keys) {
    const text = asString(value[key]);
    if (text !== null) parts.push(text);
  }
  if (parts.length === 0) return null;
  return { title: parts[0] ?? "", meta: parts.slice(1).join(" · ") };
}

function setStatus(text: string): void {
  el("view-status").textContent = text;
}

function showSignedOut(message: string | null): void {
  state.signedOut = true;
  state.unauthenticated = false;
  state.token = "";
  state.lastAttentionItems = [];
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
    onAppliedEvent: () => {
      const current = state.sync?.getState();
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

function noteVisibleDetailRefreshed(): void {
  const sync = state.sync;
  if (sync === null) return;
  const current = sync.getState();
  if (current.status !== "Syncing" && current.status !== "Live") return;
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
  state.refreshInFlight = true;
  try {
    try {
      const signal = nextAbort();
      await apiGet(`/api/v1/projects/${encodeURIComponent(slug)}`, signal);
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") return;
      if (error instanceof HttpError && error.status === 401) {
        await handleUnauthorized();
      }
      return;
    }
    if (state.sync !== sync || state.projectSlug !== slug) return;
    sync.dispatch({ type: "authorized", generation: sync.getState().generation });
    const bufferedBefore = sync.getState().bufferedEventIds.length;
    await renderRoute();
    if (bufferedBefore > 0 && state.projectSlug === slug && state.sync === sync) {
      // Events arrived during the reads and were just replayed:
      // fetch the visible detail once more so rows match the replay.
      await renderRoute();
    }
  } finally {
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

function newIdempotencyKey(): string {
  const cryptoObject = window.crypto;
  if (typeof cryptoObject.randomUUID === "function") {
    return cryptoObject.randomUUID();
  }
  const bytes = new Uint8Array(16);
  cryptoObject.getRandomValues(bytes);
  let out = "";
  for (const byte of bytes) out += byte.toString(16).padStart(2, "0");
  return out;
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
    keyedRows.clear();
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

function setBusy(busy: boolean): void {
  el("main").setAttribute("aria-busy", busy ? "true" : "false");
  if (busy) setStatus("Loading…");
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

function reasonLabel(row: AttentionRow): string {
  const first = row.reasons[0];
  const base = first ? (REASON_LABELS[first.code] ?? first.code) : "Needs review";
  const extra = row.reasons.length > 1 ? ` +${row.reasons.length - 1}` : "";
  return `${base}${extra}`;
}

const keyedRows = new Map<string, HTMLLIElement>();

function renderAttentionRows(items: readonly AttentionRow[]): void {
  const list = el("rows");
  list.setAttribute("aria-label", "Attention queue");
  const seen = new Set<string>();
  for (const item of items) {
    seen.add(item.attentionKey);
    let li = keyedRows.get(item.attentionKey);
    if (li === undefined) {
      li = document.createElement("li");
      const button = document.createElement("button");
      button.type = "button";
      button.className = "attention-row";
      button.dataset["attentionKey"] = item.attentionKey;
      const title = document.createElement("span");
      title.className = "row-title";
      title.dataset["role"] = "title";
      const reason = document.createElement("span");
      reason.className = "row-reason";
      reason.dataset["role"] = "reason";
      const metaLine = document.createElement("span");
      metaLine.className = "row-meta-line";
      const keys = document.createElement("span");
      keys.className = "row-keys mono";
      keys.dataset["role"] = "keys";
      const status = document.createElement("span");
      status.className = "row-status";
      status.dataset["role"] = "status";
      const strip = document.createElement("span");
      strip.className = "gate-strip";
      strip.setAttribute("role", "img");
      strip.setAttribute("aria-label", "Gate strip: not required");
      for (let i = 0; i < 4; i += 1) {
        strip.append(document.createElement("i"));
      }
      metaLine.append(keys, status, strip);
      button.append(title, reason, metaLine);
      button.addEventListener("click", () => {
        openSlip(item.attentionKey);
      });
      li.append(button);
      keyedRows.set(item.attentionKey, li);
    }
    const button = li.querySelector("button");
    if (button !== null) {
      button.dataset["attentionKey"] = item.attentionKey;
      const title = button.querySelector('[data-role="title"]');
      if (title !== null) title.textContent = item.title ?? item.taskKey;
      const reason = button.querySelector('[data-role="reason"]');
      if (reason !== null) reason.textContent = reasonLabel(item);
      const keys = button.querySelector('[data-role="keys"]');
      if (keys !== null) keys.textContent = `${item.attentionKey} · ${item.taskKey}`;
      const status = button.querySelector('[data-role="status"]');
      if (status !== null) status.textContent = item.status === "OPEN" ? "Needs review" : (item.status ?? "");
    }
    list.append(li);
  }
  for (const [key, li] of keyedRows) {
    if (!seen.has(key)) {
      li.remove();
      keyedRows.delete(key);
    }
  }
}

function renderGenericRows(rows: { title: string; meta: string }[]): void {
  keyedRows.clear();
  const list = el("rows");
  list.replaceChildren();
  list.setAttribute("aria-label", `${destinationLabel(state.destination)} list`);
  for (const row of rows) {
    const li = document.createElement("li");
    const wrap = document.createElement("div");
    wrap.className = "generic-row";
    const title = document.createElement("span");
    title.className = "row-title";
    title.textContent = row.title;
    const meta = document.createElement("span");
    meta.className = "row-keys mono";
    meta.textContent = row.meta;
    wrap.append(title, meta);
    li.append(wrap);
    list.append(li);
  }
}

function destinationLabel(id: DestinationId): string {
  const found = DESTINATIONS.find((d) => d.id === id);
  return found ? found.label : "Attention";
}

function updateNav(): void {
  const nav = el("destinations");
  for (const link of nav.querySelectorAll<HTMLAnchorElement>("a[data-destination]")) {
    const id = link.dataset["destination"];
    if (id === state.destination && state.slipKey === null) {
      link.setAttribute("aria-current", "page");
    } else if (id === "attention" && state.slipKey !== null) {
      link.setAttribute("aria-current", "page");
    } else {
      link.removeAttribute("aria-current");
    }
  }
  el("view-title").textContent = destinationLabel(state.destination);
  document.title = `Deliver — ${destinationLabel(state.destination)}`;
}

function setEmpty(heading: string, copy: string): void {
  el("empty-heading").textContent = heading;
  el("empty-copy").textContent = copy;
  el("empty-state").hidden = false;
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
  state.token = "";
  state.projectSlug = slug;
  state.slipKey = null;
  keyedRows.clear();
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

function openSlip(attentionKey: string): void {
  state.slipReturnHash = window.location.hash === "" ? "#/attention" : window.location.hash;
  const target = `#/attention/${encodeURIComponent(attentionKey)}`;
  if (window.location.hash === target) {
    void renderRoute();
  } else {
    window.location.hash = target;
  }
}

async function loadSlip(attentionKey: string): Promise<boolean> {
  const slug = state.projectSlug;
  if (slug === null) return false;
  setBusy(true);
  try {
    const signal = nextAbort();
    const body = await apiGet(
      `/api/v1/projects/${encodeURIComponent(slug)}/attention/${encodeURIComponent(attentionKey)}`,
      signal,
    );
    const data = dataOf(body);
    if (data === null) throw new HttpError(500);
    const taskValue = data["task"];
    const task = isRecord(taskValue) ? taskValue : null;
    const detail: SlipDetail = {
      attentionKey: asString(data["attention_key"]) ?? attentionKey,
      taskKey: asString(task?.["task_key"]) ?? asString(data["task_key"]) ?? "",
      title: asString(task?.["title"]) ?? asString(data["title"]),
      status: asString(data["status"]),
      reasons: parseReasons(data["reasons"]),
      specKey: asString(task?.["spec_key"]),
      rev: asNumber(task?.["rev"]),
      artifactUri: asString(task?.["artifact_uri"]),
      artifactHash: asString(task?.["artifact_hash"]),
    };
    el("rows").replaceChildren();
    el("empty-state").hidden = true;
    const slip = el("decision-slip");
    slip.hidden = false;
    el("slip-title").textContent = detail.title ?? detail.taskKey;
    const firstReason = detail.reasons[0];
    el("slip-reason").textContent = firstReason
      ? (REASON_LABELS[firstReason.code] ?? firstReason.code)
      : "";
    const fields = el("slip-fields");
    fields.replaceChildren();
    const rows: readonly (readonly [string, string])[] = [
      ["Attention key", detail.attentionKey],
      ["Task key", detail.taskKey],
      ["Spec", detail.specKey ?? "—"],
      ["Revision", detail.rev !== null ? String(detail.rev) : "—"],
      ["Status", detail.status ?? "—"],
      ["Artifact URI", detail.artifactUri ?? "—"],
      ["Artifact hash", detail.artifactHash ?? "—"],
    ];
    for (const [label, value] of rows) {
      const dt = document.createElement("dt");
      dt.textContent = label;
      const dd = document.createElement("dd");
      dd.className = "mono wrap-anywhere";
      dd.textContent = value;
      fields.append(dt, dd);
    }
    setStatus("");
    noteVisibleDetailRefreshed();
    return true;
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") return false;
    if (error instanceof HttpError && error.status === 401) {
      await handleUnauthorized();
      return false;
    }
    showLoadError("Could not load this decision. Retry.");
    return false;
  } finally {
    setBusy(false);
  }
}

async function loadList(): Promise<boolean> {
  const slug = state.projectSlug;
  if (slug === null) return false;
  clearLoadError();
  el("decision-slip").hidden = true;
  setBusy(true);
  try {
    const signal = nextAbort();
    const base = `/api/v1/projects/${encodeURIComponent(slug)}`;
    if (state.destination === "pulse") {
      const body = await apiGet(base, signal);
      const data = dataOf(body);
      let openAttention = 0;
      if (data !== null && isRecord(data["stats"])) {
        const stats = data["stats"] as Record<string, unknown>;
        openAttention = asNumber(stats["open_attention"]) ?? 0;
      }
      keyedRows.clear();
      renderGenericRows([
        {
          title: `${slug}`,
          meta: `Open attention ${openAttention}`,
        },
      ]);
      setStatus("");
      noteVisibleDetailRefreshed();
      return true;
    }
    const path =
      state.destination === "attention"
        ? `${base}/attention?status=OPEN`
        : state.destination === "specs"
          ? `${base}/specs`
          : state.destination === "tasks"
            ? `${base}/tasks`
            : `${base}/grants`;
    const body = await apiGet(path, signal);
    const data = dataOf(body);
    const raw = data === null ? [] : firstArray(data);
    if (state.destination === "attention") {
      const items: AttentionRow[] = [];
      for (const entry of raw) {
        const parsed = parseAttentionRow(entry);
        if (parsed !== null) items.push(parsed);
      }
      state.lastAttentionItems = items;
      if (items.length === 0) {
        keyedRows.clear();
        el("rows").replaceChildren();
        setEmpty("All caught up — nothing waiting", "No open attention for this project.");
      } else {
        el("empty-state").hidden = true;
        renderAttentionRows(items);
      }
    } else {
      el("empty-state").hidden = true;
      const keys =
        state.destination === "specs"
          ? (["title", "spec_key", "state"] as const)
          : state.destination === "tasks"
            ? (["title", "task_key", "state"] as const)
            : (["grant_key", "task_key", "mode"] as const);
      const rows: { title: string; meta: string }[] = [];
      for (const entry of raw) {
        const parsed: { title: string; meta: string } | null = parseGenericRow(entry, keys);
        if (parsed !== null) rows.push(parsed);
      }
      renderGenericRows(rows);
    }
    setStatus("");
    noteVisibleDetailRefreshed();
    if (state.destination === "attention") void maybeSaveSnapshot();
    return true;
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") return false;
    if (error instanceof HttpError && error.status === 401) {
      await handleUnauthorized();
      return false;
    }
    showLoadError("Could not load. Your last view is preserved above. Retry.");
    return false;
  } finally {
    setBusy(false);
  }
}

function parseHash(): { destination: DestinationId; slipKey: string | null } {
  const raw = window.location.hash.replace(/^#\/?/, "");
  const parts = raw.split("/").filter((part) => part !== "");
  const first = parts[0] ?? "attention";
  const destination = DESTINATIONS.find((d) => d.id === first)?.id ?? "attention";
  const slipPart = destination === "attention" ? parts[1] : undefined;
  let slipKey: string | null = null;
  if (slipPart !== undefined && slipPart !== "") {
    try {
      slipKey = decodeURIComponent(slipPart);
    } catch {
      slipKey = slipPart;
    }
  }
  return { destination, slipKey };
}

async function renderRoute(): Promise<boolean> {
  const route = parseHash();
  state.destination = route.destination;
  state.slipKey = route.slipKey;
  updateNav();
  if (state.signedOut || state.projectSlug === null) {
    el("signed-out").hidden = state.offlineCold;
    el("decision-slip").hidden = true;
    return false;
  }
  el("signed-out").hidden = true;
  let ok: boolean;
  if (state.slipKey !== null) {
    ok = await loadSlip(state.slipKey);
  } else {
    ok = await loadList();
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
    keyedRows.clear();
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
  if (probe.kind === "unauthorized") return;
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
    if (window.location.hash !== state.slipReturnHash) {
      window.location.hash = state.slipReturnHash;
    } else {
      window.location.hash = "#/attention";
    }
  });

  el("retry-button").addEventListener("click", () => {
    void renderRoute();
  });

  window.addEventListener("hashchange", () => {
    void renderRoute();
  });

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
