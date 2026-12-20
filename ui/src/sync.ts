// Live sync state machine + SSE client (REQ-DLV-020 / AC-DLV-020,
// REQ-DLV-024 / AC-DLV-024). The reducer is pure and DOM-free so it
// can be unit-tested under Node; LiveSync drives it with fetch
// streaming (never EventSource: the bearer token travels in an
// Authorization header, never in a URL). The browser transport
// hosts that fetch in a dedicated worker (see main.ts) so that
// expected HTTP errors on the page console stay clean.
//
// Protocol (04 §2, REST §4, sequence §7): open the project stream
// BEFORE loading visible records; buffer events during the initial
// reads; replay and dedup by event id; writes stay disabled until
// authorization, replay and a fresh visible-detail refresh have all
// succeeded. Resume with Last-Event-ID (wins over since); an invalid
// cursor (400 VALIDATION_ERROR before streaming) resets and reopens
// from the beginning. Every callback carries the generation it was
// created under; events from an older generation are ignored.
export type SyncStatus = "OfflineNoSnapshot" | "OfflineSnapshot" | "Syncing" | "Live";

export interface PendingWrite {
  readonly key: string;
  readonly intent: string;
  readonly startedAt: string;
  readonly attempts: number;
  readonly phase: "inflight" | "uncertain" | "retryable";
}

export interface SyncState {
  readonly status: SyncStatus;
  readonly generation: number;
  readonly projectSlug: string | null;
  readonly lastEventId: string | null;
  readonly seenEventIds: readonly string[];
  readonly bufferedEventIds: readonly string[];
  readonly authorized: boolean;
  readonly replayed: boolean;
  readonly detailRefreshed: boolean;
  readonly backoffAttempt: number;
  readonly nextRetryDelayMs: number | null;
  readonly lastSyncedAt: string | null;
  readonly hasSnapshot: boolean;
  readonly pendingWrite: PendingWrite | null;
}

export type SyncEvent =
  | { readonly type: "connected"; readonly generation: number }
  | { readonly type: "event"; readonly generation: number; readonly eventId: string; readonly at: string }
  | { readonly type: "disconnected"; readonly generation: number }
  | { readonly type: "unauthorized"; readonly generation: number }
  | { readonly type: "invalidCursor"; readonly generation: number }
  | { readonly type: "switchProject"; readonly generation: number; readonly projectSlug: string; readonly hasSnapshot: boolean }
  | { readonly type: "authorized"; readonly generation: number }
  | { readonly type: "replayDone"; readonly generation: number }
  | { readonly type: "detailRefreshed"; readonly generation: number; readonly at: string }
  | { readonly type: "snapshotLoaded"; readonly generation: number; readonly lastEventId: string | null; readonly at: string }
  | { readonly type: "snapshotSaved"; readonly generation: number; readonly at: string }
  | { readonly type: "writeStarted"; readonly generation: number; readonly key: string; readonly intent: string; readonly at: string }
  | { readonly type: "writeSucceeded"; readonly generation: number; readonly key: string }
  | { readonly type: "writeFailed"; readonly generation: number; readonly key: string }
  | { readonly type: "writeUncertain"; readonly generation: number; readonly key: string }
  | { readonly type: "writeReconciled"; readonly generation: number; readonly key: string; readonly found: boolean }
  | { readonly type: "writeRetry"; readonly generation: number; readonly key: string; readonly at: string };

// REST §2: idempotency replays expire after 24h UTC. An explicit
// retry of an uncertain POST is only offered inside that TTL.
export const PENDING_WRITE_TTL_MS = 86_400_000;

// Bounded dedup memory: the most recent applied ids. A replayed id
// older than the window is also <= lastEventId ordering on the
// server side, but the window keeps the state small in the shell.
const SEEN_WINDOW = 512;

export function initialSyncState(): SyncState {
  return {
    status: "OfflineNoSnapshot",
    generation: 0,
    projectSlug: null,
    lastEventId: null,
    seenEventIds: [],
    bufferedEventIds: [],
    authorized: false,
    replayed: false,
    detailRefreshed: false,
    backoffAttempt: 0,
    nextRetryDelayMs: null,
    lastSyncedAt: null,
    hasSnapshot: false,
    pendingWrite: null,
  };
}

// Deterministic bounded backoff: 1s, 2s, 4s, 8s, 16s, then 30s cap.
export function backoffDelayMs(attempt: number): number {
  const step = attempt < 0 ? 0 : attempt;
  return Math.min(1000 * 2 ** step, 30_000);
}

export function canWrite(state: SyncState): boolean {
  return (
    state.status === "Live" &&
    state.authorized &&
    state.replayed &&
    state.detailRefreshed
  );
}

export function bannerText(state: SyncState): string | null {
  switch (state.status) {
    case "Live":
      return null;
    case "Syncing":
      return "Syncing";
    case "OfflineSnapshot":
      return `Offline · last synced ${state.lastSyncedAt ?? ""} · read only`;
    case "OfflineNoSnapshot":
      return "No offline copy saved yet";
  }
}

function maybeLive(state: SyncState): SyncState {
  // Live is earned only at the end of a Syncing pass: an offline
  // state that merely recorded flags must not flip to Live.
  if (state.status !== "Syncing") return state;
  if (state.authorized && state.replayed && state.detailRefreshed) {
    return { ...state, status: "Live" };
  }
  return state;
}

function appendSeen(seen: readonly string[], eventId: string): readonly string[] {
  const next = [...seen, eventId];
  return next.length > SEEN_WINDOW ? next.slice(next.length - SEEN_WINDOW) : next;
}

function offlineStatus(hasSnapshot: boolean): SyncStatus {
  return hasSnapshot ? "OfflineSnapshot" : "OfflineNoSnapshot";
}

export function reduceSync(state: SyncState, event: SyncEvent): SyncState {
  if (event.type === "switchProject") {
    if (event.generation <= state.generation) return state;
    return {
      status: offlineStatus(event.hasSnapshot),
      generation: event.generation,
      projectSlug: event.projectSlug,
      lastEventId: null,
      seenEventIds: [],
      bufferedEventIds: [],
      authorized: false,
      replayed: false,
      detailRefreshed: false,
      backoffAttempt: 0,
      nextRetryDelayMs: null,
      lastSyncedAt: null,
      hasSnapshot: event.hasSnapshot,
      pendingWrite: null,
    };
  }
  if (event.generation !== state.generation) return state;

  switch (event.type) {
    case "connected":
      // A fresh stream re-earns the writes gate from scratch.
      return {
        ...state,
        status: "Syncing",
        authorized: false,
        replayed: false,
        detailRefreshed: false,
        bufferedEventIds: [],
        backoffAttempt: 0,
        nextRetryDelayMs: null,
      };
    case "event": {
      if (state.status === "Syncing") {
        if (
          state.seenEventIds.includes(event.eventId) ||
          state.bufferedEventIds.includes(event.eventId)
        ) {
          return state;
        }
        return { ...state, bufferedEventIds: [...state.bufferedEventIds, event.eventId] };
      }
      if (state.status !== "Live") return state;
      if (state.seenEventIds.includes(event.eventId)) return state;
      return {
        ...state,
        seenEventIds: appendSeen(state.seenEventIds, event.eventId),
        lastEventId: event.eventId,
        lastSyncedAt: event.at,
      };
    }
    case "disconnected": {
      const attempt = state.backoffAttempt + 1;
      return {
        ...state,
        status: offlineStatus(state.hasSnapshot),
        authorized: false,
        replayed: false,
        detailRefreshed: false,
        bufferedEventIds: [],
        backoffAttempt: attempt,
        nextRetryDelayMs: backoffDelayMs(attempt - 1),
      };
    }
    case "unauthorized":
      return {
        ...state,
        status: "OfflineNoSnapshot",
        lastEventId: null,
        seenEventIds: [],
        bufferedEventIds: [],
        authorized: false,
        replayed: false,
        detailRefreshed: false,
        backoffAttempt: 0,
        nextRetryDelayMs: null,
        hasSnapshot: false,
        pendingWrite: null,
      };
    case "invalidCursor":
      return {
        ...state,
        status: "Syncing",
        lastEventId: null,
        seenEventIds: [],
        bufferedEventIds: [],
        authorized: false,
        replayed: false,
        detailRefreshed: false,
        backoffAttempt: 0,
        nextRetryDelayMs: null,
      };
    case "authorized":
      return maybeLive({ ...state, authorized: true });
    case "replayDone": {
      let seen = state.seenEventIds;
      let lastEventId = state.lastEventId;
      for (const id of state.bufferedEventIds) {
        if (!seen.includes(id)) seen = appendSeen(seen, id);
        lastEventId = id;
      }
      return maybeLive({
        ...state,
        seenEventIds: seen,
        lastEventId,
        bufferedEventIds: [],
        replayed: true,
      });
    }
    case "detailRefreshed":
      return maybeLive({
        ...state,
        detailRefreshed: true,
        lastSyncedAt: event.at,
      });
    case "snapshotLoaded":
      return {
        ...state,
        status: "OfflineSnapshot",
        hasSnapshot: true,
        lastEventId: event.lastEventId,
        lastSyncedAt: event.at,
      };
    case "snapshotSaved":
      return { ...state, hasSnapshot: true, lastSyncedAt: event.at };
    case "writeStarted": {
      if (!canWrite(state) || state.pendingWrite !== null) return state;
      return {
        ...state,
        pendingWrite: {
          key: event.key,
          intent: event.intent,
          startedAt: event.at,
          attempts: 1,
          phase: "inflight",
        },
      };
    }
    case "writeSucceeded":
    case "writeFailed": {
      if (state.pendingWrite === null || state.pendingWrite.key !== event.key) return state;
      return { ...state, pendingWrite: null };
    }
    case "writeUncertain": {
      const pending = state.pendingWrite;
      if (pending === null || pending.key !== event.key) return state;
      return { ...state, pendingWrite: { ...pending, phase: "uncertain" } };
    }
    case "writeReconciled": {
      const pending = state.pendingWrite;
      if (pending === null || pending.key !== event.key) return state;
      if (event.found) return { ...state, pendingWrite: null };
      return { ...state, pendingWrite: { ...pending, phase: "retryable" } };
    }
    case "writeRetry": {
      // A pending POST may only be resent from a writable (Live)
      // state; Offline/Syncing retries leave the write untouched.
      if (!canWrite(state)) return state;
      const pending = state.pendingWrite;
      if (pending === null || pending.key !== event.key) return state;
      if (pending.phase !== "retryable") return state;
      const started = Date.parse(pending.startedAt);
      const at = Date.parse(event.at);
      if (!Number.isFinite(started) || !Number.isFinite(at)) return state;
      if (at - started >= PENDING_WRITE_TTL_MS) return state;
      return {
        ...state,
        pendingWrite: { ...pending, attempts: pending.attempts + 1, phase: "inflight" },
      };
    }
  }
}

export interface StreamSession {
  readonly status: number;
  readonly errorBody: string;
  chunks(): AsyncIterable<string>;
  abort(): void;
}

export type OpenStreamFn = (
  url: string,
  headers: Readonly<Record<string, string>>,
  signal: AbortSignal,
) => Promise<StreamSession>;

export interface LiveSyncDeps {
  readonly openStream: OpenStreamFn;
  readonly setTimeoutFn: (fn: () => void, ms: number) => unknown;
  readonly clearTimeoutFn: (handle: unknown) => void;
  readonly nowFn: () => Date;
  readonly tokenProvider: () => string;
  readonly onState: (state: SyncState) => void;
  readonly onConnected: () => void;
  readonly onAppliedEvent: (eventId: string, entityKey: string | null) => void;
  readonly onUnauthorized: () => void;
  readonly onCursorInvalid: () => void;
}

interface SseFrame {
  readonly id: string | null;
  readonly eventType: string;
  readonly data: string;
}

function parseFrames(text: string): { frames: SseFrame[]; rest: string } {
  const frames: SseFrame[] = [];
  let rest = text;
  for (;;) {
    const boundary = rest.indexOf("\n\n");
    if (boundary === -1) break;
    const block = rest.slice(0, boundary);
    rest = rest.slice(boundary + 2);
    let id: string | null = null;
    let eventType = "message";
    const dataLines: string[] = [];
    for (const rawLine of block.split("\n")) {
      const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
      if (line.startsWith(":")) continue;
      if (line.startsWith("id:")) {
        id = line.slice(3).trim();
      } else if (line.startsWith("event:")) {
        eventType = line.slice(6).trim();
      } else if (line.startsWith("data:")) {
        dataLines.push(line.slice(5).replace(/^ /, ""));
      }
    }
    if (id !== null || dataLines.length > 0) {
      frames.push({ id, eventType, data: dataLines.join("\n") });
    }
  }
  return { frames, rest };
}

function frameEventId(frame: SseFrame): string | null {
  if (frame.id !== null && frame.id !== "") return frame.id;
  try {
    const parsed: unknown = JSON.parse(frame.data);
    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
      const value = (parsed as Record<string, unknown>)["event_id"];
      if (typeof value === "string" && value !== "") return value;
    }
  } catch {
    return null;
  }
  return null;
}

function frameEntityKey(frame: SseFrame): string | null {
  try {
    const parsed: unknown = JSON.parse(frame.data);
    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
      const value = (parsed as Record<string, unknown>) ["entity_key"];
      if (typeof value === "string" && value !== "") return value;
    }
  } catch {
    return null;
  }
  return null;
}

function errorCodeOfBody(body: string): string | null {
  try {
    const parsed: unknown = JSON.parse(body);
    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
      const error = (parsed as Record<string, unknown>)["error"];
      if (typeof error === "object" && error !== null && !Array.isArray(error)) {
        const code = (error as Record<string, unknown>)["code"];
        if (typeof code === "string") return code;
      }
    }
  } catch {
    return null;
  }
  return null;
}

export class LiveSync {
  private readonly deps: LiveSyncDeps;
  private state: SyncState = initialSyncState();
  private currentSession: StreamSession | null = null;
  private currentController: AbortController | null = null;
  private timer: unknown = null;
  private running = false;

  constructor(deps: LiveSyncDeps) {
    this.deps = deps;
  }

  getState(): SyncState {
    return this.state;
  }

  dispatch(event: SyncEvent): SyncState {
    const before = this.state;
    this.state = reduceSync(this.state, event);
    if (this.state !== before) this.deps.onState(this.state);
    return this.state;
  }

  beginProject(
    slug: string,
    init: {
      readonly hasSnapshot: boolean;
      readonly lastEventId: string | null;
      readonly lastSyncedAt: string | null;
    },
  ): void {
    this.teardownStream();
    const generation = this.state.generation + 1;
    this.dispatch({
      type: "switchProject",
      generation,
      projectSlug: slug,
      hasSnapshot: init.hasSnapshot,
    });
    if (init.lastEventId !== null || init.lastSyncedAt !== null) {
      this.dispatch({
        type: "snapshotLoaded",
        generation,
        lastEventId: init.lastEventId,
        at: init.lastSyncedAt ?? this.deps.nowFn().toISOString(),
      });
      // snapshotLoaded forces OfflineSnapshot; the stream below will
      // move us to Syncing as soon as it connects.
      this.state = { ...this.state, status: init.hasSnapshot ? "OfflineSnapshot" : "OfflineNoSnapshot" };
    }
    this.running = true;
    void this.runLoop(generation, slug);
  }

  stop(): void {
    this.running = false;
    this.teardownStream();
  }

  stopForSwitch(slug: string): void {
    this.running = false;
    this.teardownStream();
    this.dispatch({
      type: "switchProject",
      generation: this.state.generation + 1,
      projectSlug: slug,
      hasSnapshot: false,
    });
  }

  private teardownStream(): void {
    if (this.timer !== null) {
      this.deps.clearTimeoutFn(this.timer);
      this.timer = null;
    }
    if (this.currentController !== null) {
      this.currentController.abort();
      this.currentController = null;
    }
    if (this.currentSession !== null) {
      this.currentSession.abort();
      this.currentSession = null;
    }
  }

  private wait(ms: number): Promise<void> {
    return new Promise((resolve) => {
      this.timer = this.deps.setTimeoutFn(() => {
        this.timer = null;
        resolve();
      }, ms);
    });
  }

  private isCurrent(generation: number): boolean {
    return this.running && this.state.generation === generation;
  }

  private async runLoop(generation: number, slug: string): Promise<void> {
    let cursorResetAttempted = false;
    while (this.isCurrent(generation)) {
      const controller = new AbortController();
      this.currentController = controller;
      let session: StreamSession | null = null;
      try {
        const headers: Record<string, string> = { accept: "text/event-stream" };
        const token = this.deps.tokenProvider();
        if (token !== "") headers["authorization"] = `Bearer ${token}`;
        const cursor = this.state.lastEventId;
        if (cursor !== null) headers["last-event-id"] = cursor;
        session = await this.deps.openStream(
          `/api/v1/events?project=${encodeURIComponent(slug)}`,
          headers,
          controller.signal,
        );
        this.currentSession = session;
        if (!this.isCurrent(generation)) return;
        if (session.status === 401) {
          this.dispatch({ type: "unauthorized", generation });
          this.deps.onUnauthorized();
          return;
        }
        if (session.status === 400) {
          const code = errorCodeOfBody(session.errorBody);
          if (!this.isCurrent(generation)) return;
          if (code === "VALIDATION_ERROR" && !cursorResetAttempted) {
            cursorResetAttempted = true;
            this.dispatch({ type: "invalidCursor", generation });
            this.deps.onCursorInvalid();
            continue;
          }
          throw new Error("events rejected");
        }
        if (session.status < 200 || session.status >= 300) {
          throw new Error(`events http ${session.status}`);
        }
        cursorResetAttempted = false;
        this.dispatch({ type: "connected", generation });
        this.deps.onConnected();
        await this.readChunks(session, generation);
        if (!this.isCurrent(generation)) return;
        this.dispatch({ type: "disconnected", generation });
      } catch (error) {
        if (!this.isCurrent(generation)) return;
        if (controller.signal.aborted) return;
        void error;
        this.dispatch({ type: "disconnected", generation });
      } finally {
        if (this.currentController === controller) this.currentController = null;
        if (session !== null && this.currentSession === session) {
          this.currentSession = null;
        }
      }
      if (!this.isCurrent(generation)) return;
      const delay = this.state.nextRetryDelayMs ?? backoffDelayMs(0);
      await this.wait(delay);
    }
  }

  private async readChunks(session: StreamSession, generation: number): Promise<void> {
    let buffer = "";
    for await (const text of session.chunks()) {
      buffer += text;
      const parsed = parseFrames(buffer);
      buffer = parsed.rest;
      for (const frame of parsed.frames) {
        if (!this.isCurrent(generation)) return;
        const eventId = frameEventId(frame);
        if (eventId === null) continue;
        const before = this.state;
        this.dispatch({
          type: "event",
          generation,
          eventId,
          at: this.deps.nowFn().toISOString(),
        });
        if (
          this.state !== before &&
          (this.state.status === "Live" || this.state.status === "Syncing")
        ) {
          this.deps.onAppliedEvent(eventId, frameEntityKey(frame));
        }
      }
    }
  }
}
