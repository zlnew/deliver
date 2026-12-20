// REQ-DLV-020 / AC-DLV-020 and REQ-DLV-024 / AC-DLV-024: pure reducer
// oracle for live sync and offline safety. Every expected state below
// is hand-written from 04-web-ui-mockups §2/§3 and 03-rest-sse §4;
// nothing is computed by the reducer under test.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  LiveSync,
  backoffDelayMs,
  bannerText,
  canWrite,
  initialSyncState,
  reduceSync,
  PENDING_WRITE_TTL_MS,
  type SyncEvent,
  type SyncState,
} from "../src/sync.ts";
import {
  isLoopbackHostname,
  sanitizeSummaryRows,
  snapshotsAllowed,
} from "../src/snapshots.ts";

const AT = "2026-12-19T10:00:00.000Z";
const AT2 = "2026-12-19T10:05:00.000Z";

function apply(state: SyncState, ...events: SyncEvent[]): SyncState {
  let next = state;
  for (const event of events) next = reduceSync(next, event);
  return next;
}

// Hand-written Live state for generation 1, project "billing".
function liveBilling(): SyncState {
  return apply(
    reduceSync(initialSyncState(), {
      type: "switchProject",
      generation: 1,
      projectSlug: "billing",
      hasSnapshot: false,
    }),
    { type: "connected", generation: 1 },
    { type: "authorized", generation: 1 },
    { type: "event", generation: 1, eventId: "evt-001", at: AT },
    { type: "replayDone", generation: 1 },
    { type: "detailRefreshed", generation: 1, at: AT },
  );
}

test("AC-DLV-020 initial state is offline, read-only, no snapshot (REQ-DLV-020)", () => {
  const state = initialSyncState();
  assert.equal(state.status, "OfflineNoSnapshot");
  assert.equal(state.generation, 0);
  assert.equal(state.projectSlug, null);
  assert.equal(state.lastEventId, null);
  assert.deepEqual(state.seenEventIds, []);
  assert.deepEqual(state.bufferedEventIds, []);
  assert.equal(state.authorized, false);
  assert.equal(state.replayed, false);
  assert.equal(state.detailRefreshed, false);
  assert.equal(state.hasSnapshot, false);
  assert.equal(state.pendingWrite, null);
  assert.equal(canWrite(state), false);
  assert.equal(bannerText(state), "No offline copy saved yet");
});

test("AC-DLV-020 events buffer during initial reads, then replay in order (REQ-DLV-020)", () => {
  let state = reduceSync(initialSyncState(), {
    type: "switchProject",
    generation: 1,
    projectSlug: "billing",
    hasSnapshot: false,
  });
  state = reduceSync(state, { type: "connected", generation: 1 });
  assert.equal(state.status, "Syncing");

  state = apply(
    state,
    { type: "event", generation: 1, eventId: "evt-001", at: AT },
    { type: "event", generation: 1, eventId: "evt-002", at: AT },
  );
  // Buffered, not yet applied: cursor has not advanced.
  assert.deepEqual(state.bufferedEventIds, ["evt-001", "evt-002"]);
  assert.deepEqual(state.seenEventIds, []);
  assert.equal(state.lastEventId, null);

  state = apply(
    state,
    { type: "authorized", generation: 1 },
    { type: "replayDone", generation: 1 },
  );
  assert.deepEqual(state.seenEventIds, ["evt-001", "evt-002"]);
  assert.deepEqual(state.bufferedEventIds, []);
  assert.equal(state.lastEventId, "evt-002");
  // Still Syncing: the visible detail has not been refreshed yet.
  assert.equal(state.status, "Syncing");
  assert.equal(canWrite(state), false);
  assert.equal(bannerText(state), "Syncing");

  state = reduceSync(state, { type: "detailRefreshed", generation: 1, at: AT2 });
  assert.equal(state.status, "Live");
  assert.equal(state.lastSyncedAt, AT2);
  assert.equal(canWrite(state), true);
  assert.equal(bannerText(state), null);
});

test("AC-DLV-020 duplicate events are dropped, buffered and live (REQ-DLV-020)", () => {
  let state = liveBilling();
  assert.deepEqual(state.seenEventIds, ["evt-001"]);

  state = reduceSync(state, { type: "event", generation: 1, eventId: "evt-001", at: AT2 });
  assert.deepEqual(state.seenEventIds, ["evt-001"]);
  assert.equal(state.lastEventId, "evt-001");

  state = reduceSync(state, { type: "event", generation: 1, eventId: "evt-002", at: AT2 });
  assert.deepEqual(state.seenEventIds, ["evt-001", "evt-002"]);
  assert.equal(state.lastEventId, "evt-002");
  assert.equal(state.lastSyncedAt, AT2);
});

test("AC-DLV-020 writes stay disabled until authorization + replay + detail refresh (REQ-DLV-020)", () => {
  let state = apply(
    reduceSync(initialSyncState(), {
      type: "switchProject",
      generation: 1,
      projectSlug: "billing",
      hasSnapshot: true,
    }),
    { type: "connected", generation: 1 },
  );
  assert.equal(canWrite(state), false);

  state = reduceSync(state, { type: "authorized", generation: 1 });
  assert.equal(canWrite(state), false);

  state = reduceSync(state, { type: "replayDone", generation: 1 });
  assert.equal(canWrite(state), false);

  state = reduceSync(state, { type: "detailRefreshed", generation: 1, at: AT });
  assert.equal(state.status, "Live");
  assert.equal(canWrite(state), true);

  // A dropped stream revokes the gate immediately and clears the flags.
  state = reduceSync(state, { type: "disconnected", generation: 1 });
  assert.equal(state.status, "OfflineSnapshot");
  assert.equal(state.authorized, false);
  assert.equal(state.replayed, false);
  assert.equal(state.detailRefreshed, false);
  assert.equal(canWrite(state), false);
  assert.equal(bannerText(state), `Offline · last synced ${AT} · read only`);
});

test("AC-DLV-020 flags alone never open the writes gate without a Live stream (REQ-DLV-020)", () => {
  // Authorization, replay and detail flags can be recorded while
  // offline (e.g. a detail load that finished before the stream
  // connected), but canWrite stays false until a Syncing pass
  // completes into Live.
  let state = reduceSync(initialSyncState(), {
    type: "switchProject",
    generation: 1,
    projectSlug: "billing",
    hasSnapshot: false,
  });
  state = apply(
    state,
    { type: "authorized", generation: 1 },
    { type: "replayDone", generation: 1 },
    { type: "detailRefreshed", generation: 1, at: AT },
  );
  assert.equal(state.authorized, true);
  assert.equal(state.replayed, true);
  assert.equal(state.detailRefreshed, true);
  assert.equal(state.status, "OfflineNoSnapshot");
  assert.equal(canWrite(state), false);
  state = reduceSync(state, {
    type: "writeStarted",
    generation: 1,
    key: "key-offline",
    intent: "verify-chain",
    at: AT,
  });
  assert.equal(state.pendingWrite, null);
});

test("AC-DLV-020 backoff is deterministic, starts at 1s and caps at 30s (REQ-DLV-020)", () => {
  const expected = [1000, 2000, 4000, 8000, 16000, 30000, 30000, 30000, 30000];
  for (let attempt = 0; attempt < expected.length; attempt += 1) {
    assert.equal(backoffDelayMs(attempt), expected[attempt], `attempt ${attempt}`);
  }
  assert.equal(backoffDelayMs(1000), 30000);

  // The same schedule appears in state after repeated disconnects, and
  // a successful reconnect resets it.
  let state = liveBilling();
  const delays: (number | null)[] = [];
  for (let i = 0; i < 7; i += 1) {
    state = reduceSync(state, { type: "disconnected", generation: 1 });
    delays.push(state.nextRetryDelayMs);
    state = reduceSync(state, { type: "connected", generation: 1 });
  }
  // Each reconnect succeeded, so the attempt counter reset and every
  // retry delay is the first step again.
  assert.deepEqual(delays, [1000, 1000, 1000, 1000, 1000, 1000, 1000]);

  let escalating = reduceSync(liveBilling(), { type: "disconnected", generation: 1 });
  assert.equal(escalating.nextRetryDelayMs, 1000);
  escalating = reduceSync(escalating, { type: "disconnected", generation: 1 });
  assert.equal(escalating.nextRetryDelayMs, 2000);
  escalating = reduceSync(escalating, { type: "disconnected", generation: 1 });
  assert.equal(escalating.nextRetryDelayMs, 4000);
});

test("AC-DLV-020 LiveSync reconnects through the injected timer with bounded delays (REQ-DLV-020)", async () => {
  const scheduled: { fn: () => void; ms: number }[] = [];
  const sync = new LiveSync({
    openStream: () => Promise.reject(new TypeError("network down")),
    setTimeoutFn: (fn, ms) => {
      scheduled.push({ fn, ms });
      return scheduled.length;
    },
    clearTimeoutFn: () => {},
    nowFn: () => new Date(AT),
    tokenProvider: () => "",
    onState: () => {},
    onConnected: () => {},
    onAppliedEvent: () => {},
    onUnauthorized: () => {},
    onCursorInvalid: () => {},
  });
  sync.beginProject("billing", { hasSnapshot: false, lastEventId: null, lastSyncedAt: null });
  const flush = async (): Promise<void> => {
    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));
  };
  await flush();
  assert.equal(scheduled.length, 1);
  assert.equal(scheduled[0]?.ms, 1000);

  scheduled[0]?.fn();
  await flush();
  assert.equal(scheduled.length, 2);
  assert.equal(scheduled[1]?.ms, 2000);

  scheduled[1]?.fn();
  await flush();
  assert.equal(scheduled[2]?.ms, 4000);

  // Drive many attempts; every scheduled delay stays within 1s..30s.
  let fired = 3;
  while (fired < 12) {
    const slot = scheduled[fired - 1];
    assert.ok(slot !== undefined);
    assert.ok(slot.ms >= 1000 && slot.ms <= 30000, `delay ${slot.ms} bounded`);
    slot.fn();
    await flush();
    fired += 1;
  }
  assert.equal(scheduled[11]?.ms, 30000);
  sync.stop();
});

test("AC-DLV-020 invalid cursor resets the cursor and reopens from the beginning (REQ-DLV-020)", () => {
  let state = liveBilling();
  state = reduceSync(state, { type: "invalidCursor", generation: 1 });
  assert.equal(state.status, "Syncing");
  assert.equal(state.lastEventId, null);
  assert.deepEqual(state.seenEventIds, []);
  assert.deepEqual(state.bufferedEventIds, []);
  assert.equal(state.authorized, false);
  assert.equal(state.replayed, false);
  assert.equal(state.detailRefreshed, false);
  assert.equal(state.nextRetryDelayMs, null);
  assert.equal(canWrite(state), false);

  // Replay from the beginning applies the full history again.
  state = apply(
    state,
    { type: "event", generation: 1, eventId: "evt-001", at: AT },
    { type: "authorized", generation: 1 },
    { type: "replayDone", generation: 1 },
    { type: "detailRefreshed", generation: 1, at: AT2 },
  );
  assert.equal(state.status, "Live");
  assert.equal(state.lastEventId, "evt-001");
});

test("AC-DLV-024 unauthorized clears cursor, seen ids, snapshot flag and pending write (REQ-DLV-024)", () => {
  let state = apply(
    reduceSync(initialSyncState(), {
      type: "switchProject",
      generation: 1,
      projectSlug: "billing",
      hasSnapshot: true,
    }),
    { type: "snapshotLoaded", generation: 1, lastEventId: "evt-009", at: AT },
    { type: "connected", generation: 1 },
    { type: "authorized", generation: 1 },
    { type: "replayDone", generation: 1 },
    { type: "detailRefreshed", generation: 1, at: AT },
  );
  assert.equal(state.status, "Live");
  state = apply(
    state,
    { type: "writeStarted", generation: 1, key: "key-1", intent: "verify", at: AT },
    { type: "writeUncertain", generation: 1, key: "key-1" },
  );
  assert.equal(state.pendingWrite?.phase, "uncertain");

  state = reduceSync(state, { type: "unauthorized", generation: 1 });
  assert.equal(state.status, "OfflineNoSnapshot");
  assert.equal(state.hasSnapshot, false);
  assert.equal(state.lastEventId, null);
  assert.deepEqual(state.seenEventIds, []);
  assert.deepEqual(state.bufferedEventIds, []);
  assert.equal(state.pendingWrite, null);
  assert.equal(canWrite(state), false);
  assert.equal(bannerText(state), "No offline copy saved yet");
});

test("AC-DLV-024 a late event from the old generation cannot mutate the new project (REQ-DLV-024)", () => {
  let state = liveBilling();
  state = reduceSync(state, {
    type: "switchProject",
    generation: 2,
    projectSlug: "editorial",
    hasSnapshot: false,
  });
  assert.equal(state.generation, 2);
  assert.equal(state.projectSlug, "editorial");
  assert.equal(state.status, "OfflineNoSnapshot");
  assert.equal(state.lastEventId, null);

  const stale: SyncEvent[] = [
    { type: "event", generation: 1, eventId: "evt-late", at: AT2 },
    { type: "connected", generation: 1 },
    { type: "disconnected", generation: 1 },
    { type: "authorized", generation: 1 },
    { type: "detailRefreshed", generation: 1, at: AT2 },
    { type: "unauthorized", generation: 1 },
    { type: "writeStarted", generation: 1, key: "key-stale", intent: "verify", at: AT2 },
  ];
  for (const event of stale) {
    const next = reduceSync(state, event);
    assert.equal(next.status, "OfflineNoSnapshot");
    assert.equal(next.projectSlug, "editorial");
    assert.equal(next.generation, 2);
    assert.equal(next.lastEventId, null);
    assert.deepEqual(next.seenEventIds, []);
    assert.deepEqual(next.bufferedEventIds, []);
    assert.equal(next.authorized, false);
    assert.equal(next.pendingWrite, null);
    assert.equal(canWrite(next), false);
  }
});

test("AC-DLV-024 uncertain POST stays pending; explicit same-key retry only after reconcile, within TTL (REQ-DLV-024)", () => {
  let state = liveBilling();

  // Writes cannot even start before Live.
  const denied = reduceSync(
    reduceSync(initialSyncState(), {
      type: "switchProject",
      generation: 1,
      projectSlug: "billing",
      hasSnapshot: false,
    }),
    { type: "writeStarted", generation: 1, key: "key-0", intent: "verify", at: AT },
  );
  assert.equal(denied.pendingWrite, null);

  state = reduceSync(state, {
    type: "writeStarted",
    generation: 1,
    key: "key-1",
    intent: "verify-chain",
    at: AT,
  });
  assert.deepEqual(state.pendingWrite, {
    key: "key-1",
    intent: "verify-chain",
    startedAt: AT,
    attempts: 1,
    phase: "inflight",
  });

  // A retry event while the first POST outcome is unknown is ignored:
  // nothing retries silently.
  state = reduceSync(state, { type: "writeRetry", generation: 1, key: "key-1", at: AT });
  assert.equal(state.pendingWrite?.attempts, 1);
  assert.equal(state.pendingWrite?.phase, "inflight");

  state = reduceSync(state, { type: "writeUncertain", generation: 1, key: "key-1" });
  assert.equal(state.pendingWrite?.phase, "uncertain");
  assert.equal(state.pendingWrite?.attempts, 1);

  // Still no silent retry from inside the uncertain phase.
  state = reduceSync(state, { type: "writeRetry", generation: 1, key: "key-1", at: AT });
  assert.equal(state.pendingWrite?.attempts, 1);

  // Reconcile by GET: the effect is not present -> explicit retry offered.
  state = reduceSync(state, {
    type: "writeReconciled",
    generation: 1,
    key: "key-1",
    found: false,
  });
  assert.equal(state.pendingWrite?.phase, "retryable");

  // A retry under a DIFFERENT key is refused (would double-apply).
  state = reduceSync(state, { type: "writeRetry", generation: 1, key: "key-2", at: AT });
  assert.equal(state.pendingWrite?.attempts, 1);
  assert.equal(state.pendingWrite?.key, "key-1");

  // Explicit retry with the ORIGINAL key inside the TTL.
  state = reduceSync(state, { type: "writeRetry", generation: 1, key: "key-1", at: AT2 });
  assert.equal(state.pendingWrite?.attempts, 2);
  assert.equal(state.pendingWrite?.phase, "inflight");

  // Success clears the pending write.
  state = reduceSync(state, { type: "writeUncertain", generation: 1, key: "key-1" });
  state = reduceSync(state, {
    type: "writeReconciled",
    generation: 1,
    key: "key-1",
    found: true,
  });
  assert.equal(state.pendingWrite, null);
});

test("AC-DLV-024 pending retry is refused after the 24h idempotency TTL (REQ-DLV-024)", () => {
  assert.equal(PENDING_WRITE_TTL_MS, 86_400_000);
  let state = apply(
    liveBilling(),
    { type: "writeStarted", generation: 1, key: "key-1", intent: "verify-chain", at: AT },
    { type: "writeUncertain", generation: 1, key: "key-1" },
    { type: "writeReconciled", generation: 1, key: "key-1", found: false },
  );
  assert.equal(state.pendingWrite?.phase, "retryable");

  const afterTtl = new Date(new Date(AT).getTime() + PENDING_WRITE_TTL_MS + 1000).toISOString();
  state = reduceSync(state, { type: "writeRetry", generation: 1, key: "key-1", at: afterTtl });
  assert.equal(state.pendingWrite?.attempts, 1);
  assert.equal(state.pendingWrite?.phase, "retryable");

  // One millisecond inside the TTL still retries explicitly.
  const insideTtl = new Date(new Date(AT).getTime() + PENDING_WRITE_TTL_MS - 1).toISOString();
  state = reduceSync(state, { type: "writeRetry", generation: 1, key: "key-1", at: insideTtl });
  assert.equal(state.pendingWrite?.attempts, 2);
});

test("AC-DLV-024 writeRetry is refused unless the sync state can write (REQ-DLV-024)", () => {
  const retryable = apply(
    liveBilling(),
    { type: "writeStarted", generation: 1, key: "key-1", intent: "attention-resolve", at: AT },
    { type: "writeUncertain", generation: 1, key: "key-1" },
    { type: "writeReconciled", generation: 1, key: "key-1", found: false },
  );
  assert.equal(retryable.pendingWrite?.phase, "retryable");
  assert.equal(retryable.status, "Live");

  // Offline: the retry event must leave the state untouched — no
  // inflight transition, no attempt consumed, write stays pending.
  const offline = reduceSync(retryable, { type: "disconnected", generation: 1 });
  assert.notEqual(offline.status, "Live");
  const afterOfflineRetry = reduceSync(offline, { type: "writeRetry", generation: 1, key: "key-1", at: AT2 });
  assert.equal(afterOfflineRetry.status, offline.status);
  assert.equal(afterOfflineRetry.pendingWrite?.attempts, 1);
  assert.equal(afterOfflineRetry.pendingWrite?.phase, "retryable");
  assert.equal(afterOfflineRetry.pendingWrite?.key, "key-1");

  // Syncing (reconnecting, gates not yet re-earned): also refused.
  const syncing = reduceSync(retryable, { type: "connected", generation: 1 });
  assert.equal(syncing.status, "Syncing");
  const afterSyncingRetry = reduceSync(syncing, { type: "writeRetry", generation: 1, key: "key-1", at: AT2 });
  assert.equal(afterSyncingRetry.pendingWrite?.attempts, 1);
  assert.equal(afterSyncingRetry.pendingWrite?.phase, "retryable");

  // Positive control: still Live -> the explicit retry proceeds.
  const afterLiveRetry = reduceSync(retryable, { type: "writeRetry", generation: 1, key: "key-1", at: AT2 });
  assert.equal(afterLiveRetry.pendingWrite?.attempts, 2);
  assert.equal(afterLiveRetry.pendingWrite?.phase, "inflight");
});

test("AC-DLV-024 offline banners use the exact design strings (REQ-DLV-024)", () => {
  const noSnap = initialSyncState();
  assert.equal(bannerText(noSnap), "No offline copy saved yet");

  let snap = reduceSync(noSnap, {
    type: "switchProject",
    generation: 1,
    projectSlug: "billing",
    hasSnapshot: true,
  });
  snap = reduceSync(snap, {
    type: "snapshotLoaded",
    generation: 1,
    lastEventId: "evt-009",
    at: "2026-12-19T09:30:00.000Z",
  });
  assert.equal(snap.status, "OfflineSnapshot");
  assert.equal(snap.lastEventId, "evt-009");
  assert.equal(
    bannerText(snap),
    "Offline · last synced 2026-12-19T09:30:00.000Z · read only",
  );
});

test("AC-DLV-024 snapshots are unauthenticated-loopback only (REQ-DLV-024)", () => {
  assert.equal(isLoopbackHostname("127.0.0.1"), true);
  assert.equal(isLoopbackHostname("localhost"), true);
  assert.equal(isLoopbackHostname("[::1]"), true);
  assert.equal(isLoopbackHostname("::1"), true);
  assert.equal(isLoopbackHostname("192.168.1.20"), false);
  assert.equal(isLoopbackHostname("deliver.example.com"), false);

  assert.equal(snapshotsAllowed({ authenticated: false, hostname: "127.0.0.1" }), true);
  assert.equal(snapshotsAllowed({ authenticated: true, hostname: "127.0.0.1" }), false);
  assert.equal(snapshotsAllowed({ authenticated: false, hostname: "192.168.1.20" }), false);
  assert.equal(snapshotsAllowed({ authenticated: true, hostname: "192.168.1.20" }), false);
});

test("AC-DLV-024 snapshot summaries strip tokens, evidence, excerpts and bodies (REQ-DLV-024)", () => {
  const rows = sanitizeSummaryRows([
    {
      attention_key: "ATN-001",
      task_key: "TASK-001",
      title: "Checkout review",
      status: "OPEN",
      reason: "Spec changed",
      token: "secret-token-value",
      authorization: "Bearer secret-token-value",
      evidence_summary: "private evidence body",
      excerpt: "private excerpt",
      comment: "private comment",
      artifact_hash: "a".repeat(64),
    },
    { attention_key: "", task_key: "TASK-002" },
    "not-a-row",
    { task_key: "TASK-003" },
  ]);
  assert.deepEqual(rows, [
    {
      attentionKey: "ATN-001",
      taskKey: "TASK-001",
      title: "Checkout review",
      status: "OPEN",
      reason: "Spec changed",
    },
  ]);
  assert.equal(JSON.stringify(rows).includes("secret"), false);
  assert.equal(JSON.stringify(rows).includes("private"), false);
});
