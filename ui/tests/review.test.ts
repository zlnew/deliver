// TASK-029 (REQ-DLV-012/013/006, AC-DLV-006/012/013): pure write-review
// logic oracles. Expected values are hand-written from
// 03-rest-sse-contract §3.10 and 04-web-ui-mockups §4; nothing is
// computed by the code under test.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  approveEligibility,
  canSendWrite,
  fetchAllPages,
  gateAllowsNote,
  isRelevantToDialog,
  refreshErrorAction,
  newIdempotencyKey,
  overrideEligibility,
  repinSelectionValid,
  retainedBlockedSelection,
} from "../src/review.ts";
import {
  initialSyncState,
  reduceSync,
  type SyncState,
} from "../src/sync.ts";

function liveState(): SyncState {
  let s = reduceSync(initialSyncState(), {
    type: "switchProject",
    generation: 1,
    projectSlug: "billing",
    hasSnapshot: false,
  });
  s = reduceSync(s, { type: "connected", generation: 1 });
  s = reduceSync(s, { type: "authorized", generation: 1 });
  s = reduceSync(s, { type: "replayDone", generation: 1 });
  s = reduceSync(s, { type: "detailRefreshed", generation: 1, at: "2026-12-19T10:00:00.000Z" });
  return s;
}

test("canSendWrite: only Live with a settled pending slot may write (REQ-DLV-024)", () => {
  assert.equal(canSendWrite(liveState()), true);
  const offline = reduceSync(liveState(), { type: "disconnected", generation: 1 });
  assert.equal(canSendWrite(offline), false);
  const pending = reduceSync(liveState(), {
    type: "writeStarted",
    generation: 1,
    key: "k-1",
    intent: "attention-resolve",
    at: "2026-12-19T10:00:00.000Z",
  });
  assert.equal(canSendWrite(pending), false);
  assert.equal(canSendWrite(initialSyncState()), false);
});

test("newIdempotencyKey: fresh key per intent, never empty (REQ-DLV-012)", () => {
  const a = newIdempotencyKey();
  const b = newIdempotencyKey();
  assert.ok(a.length >= 8);
  assert.ok(b.length >= 8);
  assert.notEqual(a, b);
});

test("approveEligibility: complete fresh nonfailed machine evidence approves (REQ-DLV-012)", () => {
  const ok = approveEligibility({
    artifactHash: "a".repeat(64),
    hasDrift: false,
    hasAmbiguity: false,
    machineAcKeys: ["AC-001", "AC-002", "AC-004"],
    attestations: [
      { acKey: "AC-001", kind: "SPEC", status: "PASS" },
      { acKey: "AC-002", kind: "DETERMINISTIC", status: "PASS" },
      { acKey: "AC-004", kind: "EVAL", status: "BORDERLINE" },
    ],
  });
  assert.equal(ok.eligible, true);
  assert.deepEqual(ok.problems, []);
});

test("approveEligibility: FAIL, missing, drift, ambiguity and no hash each block APPROVE (REQ-DLV-012)", () => {
  const base = {
    artifactHash: "a".repeat(64),
    hasDrift: false,
    hasAmbiguity: false,
    machineAcKeys: ["AC-001", "AC-002"],
    attestations: [
      { acKey: "AC-001", kind: "SPEC", status: "PASS" },
      { acKey: "AC-002", kind: "DETERMINISTIC", status: "FAIL" },
    ],
  };
  const failed = approveEligibility(base);
  assert.equal(failed.eligible, false);
  assert.ok(failed.problems.some((p) => p.includes("AC-002")));

  const missing = approveEligibility({ ...base, attestations: [base.attestations[0]!] });
  assert.equal(missing.eligible, false);
  assert.ok(missing.problems.some((p) => p.includes("AC-002")));

  assert.equal(approveEligibility({ ...base, hasDrift: true }).eligible, false);
  assert.equal(approveEligibility({ ...base, hasAmbiguity: true }).eligible, false);
  assert.equal(approveEligibility({ ...base, artifactHash: null }).eligible, false);
});

test("overrideEligibility: nonblank comment + bound hash + no drift required (REQ-DLV-013)", () => {
  const reasons = [{ code: "GATE_FAILED" }, { code: "EVAL_BORDERLINE" }];
  assert.equal(
    overrideEligibility({ artifactHash: "b".repeat(64), hasDrift: false, comment: "accepted risk", reasons }).eligible,
    true,
  );
  assert.equal(
    overrideEligibility({ artifactHash: "b".repeat(64), hasDrift: false, comment: "   ", reasons }).eligible,
    false,
  );
  assert.equal(
    overrideEligibility({ artifactHash: null, hasDrift: false, comment: "accepted risk", reasons }).eligible,
    false,
  );
  assert.equal(
    overrideEligibility({ artifactHash: "b".repeat(64), hasDrift: true, comment: "accepted risk", reasons }).eligible,
    false,
  );
});

test("repinSelectionValid: replacement ac_keys must be nonempty (REQ-DLV-006)", () => {
  assert.equal(repinSelectionValid([]), false);
  assert.equal(repinSelectionValid(["AC-001"]), true);
});

test("retainedBlockedSelection: dispatched leave, blocked stay selected (REQ-DLV-023)", () => {
  assert.deepEqual(
    retainedBlockedSelection(["TASK-201", "TASK-202", "TASK-203"], ["TASK-201", "TASK-203"]),
    ["TASK-202"],
  );
  assert.deepEqual(retainedBlockedSelection(["TASK-202"], []), ["TASK-202"]);
});

test("fetchAllPages: later cursor pages are collected for local filtering (REQ-DLV-023)", async () => {
  const pages: Record<string, { items: string[]; nextCursor: string | null }> = {
    start: { items: ["one", "two"], nextCursor: "c2" },
    c2: { items: ["three-zebra"], nextCursor: "c3" },
    c3: { items: ["four"], nextCursor: null },
  };
  const seenCursors: (string | null)[] = [];
  const all = await fetchAllPages(async (cursor) => {
    seenCursors.push(cursor);
    return pages[cursor ?? "start"]!;
  });
  assert.deepEqual(all, ["one", "two", "three-zebra", "four"]);
  assert.deepEqual(seenCursors, [null, "c2", "c3"]);
});

test("isRelevantToDialog: same-entity events stale a dialog, unrelated do not (REQ-DLV-024)", () => {
  assert.equal(isRelevantToDialog("TASK-101", "TASK-101"), true);
  assert.equal(isRelevantToDialog("TASK-101", "TASK-999"), false);
  assert.equal(isRelevantToDialog(null, "TASK-999"), true);
});

test("isRelevantToDialog: related keys stale a dialog, unrelated keys do not (REQ-DLV-006)", () => {
  // Repin dialog: keyed by task, related to its pinned spec.
  assert.equal(isRelevantToDialog("TASK-103", "SPEC-001", ["SPEC-001"]), true);
  assert.equal(isRelevantToDialog("TASK-103", "SPEC-999", ["SPEC-001"]), false);
  assert.equal(isRelevantToDialog("TASK-103", "TASK-999", ["SPEC-001"]), false);
  // Two-argument behaviour is unchanged: no related keys, no match.
  assert.equal(isRelevantToDialog("TASK-103", "SPEC-001"), false);
  assert.equal(isRelevantToDialog("TASK-103", "SPEC-001", []), false);
  // Direct entity match and null-dialog behaviour are unchanged.
  assert.equal(isRelevantToDialog("TASK-103", "TASK-103", ["SPEC-001"]), true);
  assert.equal(isRelevantToDialog(null, "SPEC-001", ["SPEC-001"]), true);
});

// TASK-034 rework F1/F3: per-render Live-gate decision and the
// guarded refresh-error decision, as extracted pure functions.
test("gateAllowsNote: only a post-authorization render with no arrivals since its own start may satisfy replay/detail", () => {
  const syncingAuth = { status: "Syncing", authorized: true, generation: 3 };
  const good = { seqStart: 5, afterAuthorization: true, generation: 3 };
  assert.equal(gateAllowsNote(good, syncingAuth, 5), true);
  // Arrival during this render stales it.
  assert.equal(gateAllowsNote(good, syncingAuth, 6), false);
  // Began before authorization.
  assert.equal(gateAllowsNote({ seqStart: 5, afterAuthorization: false, generation: 3 }, syncingAuth, 5), false);
  // Null start never satisfies (render captured no gate).
  assert.equal(gateAllowsNote({ seqStart: null, afterAuthorization: true, generation: 3 }, syncingAuth, 5), false);
  assert.equal(gateAllowsNote({ seqStart: null, afterAuthorization: false, generation: null }, syncingAuth, 5), false);
  // Wrong generation (superseded by reconnect/switch).
  assert.equal(gateAllowsNote({ seqStart: 5, afterAuthorization: true, generation: 2 }, syncingAuth, 5), false);
  // Offline states never note.
  assert.equal(gateAllowsNote(good, { status: "OfflineSnapshot", authorized: false, generation: 3 }, 5), false);
  // Steady-state Live render (began authorized, no buffered arrivals).
  assert.equal(gateAllowsNote(good, { status: "Live", authorized: true, generation: 3 }, 5), true);
});

test("refreshErrorAction: stale or aborted refresh errors are ignored; only a current 401 signs out (F3)", () => {
  assert.equal(refreshErrorAction(true, false, true), "sign-out");
  assert.equal(refreshErrorAction(true, false, false), "report");
  assert.equal(refreshErrorAction(false, false, true), "ignore");
  assert.equal(refreshErrorAction(false, true, true), "ignore");
  assert.equal(refreshErrorAction(true, true, true), "ignore");
});
