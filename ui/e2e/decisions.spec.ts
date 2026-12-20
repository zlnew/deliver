// TASK-029 five decision views (REQ-DLV-006/012/013/023/024).
// Serves the rebuilt ui/dist build via serve-helper.mjs and answers
// /api/v1/* from a stateful fixture backend held only here
// (Playwright page.route) — the same pattern as mobile/offline specs
// (real-server E2E is TASK-032). Expected labels, bodies and counts
// below are hand-written from 04-web-ui-mockups §4 (incl. UI Copy
// Mapping) and 03-rest-sse-contract §3; the fixture state is the
// independent oracle for "did the write happen".
import { expect, test, type Page } from "@playwright/test";
import { startDistServer } from "./serve-helper.mjs";

const TOKEN = "decisions-e2e-token-0000";
const HASH_A = "a".repeat(64);
const HASH_B = "b".repeat(64);
const HASH_C = "c".repeat(64);
const HASH_D = "d".repeat(64);
const HASH_E = "e".repeat(64);
const WH_SECRET_CANARY = "whsec-canary-must-never-render";

type Rec = Record<string, unknown>;

interface WriteRec { method: string; path: string; body: Rec; key: string }

function freshDb() {
  const criteria101 = [
    { ac_key: "AC-001", kind: "SPEC", description: "Intent matches spec", threshold: null, borderline_min: null },
    { ac_key: "AC-002", kind: "DETERMINISTIC", description: "Checkout suite passes", threshold: null, borderline_min: null },
    { ac_key: "AC-003", kind: "HUMAN", description: "Legal sign-off", threshold: null, borderline_min: null },
    { ac_key: "AC-004", kind: "EVAL", description: "Tone score", threshold: 80, borderline_min: 70 },
  ];
  const pass = (ac_key: string, kind: string, extra: Rec = {}): Rec =>
    ({ ac_key, kind, status: "PASS", artifact_hash: HASH_A, voided_at: null, void_reason: null, ...extra });
  const attention: Rec[] = [
    { attention_key: "ATN-001", task_key: "TASK-101", title: "Checkout approval", status: "OPEN",
      reasons: [{ code: "HUMAN_CRITERION", ac_key: "AC-003", detail: "Legal sign-off required" }] },
    { attention_key: "ATN-002", task_key: "TASK-102", title: "Export evidence check", status: "OPEN",
      reasons: [{ code: "GATE_FAILED", ac_key: "AC-002", detail: "AC-002 deterministic check failed" },
                { code: "EVAL_BORDERLINE", ac_key: "AC-004", detail: "Tone score 74 within band" }] },
    { attention_key: "ATN-003", task_key: "TASK-103", title: "Checkout after spec change", status: "OPEN",
      reasons: [{ code: "SPEC_DRIFT", ac_key: "AC-001", detail: "Pinned rev 2 superseded by rev 3" }] },
    { attention_key: "ATN-004", task_key: "TASK-104", title: "Refund wording review", status: "OPEN",
      reasons: [{ code: "AMBIGUITY_FLAGGED", ac_key: "AC-001", detail: "Refund window unclear" }] },
    { attention_key: "ATN-005", task_key: "TASK-105", title: "Duplicate payout review", status: "OPEN",
      reasons: [{ code: "GATE_FAILED", ac_key: "AC-002", detail: "Duplicate payment detected" }] },
    { attention_key: "ATN-006", task_key: "TASK-106", title: "Stale payout import", status: "OPEN",
      reasons: [{ code: "MISSING_EVIDENCE", ac_key: "AC-002", detail: "No deterministic proof" }] },
    { attention_key: "ATN-007", task_key: "TASK-107", title: "Zebra reconciliation review", status: "OPEN",
      reasons: [{ code: "HUMAN_CRITERION", ac_key: "AC-003", detail: "Finance sign-off required" }] },
  ];
  const attestations101: Rec[] = [
    pass("AC-001", "SPEC"), pass("AC-002", "DETERMINISTIC"),
    pass("AC-003", "HUMAN"), pass("AC-004", "EVAL", { score: 91 }),
  ];
  const specRevs: Rec = {
    "2": { rev: 2, state: "APPROVED", reqs: [
      { req_key: "REQ-001", title: "Checkout intent", content_hash: "h-req1-v2", refs: [{ ref_key: "REF-001" }],
        criteria: criteria101.slice(0, 2) },
      { req_key: "REQ-002", title: "Payout report", content_hash: "h-req2-v2", refs: [],
        criteria: [{ ac_key: "AC-004", kind: "EVAL", description: "Tone score", threshold: 80, borderline_min: 70 }] },
      { req_key: "REQ-003", title: "Legacy import", content_hash: "h-req3-v2", refs: [], criteria: [] },
    ] },
    "3": { rev: 3, state: "APPROVED", reqs: [
      { req_key: "REQ-001", title: "Checkout intent", content_hash: "h-req1-v2", refs: [{ ref_key: "REF-001" }],
        criteria: [
          { ac_key: "AC-001", kind: "SPEC", description: "Intent matches spec", threshold: null, borderline_min: null },
          { ac_key: "AC-005", kind: "DETERMINISTIC", description: "Idempotency suite passes", threshold: null, borderline_min: null },
          { ac_key: "AC-006", kind: "EVAL", description: "Latency score", threshold: 90, borderline_min: 85 },
        ] },
      { req_key: "REQ-002", title: "Payout report", content_hash: "h-req2-v3", refs: [],
        criteria: [{ ac_key: "AC-004", kind: "EVAL", description: "Tone score", threshold: 80, borderline_min: 70 }] },
      { req_key: "REQ-003", title: "Legacy import", content_hash: "h-req3-v2", refs: [], criteria: [] },
    ] },
    "4": { rev: 4, state: "DRAFT", reqs: [
      { req_key: "REQ-001", title: "Checkout intent", content_hash: "h-req1-v2", refs: [{ ref_key: "REF-001" }],
        criteria: criteria101.slice(0, 2) },
      { req_key: "REQ-002", title: "Payout report", content_hash: "h-req2-v4", refs: [],
        criteria: [{ ac_key: "AC-004", kind: "EVAL", description: "Tone score", threshold: 85, borderline_min: 75 }] },
      { req_key: "REQ-004", title: "New audit trail", content_hash: "h-req4-v4", refs: [],
        criteria: [{ ac_key: "AC-007", kind: "SPEC", description: "Audit trail present", threshold: null, borderline_min: null }] },
    ] },
  };
  const tasks: Rec[] = [
    { task_key: "TASK-101", title: "Checkout approval", state: "NEEDS_ATTENTION", risk: "LOW", spec_key: "SPEC-001", rev: 2, artifact_uri: "artifact-101.tar", artifact_hash: HASH_A },
    { task_key: "TASK-102", title: "Export evidence check", state: "NEEDS_ATTENTION", risk: "MEDIUM", spec_key: "SPEC-001", rev: 2, artifact_uri: "artifact-102.tar", artifact_hash: HASH_B },
    { task_key: "TASK-103", title: "Checkout after spec change", state: "NEEDS_ATTENTION", risk: "LOW", spec_key: "SPEC-001", rev: 2, artifact_uri: "artifact-103.tar", artifact_hash: HASH_C },
    { task_key: "TASK-104", title: "Refund wording review", state: "NEEDS_ATTENTION", risk: "LOW", spec_key: "SPEC-001", rev: 2, artifact_uri: null, artifact_hash: null },
    { task_key: "TASK-105", title: "Duplicate payout review", state: "NEEDS_ATTENTION", risk: "HIGH", spec_key: "SPEC-001", rev: 2, artifact_uri: "artifact-105.tar", artifact_hash: HASH_D },
    { task_key: "TASK-106", title: "Stale payout import", state: "NEEDS_ATTENTION", risk: "LOW", spec_key: "SPEC-001", rev: 2, artifact_uri: "artifact-106.tar", artifact_hash: HASH_E },
    { task_key: "TASK-107", title: "Zebra reconciliation review", state: "NEEDS_ATTENTION", risk: "LOW", spec_key: "SPEC-001", rev: 2, artifact_uri: "artifact-107.tar", artifact_hash: HASH_A },
    { task_key: "TASK-201", title: "Alpha ready task", state: "READY", risk: "LOW", spec_key: "SPEC-001", rev: 3, artifact_uri: null, artifact_hash: null },
    { task_key: "TASK-202", title: "Beta blocked task", state: "READY", risk: "MEDIUM", spec_key: "SPEC-001", rev: 3, artifact_uri: null, artifact_hash: null },
    { task_key: "TASK-203", title: "Gamma ready task", state: "READY", risk: "LOW", spec_key: "SPEC-001", rev: 3, artifact_uri: null, artifact_hash: null },
    { task_key: "TASK-204", title: "Delta active task", state: "IN_PROGRESS", risk: "LOW", spec_key: "SPEC-001", rev: 2, artifact_uri: "artifact-204.tar", artifact_hash: HASH_B },
    { task_key: "TASK-205", title: "Epsilon delivered task", state: "DELIVERED", risk: "LOW", spec_key: "SPEC-001", rev: 2, artifact_uri: "artifact-205.tar", artifact_hash: HASH_C },
    { task_key: "TASK-206", title: "Zeta dispatched task", state: "DISPATCHED", risk: "LOW", spec_key: "SPEC-001", rev: 2, artifact_uri: null, artifact_hash: null },
    { task_key: "TASK-207", title: "Eta submitted task", state: "SUBMITTED", risk: "LOW", spec_key: "SPEC-001", rev: 2, artifact_uri: "artifact-207.tar", artifact_hash: HASH_D },
    { task_key: "TASK-208", title: "Theta delivered task", state: "DELIVERED", risk: "LOW", spec_key: "SPEC-001", rev: 2, artifact_uri: "artifact-208.tar", artifact_hash: HASH_E },
  ];
  return {
    attention, tasks, specRevs,
    attestationsByTask: {
      "TASK-101": attestations101,
      "TASK-102": [pass("AC-001", "SPEC", { artifact_hash: HASH_B }),
        { ac_key: "AC-002", kind: "DETERMINISTIC", status: "FAIL", artifact_hash: HASH_B, voided_at: null, void_reason: null },
        { ac_key: "AC-004", kind: "EVAL", status: "BORDERLINE", score: 74, artifact_hash: HASH_B, voided_at: null, void_reason: null }],
      "TASK-103": [pass("AC-001", "SPEC", { artifact_hash: HASH_C })],
      "TASK-104": [pass("AC-001", "SPEC", { artifact_hash: HASH_A, voided_at: "2026-12-19T09:00:00.000Z", void_reason: "ARTIFACT_HASH_CHANGED" })],
      "TASK-204": [
        pass("AC-001", "SPEC", { artifact_hash: HASH_B }),
        { ac_key: "AC-001", kind: "SPEC", status: "PASS", artifact_hash: HASH_A, voided_at: "2026-12-19T08:00:00.000Z", void_reason: "SUPERSEDED" },
        { ac_key: "AC-002", kind: "DETERMINISTIC", status: "PASS", artifact_hash: HASH_A, voided_at: "2026-12-19T08:30:00.000Z", void_reason: "ARTIFACT_HASH_CHANGED" },
      ],
    } as Record<string, Rec[]>,
    criteriaByTask: {
      "TASK-101": criteria101, "TASK-102": criteria101, "TASK-103": criteria101.slice(0, 2),
      "TASK-104": criteria101.slice(0, 2), "TASK-204": criteria101.slice(0, 2),
    } as Record<string, Rec[]>,
    refs: [
      { ref_key: "REF-001", title: "PCI DSS v4 notes", version: "4.0", uri: "refs/pci.md", sha256: "f".repeat(64), text_excerpt: "Cardholder data must be encrypted in transit and at rest." },
      { ref_key: "REF-002", title: "Style guide", version: "2.1", uri: "refs/style.md", sha256: "9".repeat(64), text_excerpt: "House tone is plain and specific." },
    ],
    grants: [
      { grant_key: "GRT-001", task_key: "TASK-205", spec_key: "SPEC-001", rev: 2, mode: "AUTO", title: "Epsilon delivered task",
        artifact_uri: "artifact-205.tar", artifact_hash: HASH_C, prev_hash: "GENESIS", grant_hash: "1".repeat(64),
        attestation_ids: ["att-205-1"], checks: ["AC-001"], override_reasons_json: null },
      { grant_key: "GRT-002", task_key: "TASK-101", spec_key: "SPEC-001", rev: 2, mode: "HUMAN_OVERRIDE", title: "Checkout approval",
        artifact_uri: "artifact-101.tar", artifact_hash: HASH_A, prev_hash: "1".repeat(64), grant_hash: "2".repeat(64),
        attestation_ids: ["att-101-1"], checks: ["AC-001", "AC-002"],
        override_reasons_json: [{ code: "GATE_FAILED", ac_key: "AC-002", detail: "AC-002 deterministic check failed" }] },
    ],
    events: [
      { event_id: "evt-0001", type: "attention.opened", entity_key: "TASK-101", actor: "system", source: "system", payload: { task_key: "TASK-101" }, created_at: "2026-12-19T09:00:00.000Z" },
      { event_id: "evt-0002", type: "task.delivered", entity_key: "TASK-205", actor: "system", source: "system", payload: { grant_key: "GRT-001", task_key: "TASK-205" }, created_at: "2026-12-19T09:05:00.000Z" },
      { event_id: "evt-0003", type: "spec.approved", entity_key: "SPEC-001", actor: "owner", source: "web", payload: { rev: 3 }, created_at: "2026-12-19T09:10:00.000Z" },
      { event_id: "evt-0004", type: "webhook.flushed", entity_key: "billing", actor: "owner", source: "web", payload: { queued: 1 }, created_at: "2026-12-19T09:15:00.000Z" },
    ],
    webhooks: [
      { wh_key: "WHK-001", url: "https://hooks.example.test/deliver", events: ["task.delivered"], secret_ref: "env:DELIVER_WEBHOOK_SECRET", secret: WH_SECRET_CANARY, resolved_secret: WH_SECRET_CANARY, enabled: true, state: "ON" },
    ],
    webhookSecret: WH_SECRET_CANARY,
    outbox: [
      { outbox_id: "ob-1", wh_key: "WHK-001", event_type: "task.delivered", status: "PENDING" },
      { outbox_id: "ob-2", wh_key: "WHK-001", event_type: "task.delivered", status: "PENDING" },
      { outbox_id: "ob-3", wh_key: "WHK-001", event_type: "grant.issued", status: "SENT" },
      { outbox_id: "ob-4", wh_key: "WHK-001", event_type: "task.delivered", status: "DEAD" },
    ],
    writes: [] as WriteRec[],
    requests: [] as { method: string; path: string; query: string }[],
    abortNextResolve: false,
    conflictNextResolve: false,
    chainBroken: false,
    cursors: [] as string[],
    hashChanged101: false,
    delayProject: false,
  };
}
let db = freshDb();
let projectGatePromise: Promise<void> | null = null;
let projectGateResolve: (() => void) | null = null;
function holdProjectGet(): void {
  projectGatePromise = new Promise<void>((resolve) => { projectGateResolve = resolve; });
}
function releaseProjectGet(): void {
  projectGateResolve?.();
  projectGatePromise = null;
  projectGateResolve = null;
}

let server: Awaited<ReturnType<typeof startDistServer>>;
test.beforeAll(async () => { server = await startDistServer(); });
test.afterAll(async () => { await server.close(); });
test.beforeEach(() => {
  db = freshDb();
  projectGatePromise = null;
  projectGateResolve = null;
  server.sse.setMode("ok");
  server.sse.drop();
});

function envelope(data: unknown, project: string | null = "billing", nextCursor: string | null = null): string {
  return JSON.stringify({ ok: true, data, meta: { project, next_cursor: nextCursor } });
}
function errBody(code: string, message: string, details: Rec = {}): string {
  return JSON.stringify({ ok: false, error: { code, message, details } });
}
function paginate(items: Rec[], url: URL, size: number): { slice: Rec[]; next: string | null } {
  const cursor = url.searchParams.get("cursor");
  const offset = cursor ? Number(cursor.replace("pg", "")) || 0 : 0;
  const slice = items.slice(offset, offset + size);
  const next = offset + size < items.length ? `pg${offset + size}` : null;
  return { slice, next };
}
function taskOf(key: string): Rec | undefined { return db.tasks.find((t) => t["task_key"] === key); }
function activeAttestations(key: string): Rec[] {
  return (db.attestationsByTask[key] ?? []).filter((a) => a["voided_at"] === null);
}

async function installFixtures(page: Page): Promise<void> {
  await page.route(/\/api\/v1\/(?!events(?:\?|$))/, async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname;
    const method = request.method();
    db.requests.push({ method, path, query: url.search });
    if (cursorParam(url) !== null) db.cursors.push(cursorParam(url) as string);
    const json = (body: string, status = 200, ct = "application/json") =>
      route.fulfill({ status, contentType: ct, body });
    if (request.headers()["authorization"] !== `Bearer ${TOKEN}` && !(method === "GET" && path === "/api/v1/health")) {
      return json(errBody("UNAUTHORIZED", "unauthorized"), 401);
    }
    if (method !== "GET") {
      let body: Rec = {};
      try { body = JSON.parse(request.postData() ?? "{}") as Rec; } catch { body = {}; }
      db.writes.push({ method, path, body, key: request.headers()["idempotency-key"] ?? "" });
    }
    // System
    if (path === "/api/v1/health") return json(JSON.stringify({ ok: true, data: { ok: true }, meta: { project: null, next_cursor: null } }));
    if (path === "/api/v1/doctor") return json(envelope({ schema_version: 1, quick_check: "ok", grant_chain_ok: true, wal: { mode: "wal" }, outbox: { pending: 2, dead: 1 } }, null));
    if (path === "/api/v1/projects") {
      return json(envelope({ projects: [
        { id: "01J00000000000000000000001", slug: "billing", name: "Payments", stats: { open_attention: 7, by_state: { READY: 3, DELIVERED: 2, IN_PROGRESS: 1, DISPATCHED: 1, SUBMITTED: 1, NEEDS_ATTENTION: 7 } } },
        { id: "01J00000000000000000000002", slug: "editorial", name: "Publishing", stats: { open_attention: 1, by_state: { READY: 1 } } },
      ] }, null));
    }
    const proj = path.match(/^\/api\/v1\/projects\/([^/]+)$/);
    if (proj && db.delayProject && projectGatePromise !== null) {
      await projectGatePromise;
    }
    if (proj) {
      const slug = decodeURIComponent(proj[1] ?? "");
      if (slug === "editorial") return json(envelope({ slug, name: "Publishing", stats: { open_attention: 1, by_state: { READY: 1 } } }, slug));
      const open = db.attention.filter((a) => a["status"] === "OPEN").length;
      const byState: Rec = {};
      for (const t of db.tasks) byState[String(t["state"])] = (byState[String(t["state"])] as number ?? 0) + 1;
      return json(envelope({ slug, name: "Payments", stats: { open_attention: open, by_state: byState } }, slug));
    }
    const base = path.match(/^\/api\/v1\/projects\/([^/]+)\/(.+)$/);
    if (!base) return json(errBody("NOT_FOUND", "not found"), 404);
    const slug = decodeURIComponent(base[1] ?? "");
    const rest = base[2] ?? "";
    const isBill = slug === "billing";

    // Attention
    if (rest === "attention" && method === "GET") {
      const status = url.searchParams.get("status") ?? "OPEN";
      const all = (isBill ? db.attention : [{ attention_key: "ATN-E01", task_key: "TASK-E01", title: "Editorial legal review", status: "OPEN", reasons: [{ code: "HUMAN_CRITERION", ac_key: "AC-001" }] }])
        .filter((a) => a["status"] === status);
      const { slice, next } = paginate(all, url, 3);
      return json(envelope({ items: slice }, slug, next));
    }
    const attnDetail = rest.match(/^attention\/([^/]+)$/);
    if (attnDetail && method === "GET") {
      const key = decodeURIComponent(attnDetail[1] ?? "");
      const item = db.attention.find((a) => a["attention_key"] === key);
      if (!item) return json(errBody("NOT_FOUND", "no attention"), 404);
      const tk = String(item["task_key"]);
      const task = { ...(taskOf(tk) ?? {}), depends_on: [], criteria: db.criteriaByTask[tk] ?? [],
        missing_gates: [], grant: tk === "TASK-101" && item["status"] !== "OPEN" ? { grant_key: "GRT-002" } : null };
      if (tk === "TASK-101" && db.hashChanged101) { task["artifact_hash"] = HASH_E; }
      const atts = (db.attestationsByTask[tk] ?? []).map((a) => tk === "TASK-101" && db.hashChanged101 && a["voided_at"] === null ? { ...a, artifact_hash: HASH_E } : a);
      return json(envelope({ ...item, task, attestations: atts }, slug));
    }
    const attnResolve = rest.match(/^attention\/([^/]+)\/resolve$/);
    if (attnResolve && method === "POST") {
      if (db.abortNextResolve) { db.abortNextResolve = false; await route.abort(); return; }
      const key = decodeURIComponent(attnResolve[1] ?? "");
      const item = db.attention.find((a) => a["attention_key"] === key);
      if (db.conflictNextResolve) { db.conflictNextResolve = false; return json(errBody("CONFLICT", "hash changed"), 409); }
      if (!item) return json(errBody("NOT_FOUND", "no attention"), 404);
      let body: Rec = {}; try { body = JSON.parse(request.postData() ?? "{}") as Rec; } catch { /* recorded above */ }
      const decision = String(body["decision"] ?? "");
      item["status"] = "RESOLVED"; item["decision"] = decision;
      const task = taskOf(String(item["task_key"]));
      if (task) {
        if (decision === "REQUEST_REVISION") task["state"] = "IN_PROGRESS";
        else if (decision === "REJECT") task["state"] = "REJECTED";
        else if (decision === "CANCEL") task["state"] = "CANCELED";
        else if (decision === "APPROVE") task["state"] = "DELIVERED";
        else if (decision === "REPIN_SPEC") { task["state"] = "DRAFT"; task["rev"] = body["to_rev"]; task["repinned_ac_keys"] = body["ac_keys"]; }
      }
      return json(envelope({ attention_key: key, task_key: item["task_key"], status: "RESOLVED", decision }, slug));
    }
    // Specs
    if (rest === "specs" && method === "GET") {
      const status = url.searchParams.get("status");
      const specs: Rec[] = [
        { spec_key: "SPEC-001", title: "Payments intent", rev: 2, state: "APPROVED", status: "APPROVED" },
        { spec_key: "SPEC-002", title: "Publishing intent", rev: 1, state: "APPROVED", status: "APPROVED" },
      ];
      return json(envelope({ specs: status ? specs.filter((s) => s["state"] === status) : specs }, slug));
    }
    const specDetail = rest.match(/^specs\/([^/]+)$/);
    if (specDetail && method === "GET") {
      const key = decodeURIComponent(specDetail[1] ?? "");
      const revParam = url.searchParams.get("rev");
      const revs = Object.values(db.specRevs);
      const chosen = revParam ? db.specRevs[revParam] : revs[revs.length - 1];
      if (!chosen) return json(errBody("NOT_FOUND", "no rev"), 404);
      return json(envelope({ spec_key: key, title: "Payments intent", rev: chosen["rev"], state: chosen["state"], status: chosen["state"],
        revisions: Object.values(db.specRevs).map((r) => ({ rev: r["rev"], state: r["state"] })), reqs: chosen["reqs"] }, slug));
    }
    const specApprove = rest.match(/^specs\/([^/]+)\/revisions\/(\d+)\/approve$/);
    if (specApprove && method === "POST") {
      const rev = specApprove[2];
      const r = db.specRevs[String(rev)]; if (r) r["state"] = "APPROVED";
      return json(envelope({ spec_key: specApprove[1], rev: Number(rev), state: "APPROVED", drifted_tasks: ["TASK-103"] }, slug));
    }
    // Refs
    if (rest === "refs" && method === "GET") {
      const q = (url.searchParams.get("q") ?? "").toLowerCase();
      const refs = db.refs.filter((r) => !q || String(r["title"]).toLowerCase().includes(q) || String(r["ref_key"]).toLowerCase().includes(q));
      return json(envelope({ refs }, slug));
    }
    const refDetail = rest.match(/^refs\/([^/]+)$/);
    if (refDetail && method === "GET") {
      const ref = db.refs.find((r) => r["ref_key"] === decodeURIComponent(refDetail[1] ?? ""));
      return ref ? json(envelope(ref, slug)) : json(errBody("NOT_FOUND", "no ref"), 404);
    }
    // Tasks
    if (rest === "tasks" && method === "GET") {
      let all = isBill ? db.tasks : [{ task_key: "TASK-E01", title: "Editorial ready task", state: "READY", risk: "LOW", spec_key: "SPEC-002", rev: 1 }];
      const stateP = url.searchParams.get("state");
      if (stateP) { const set = stateP.split(","); all = all.filter((t) => set.includes(String(t["state"]))); }
      const risk = url.searchParams.get("risk"); if (risk) all = all.filter((t) => t["risk"] === risk);
      const sk = url.searchParams.get("spec_key"); if (sk) all = all.filter((t) => t["spec_key"] === sk);
      const { slice, next } = paginate(all, url, 2);
      return json(envelope({ tasks: slice }, slug, next));
    }
    if (rest === "tasks/dispatch" && method === "POST") {
      let body: Rec = {}; try { body = JSON.parse(request.postData() ?? "{}") as Rec; } catch { /* empty */ }
      const dispatched: string[] = []; const blocked: Rec[] = [];
      for (const raw of (body["task_keys"] as string[] | undefined) ?? []) {
        const t = taskOf(raw);
        if (!t) { blocked.push({ task_key: raw, reason: "NOT_FOUND" }); continue; }
        if (raw === "TASK-202") { blocked.push({ task_key: raw, reason: "DEPENDENCY_UNMET" }); continue; }
        if (t["state"] !== "READY") { blocked.push({ task_key: raw, reason: "INVALID_TRANSITION" }); continue; }
        t["state"] = "DISPATCHED"; dispatched.push(raw);
      }
      return json(envelope({ dispatched, blocked }, slug));
    }
    const taskAtts = rest.match(/^tasks\/([^/]+)\/attestations$/);
    if (taskAtts && method === "GET") {
      const tk = decodeURIComponent(taskAtts[1] ?? "");
      const all = db.attestationsByTask[tk] ?? [];
      const list = url.searchParams.get("include_voided") === "true" ? all : all.filter((a) => a["voided_at"] === null);
      return json(envelope({ attestations: list }, slug));
    }
    const taskDetail = rest.match(/^tasks\/([^/]+)$/);
    if (taskDetail && method === "GET") {
      const tk = decodeURIComponent(taskDetail[1] ?? "");
      const t = taskOf(tk);
      if (!t) return json(errBody("NOT_FOUND", "no task"), 404);
      const attn = db.attention.find((a) => a["task_key"] === tk && a["status"] === "OPEN");
      return json(envelope({ ...t, depends_on: tk === "TASK-204" ? ["TASK-201"] : [], criteria: db.criteriaByTask[tk] ?? [],
        attestations: activeAttestations(tk), missing_gates: [],
        attention: attn ? { attention_key: attn["attention_key"] } : null,
        grant: tk === "TASK-205" ? { grant_key: "GRT-001" } : null }, slug));
    }
    const taskCancel = rest.match(/^tasks\/([^/]+)\/cancel$/);
    if (taskCancel && method === "POST") {
      const t = taskOf(decodeURIComponent(taskCancel[1] ?? ""));
      if (!t) return json(errBody("NOT_FOUND", "no task"), 404);
      t["state"] = "CANCELED";
      return json(envelope({ task_key: t["task_key"], state: "CANCELED" }, slug));
    }
    // Grants
    if (rest === "grants/verify" && method === "POST") {
      if (db.chainBroken) return json(errBody("CONFLICT", "chain broken", { grant_key: "GRT-002" }), 409);
      return json(envelope({ verified: 2 }, slug));
    }
    if (rest === "grants" && method === "GET") {
      const tk = url.searchParams.get("task_key");
      const grants = tk ? db.grants.filter((g) => g["task_key"] === tk) : db.grants;
      const { slice, next } = paginate(grants, url, 2);
      return json(envelope({ grants: slice }, slug, next));
    }
    const grantDetail = rest.match(/^grants\/([^/]+)$/);
    if (grantDetail && method === "GET") {
      const g = db.grants.find((x) => x["grant_key"] === decodeURIComponent(grantDetail[1] ?? ""));
      return g ? json(envelope(g, slug)) : json(errBody("NOT_FOUND", "no grant"), 404);
    }
    // Events (history)
    if (rest === "events" && method === "GET") {
      const { slice, next } = paginate(db.events, url, 2);
      return json(envelope({ events: slice }, slug, next));
    }
    // Webhooks
    if (rest === "webhooks" && method === "GET") return json(envelope({ webhooks: db.webhooks }, slug));
    if (rest === "webhooks/outbox" && method === "GET") {
      const st = url.searchParams.get("status");
      const rows = st ? db.outbox.filter((o) => o["status"] === st) : db.outbox;
      return json(envelope({ outbox: rows }, slug));
    }
    if (rest === "webhooks/flush" && method === "POST") {
      let body: Rec = {}; try { body = JSON.parse(request.postData() ?? "{}") as Rec; } catch { /* empty */ }
      return json(envelope({ queued: body["retry_dead"] === true ? 3 : 2 }, slug));
    }
    const whDelete = rest.match(/^webhooks\/([^/]+)$/);
    if (whDelete && method === "DELETE") {
      const wh = db.webhooks.find((w) => w["wh_key"] === decodeURIComponent(whDelete[1] ?? ""));
      if (wh) { wh["enabled"] = false; wh["state"] = "OFF"; }
      return json(envelope({ wh_key: whDelete[1], enabled: false }, slug));
    }
    // Export
    if (rest === "export/markdown" && method === "GET") {
      return json("# Deliver export\n\nProject: billing\n\n## Tasks\n\n- TASK-205 Epsilon delivered task DELIVERED\n", 200, "text/markdown");
    }
    return json(errBody("NOT_FOUND", "not found"), 404);
  });
}
function cursorParam(url: URL): string | null { return url.searchParams.get("cursor"); }

async function signIn(page: Page): Promise<void> {
  await page.getByRole("textbox", { name: /access token/i }).fill(TOKEN);
  await page.getByRole("button", { name: /sign in/i }).click();
}
async function openApp(page: Page): Promise<void> {
  await installFixtures(page);
  await page.goto(`${server.base}/#/attention`);
  await expect(page.getByText(/signed out/i).first()).toBeVisible();
  await signIn(page);
  await expect(page.locator("#verify-chain-button")).toBeEnabled({ timeout: 15_000 });
}
async function openSlip(page: Page, attentionKey: string): Promise<void> {
  await page.goto(`${server.base}/#/attention/${attentionKey}`);
  await expect(page.getByTestId("decision-slip")).toBeVisible({ timeout: 10_000 });
}
function dialog(page: Page) { return page.getByRole("dialog").last(); }
async function confirmDialog(page: Page): Promise<void> {
  await dialog(page).getByRole("button", { name: "Confirm", exact: true }).click();
}

test("AC-DLV-012 approve finishes complete evidence with confirm and review of pin/hash (REQ-DLV-012)", async ({ page }) => {
  await openApp(page);
  await openSlip(page, "ATN-001");
  await expect(page.getByTestId("decision-slip")).toContainText(HASH_A);
  await page.getByRole("button", { name: "Approve and finish" }).click();
  const d = dialog(page);
  await expect(d).toBeVisible();
  await expect(d).toContainText("ATN-001");
  await expect(d).toContainText("TASK-101");
  await expect(d).toContainText("SPEC-001");
  await expect(d).toContainText(HASH_A);
  await confirmDialog(page);
  await expect(page.getByTestId("decision-slip")).toBeHidden({ timeout: 10_000 });
  const write = db.writes.find((w) => w.path.endsWith("/attention/ATN-001/resolve"));
  expect(write).toBeTruthy();
  expect(write?.body).toEqual({ decision: "APPROVE", confirm: true });
  expect(write?.key.length).toBeGreaterThanOrEqual(8);
  expect(db.attention.find((a) => a["attention_key"] === "ATN-001")?.["status"]).toBe("RESOLVED");
  expect(taskOf("TASK-101")?.["state"]).toBe("DELIVERED");
});

test("AC-DLV-012 invalid APPROVE is disabled when a check failed (REQ-DLV-012)", async ({ page }) => {
  await openApp(page);
  await openSlip(page, "ATN-002");
  await expect(page.getByRole("button", { name: "Approve and finish" })).toBeDisabled();
  await expect(page.getByTestId("decision-slip")).toContainText(/failed|AC-002/i);
});

test("AC-DLV-013 explicit override needs a comment, shows sealed reasons, never waives hash or drift (REQ-DLV-013)", async ({ page }) => {
  await openApp(page);
  await openSlip(page, "ATN-002");
  await page.getByRole("button", { name: "Approve with override" }).click();
  const d = dialog(page);
  await expect(d).toBeVisible();
  await expect(d).toContainText("GATE_FAILED");
  await expect(d).toContainText("AC-002 deterministic check failed");
  await expect(d).toContainText("EVAL_BORDERLINE");
  await expect(d.getByRole("button", { name: "Confirm", exact: true })).toBeDisabled();
  await d.getByLabel(/comment/i).fill("   ");
  await expect(d.getByRole("button", { name: "Confirm", exact: true })).toBeDisabled();
  await d.getByLabel(/comment/i).fill("Accepted after payout review");
  await expect(d.getByRole("button", { name: "Confirm", exact: true })).toBeEnabled();
  // Unbound artifact: override is not offered as an available action.
  await confirmDialog(page);
  await expect(page.getByTestId("decision-slip")).toBeHidden({ timeout: 10_000 });
  const write = db.writes.find((w) => w.path.endsWith("/attention/ATN-002/resolve"));
  expect(write?.body).toEqual({
    decision: "APPROVE", override: true,
    comment: "Accepted after payout review", confirm: true,
  });

  await openSlip(page, "ATN-004");
  await expect(page.getByRole("button", { name: "Approve with override" })).toBeDisabled();
  await expect(page.getByTestId("decision-slip")).toContainText(/bound artifact/i);
  await openSlip(page, "ATN-003");
  await expect(page.getByRole("button", { name: "Approve with override" })).toHaveCount(0);
});

test("AC-DLV-012 request revision returns claimed work to IN_PROGRESS (REQ-DLV-012)", async ({ page }) => {
  await openApp(page);
  await openSlip(page, "ATN-004");
  await page.getByRole("button", { name: "Ask for changes" }).click();
  await expect(dialog(page)).toBeVisible();
  await confirmDialog(page);
  await expect(page.getByTestId("decision-slip")).toBeHidden({ timeout: 10_000 });
  const write = db.writes.find((w) => w.path.endsWith("/attention/ATN-004/resolve"));
  expect(write?.body).toEqual({ decision: "REQUEST_REVISION", confirm: true });
  expect(taskOf("TASK-104")?.["state"]).toBe("IN_PROGRESS");
});

test("AC-DLV-012 reject resolves as REJECTED (REQ-DLV-012)", async ({ page }) => {
  await openApp(page);
  await openSlip(page, "ATN-005");
  await page.getByRole("button", { name: "Reject" }).click();
  await confirmDialog(page);
  await expect(page.getByTestId("decision-slip")).toBeHidden({ timeout: 10_000 });
  expect(db.writes.find((w) => w.path.endsWith("/attention/ATN-005/resolve"))?.body).toEqual({ decision: "REJECT", confirm: true });
  expect(taskOf("TASK-105")?.["state"]).toBe("REJECTED");
});

test("AC-DLV-012 attention cancel resolves as CANCELED (REQ-DLV-012)", async ({ page }) => {
  await openApp(page);
  await openSlip(page, "ATN-006");
  await page.getByRole("button", { name: "Cancel task" }).click();
  await confirmDialog(page);
  await expect(page.getByTestId("decision-slip")).toBeHidden({ timeout: 10_000 });
  expect(db.writes.find((w) => w.path.endsWith("/attention/ATN-006/resolve"))?.body).toEqual({ decision: "CANCEL", confirm: true });
  expect(taskOf("TASK-106")?.["state"]).toBe("CANCELED");
});

test("AC-DLV-006 drift allows only cancel or repin to latest approved rev with nonempty ac_keys (REQ-DLV-006)", async ({ page }) => {
  await openApp(page);
  await openSlip(page, "ATN-003");
  await expect(page.getByRole("button", { name: "Approve and finish" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Reject" })).toHaveCount(0);
  await page.getByRole("button", { name: "Update to latest spec" }).click();
  const d = dialog(page);
  await expect(d).toBeVisible();
  await expect(d).toContainText(/DRAFT/);
  await expect(d).toContainText(/claim/i);
  await expect(d).toContainText(/voided/i);
  await expect(d).toContainText("rev 3");
  await expect(d.getByRole("button", { name: "Confirm", exact: true })).toBeDisabled();
  await d.getByRole("checkbox", { name: /AC-005/ }).check();
  await expect(d.getByRole("button", { name: "Confirm", exact: true })).toBeEnabled();
  await d.getByRole("checkbox", { name: /AC-001/ }).check();
  await confirmDialog(page);
  await expect(page.getByTestId("decision-slip")).toBeHidden({ timeout: 10_000 });
  const write = db.writes.find((w) => w.path.endsWith("/attention/ATN-003/resolve"));
  expect(write?.body).toEqual({
    decision: "REPIN_SPEC", to_rev: 3, ac_keys: ["AC-001", "AC-005"], confirm: true,
  });
  expect(taskOf("TASK-103")?.["state"]).toBe("DRAFT");
  expect(taskOf("TASK-103")?.["repinned_ac_keys"]).toEqual(["AC-001", "AC-005"]);
});

test("AC-DLV-023 spec lineage diff and draft approve with impacted pins (REQ-DLV-023)", async ({ page }) => {
  await openApp(page);
  await page.goto(`${server.base}/#/specs/SPEC-001`);
  await expect(page.getByRole("heading", { name: /SPEC-001/ }).first()).toBeVisible({ timeout: 10_000 });
  await page.getByLabel("Revision").selectOption("4");
  await expect(page.locator("#specs-view")).toContainText("REQ-001");
  await expect(page.locator("#specs-view")).toContainText(/Unchanged/);
  await expect(page.locator("#specs-view")).toContainText(/Changed in draft/);
  await expect(page.locator("#specs-view")).toContainText(/Removed in draft/);
  await expect(page.locator("#specs-view")).toContainText(/Original/);
  await expect(page.locator("#specs-view")).toContainText(/Threshold 85/);
  await page.getByRole("button", { name: "Approve draft" }).click();
  const d = dialog(page);
  await expect(d).toBeVisible();
  await expect(d).toContainText("TASK-103");
  await confirmDialog(page);
  await expect(page.locator("#specs-view")).toContainText(/TASK-103/);
  const write = db.writes.find((w) => w.path.endsWith("/specs/SPEC-001/revisions/4/approve"));
  expect(write?.body).toEqual({ confirm: true });
  expect(write?.key.length).toBeGreaterThanOrEqual(8);
});

test("AC-DLV-023 reference search and read-only excerpt dialog (REQ-DLV-023)", async ({ page }) => {
  await openApp(page);
  await page.goto(`${server.base}/#/specs`);
  await page.getByRole("button", { name: "References" }).click();
  await page.getByLabel(/search references/i).fill("PCI");
  await expect(page.locator("#specs-view")).toContainText("REF-001");
  await expect(page.locator("#specs-view")).not.toContainText("REF-002");
  await page.getByRole("button", { name: /REF-001/ }).click();
  const d = dialog(page);
  await expect(d).toBeVisible();
  await expect(d).toContainText("Cardholder data must be encrypted");
  await expect(d).toContainText("f".repeat(64));
});

test("AC-DLV-023 partial dispatch reports blocked separately and retains blocked selection (REQ-DLV-023)", async ({ page }) => {
  await openApp(page);
  await page.goto(`${server.base}/#/tasks`);
  await expect(page.locator("#tasks-view")).toContainText("TASK-201");
  await page.getByLabel(/Select TASK-201/).check();
  await page.getByLabel(/Select TASK-202/).check();
  // Selection survives a filter change cycle.
  await page.getByLabel(/search tasks/i).fill("Alpha");
  await expect(page.getByLabel(/Select TASK-201/)).toBeChecked();
  await page.getByLabel(/search tasks/i).fill("");
  await page.getByRole("button", { name: /Start selected \(2\)/ }).click();
  const d = dialog(page);
  await expect(d).toBeVisible();
  await expect(d).toContainText("TASK-202");
  await confirmDialog(page);
  await expect(page.locator("#tasks-view")).toContainText(/dispatched/i);
  await expect(page.locator("#tasks-view")).toContainText("TASK-201");
  await expect(page.locator("#tasks-view")).toContainText(/blocked/i);
  await expect(page.locator("#tasks-view")).toContainText("TASK-202");
  await expect(page.locator("#tasks-view")).toContainText(/DEPENDENCY_UNMET/);
  await expect(page.getByLabel(/Select TASK-202/)).toBeChecked();
  const write = db.writes.find((w) => w.path.endsWith("/tasks/dispatch"));
  expect(write?.body).toEqual({ task_keys: ["TASK-201", "TASK-202"] });
  expect(taskOf("TASK-201")?.["state"]).toBe("DISPATCHED");
  expect(taskOf("TASK-202")?.["state"]).toBe("READY");
});

test("AC-DLV-023 task detail shows voided history and nonterminal cancel with reason (REQ-DLV-023)", async ({ page }) => {
  await openApp(page);
  await page.goto(`${server.base}/#/tasks/TASK-204`);
  await expect(page.locator("#tasks-view")).toContainText("Delta active task");
  await page.getByRole("button", { name: /including voided/i }).click();
  await expect(page.locator("#tasks-view")).toContainText("SUPERSEDED");
  await expect(page.locator("#tasks-view")).toContainText(/file changed|ARTIFACT_HASH_CHANGED/);
  await page.getByRole("button", { name: "Cancel task" }).click();
  const d = dialog(page);
  await expect(d.getByRole("button", { name: "Confirm", exact: true })).toBeDisabled();
  await d.getByLabel(/reason/i).fill("Superseded by TASK-205");
  await confirmDialog(page);
  await expect.poll(() => taskOf("TASK-204")?.["state"]).toBe("CANCELED");
  const write = db.writes.find((w) => w.path.endsWith("/tasks/TASK-204/cancel"));
  expect(write?.body).toEqual({ reason: "Superseded by TASK-205", confirm: true });
});

test("AC-DLV-023 ledger chain verify ok and broken-key reporting (REQ-DLV-023)", async ({ page }) => {
  await openApp(page);
  await page.goto(`${server.base}/#/ledger`);
  await page.locator("#ledger-view").getByLabel(/filter by task/i).fill("TASK-205");
  await expect(page.locator("#ledger-view")).toContainText("GRT-001");
  await page.locator("#ledger-view").getByLabel(/filter by task/i).fill("");
  await page.locator("#ledger-view").getByRole("button", { name: "Verify receipt chain" }).click();
  await confirmDialog(page);
  await expect(page.locator("#ledger-view")).toContainText(/verified 2/i);
  db.chainBroken = true;
  await page.locator("#ledger-view").getByRole("button", { name: "Verify receipt chain" }).click();
  await confirmDialog(page);
  await expect(page.locator("#ledger-view")).toContainText(/GRT-002/);
  await expect(dialog(page)).toBeHidden();
  const verifies = db.writes.filter((w) => w.path.endsWith("/grants/verify"));
  expect(verifies.map((w) => w.body)).toEqual([{}, {}]);
});

test("AC-DLV-023 audit search/filter and expandable JSON (REQ-DLV-023)", async ({ page }) => {
  await openApp(page);
  await page.goto(`${server.base}/#/ledger`);
  await page.getByRole("button", { name: "Audit Events" }).click();
  await page.getByLabel(/search events/i).fill("TASK-205");
  await expect(page.locator("#ledger-view")).toContainText("evt-0002");
  await page.getByRole("button", { name: /evt-0002|Task completed/ }).first().click();
  await expect(page.locator("#ledger-view")).toContainText("GRT-001");
  await expect(page.locator("#ledger-view")).toContainText('"event_id": "evt-0002"');
});

test("AC-DLV-023 webhook controls: flush, retry_dead, delete confirm, secret never shown (REQ-DLV-023)", async ({ page }) => {
  await openApp(page);
  await page.goto(`${server.base}/#/ledger`);
  await page.getByRole("button", { name: "Webhooks" }).click();
  await expect(page.locator("#ledger-view")).toContainText("Waiting");
  await expect(page.locator("#ledger-view")).toContainText("env:DELIVER_WEBHOOK_SECRET");
  await expect(page.locator("body")).not.toContainText(WH_SECRET_CANARY);
  await page.getByRole("button", { name: "Send pending" }).click();
  await confirmDialog(page);
  await expect(page.locator("#ledger-view")).toContainText(/queued 2/i);
  await page.getByRole("button", { name: "Retry failed" }).click();
  await confirmDialog(page);
  await expect(page.locator("#ledger-view")).toContainText(/queued 3/i);
  const flushes = db.writes.filter((w) => w.path.endsWith("/webhooks/flush"));
  expect(flushes[0]?.body).toEqual({});
  expect(flushes[1]?.body).toEqual({ retry_dead: true });
  expect(flushes[1]?.key).not.toBe(flushes[0]?.key);
  await page.getByRole("button", { name: "Turn off webhook" }).click();
  await confirmDialog(page);
  await expect.poll(() => db.webhooks[0]?.["enabled"]).toBe(false);
  const del = db.writes.find((w) => w.method === "DELETE");
  expect(del?.body).toEqual({ confirm: true });
});

test("AC-DLV-023 pulse stats tiles, pending action, export preview and health (REQ-DLV-023)", async ({ page }) => {
  await openApp(page);
  await page.goto(`${server.base}/#/pulse`);
  await expect(page.locator("#pulse-view")).toContainText(/System health · All good/);
  await expect(page.locator("#pulse-view")).toContainText("7");
  await expect(page.locator("#pulse-view")).toContainText(/Needs review/);
  await expect(page.locator("#pulse-view")).toContainText(/Ready to start/);
  await page.getByRole("button", { name: /Ready to start/ }).click();
  await expect(page.locator("#tasks-view")).toContainText("TASK-201");
  await page.goto(`${server.base}/#/pulse`);
  await page.locator("#pulse-view").getByRole("button", { name: "Preview export" }).click();
  await expect(page.locator("#pulse-view")).toContainText("# Deliver export");
  await expect(page.locator("#pulse-view")).toContainText("TASK-205");
});

test("AC-DLV-023 later cursor pages are covered by local filtering (REQ-DLV-023)", async ({ page }) => {
  await openApp(page);
  await page.getByRole("button", { name: /search and filter/i }).click();
  await page.getByLabel(/search attention/i).fill("Zebra");
  await expect(page.getByRole("listitem").first()).toContainText("Zebra reconciliation review");
  await expect(page.getByRole("listitem")).toHaveCount(1);
  expect(db.cursors.length).toBeGreaterThan(0);
});

test("AC-DLV-023/024 project switch resets selection, filters, dialogs and returns to Attention (REQ-DLV-023)", async ({ page }) => {
  await openApp(page);
  await page.goto(`${server.base}/#/tasks`);
  await page.getByLabel(/Select TASK-201/).check();
  await page.getByLabel(/search tasks/i).fill("Alpha");
  // Open a review dialog, then switch projects from the header.
  await page.getByLabel(/search tasks/i).fill("");
  await page.getByRole("button", { name: /Start selected/ }).click();
  await expect(dialog(page)).toBeVisible();
  await page.getByRole("button", { name: /billing/i }).first().click();
  await page.getByTestId("project-switcher-panel").getByRole("button", { name: /editorial/i }).click();
  await expect(page.getByText(/signed out/i).first()).toBeVisible();
  await expect(dialog(page)).toBeHidden();
  await signIn(page);
  await expect(page.getByRole("heading", { name: "Attention", level: 1 })).toBeVisible({ timeout: 10_000 });
  await page.goto(`${server.base}/#/tasks`);
  await expect(page.locator("#tasks-view")).toContainText("TASK-E01");
  await expect(page.locator("#tasks-view")).not.toContainText("TASK-201");
  await expect(page.getByLabel(/Select TASK-E01/)).not.toBeChecked();
  await expect(page.getByLabel(/search tasks/i)).toHaveValue("");
  // Switching back proves the billing selection itself was cleared,
  // not merely hidden by the other project's rows.
  await page.getByRole("button", { name: /editorial/i }).first().click();
  await page.getByTestId("project-switcher-panel").getByRole("button", { name: /billing/i }).click();
  await expect(page.getByText(/signed out/i).first()).toBeVisible();
  await signIn(page);
  await page.goto(`${server.base}/#/tasks`);
  await expect(page.locator("#tasks-view")).toContainText("TASK-201");
  await expect(page.getByLabel(/Select TASK-201/)).not.toBeChecked();
  await expect(page.getByRole("button", { name: /Start selected \(0\)/ })).toBeDisabled();
});

test("AC-DLV-024 offline decision attempt sends no request (REQ-DLV-024)", async ({ page }) => {
  await openApp(page);
  await openSlip(page, "ATN-001");
  server.sse.setMode("down");
  server.sse.drop();
  await expect(page.locator("#verify-chain-button")).toBeDisabled({ timeout: 15_000 });
  const writesBefore = db.writes.length;
  await page.getByRole("button", { name: "Approve and finish" }).click();
  await expect(page.locator("#view-status")).toContainText(/offline/i);
  expect(db.writes.length).toBe(writesBefore);
  expect(db.attention.find((a) => a["attention_key"] === "ATN-001")?.["status"]).toBe("OPEN");
});

test("AC-DLV-024 uncertain POST stays pending, no auto retry, explicit retry reuses original key (REQ-DLV-024)", async ({ page }) => {
  await openApp(page);
  await openSlip(page, "ATN-001");
  db.abortNextResolve = true;
  await page.getByRole("button", { name: "Approve and finish" }).click();
  await confirmDialog(page);
  await expect(page.locator("#pending-status")).toBeVisible({ timeout: 10_000 });
  await expect(page.locator("#pending-status")).toContainText(/unknown/i);
  await page.waitForTimeout(600);
  const first = db.writes.filter((w) => w.path.endsWith("/attention/ATN-001/resolve"));
  expect(first).toHaveLength(1);
  await page.locator("#pending-reconcile-button").click();
  await expect(page.locator("#pending-retry-button")).toBeVisible({ timeout: 10_000 });
  await page.locator("#pending-retry-button").click();
  await expect.poll(() => db.attention.find((a) => a["attention_key"] === "ATN-001")?.["status"]).toBe("RESOLVED");
  const all = db.writes.filter((w) => w.path.endsWith("/attention/ATN-001/resolve"));
  expect(all).toHaveLength(2);
  expect(all[1]?.key).toBe(all[0]?.key);
  expect(all[1]?.body).toEqual(all[0]?.body);
});

test("AC-DLV-024 conflicting SSE event dismisses an open confirmation and writes nothing (REQ-DLV-024)", async ({ page }) => {
  await openApp(page);
  await openSlip(page, "ATN-001");
  await page.getByRole("button", { name: "Approve and finish" }).click();
  await expect(dialog(page)).toBeVisible();
  db.hashChanged101 = true;
  server.sse.push({ event_id: "evt-conflict-1", project: "billing", type: "attention.updated", entity_key: "TASK-101",
    actor: "fixture", source: "fixture", payload: { task_key: "TASK-101" }, created_at: "2026-12-19T10:00:00.000Z" });
  await expect(dialog(page)).toBeHidden({ timeout: 10_000 });
  await expect(page.getByTestId("decision-slip")).toContainText(HASH_E);
  expect(db.writes.filter((w) => w.path.includes("/resolve"))).toHaveLength(0);
});

test("AC-DLV-024 retry of a pending decision is refused while Offline, then reuses the original key when Live (REQ-DLV-024)", async ({ page }) => {
  await openApp(page);
  await openSlip(page, "ATN-001");
  db.abortNextResolve = true;
  await page.getByRole("button", { name: "Approve and finish" }).click();
  await confirmDialog(page);
  await expect(page.locator("#pending-status")).toBeVisible({ timeout: 10_000 });
  await page.locator("#pending-reconcile-button").click();
  await expect(page.locator("#pending-retry-button")).toBeVisible({ timeout: 10_000 });
  const resolveWrites = (): WriteRec[] => db.writes.filter((w) => w.path.endsWith("/attention/ATN-001/resolve"));
  expect(resolveWrites()).toHaveLength(1);

  // Go offline: the retry POST must not be sent from here.
  server.sse.setMode("down");
  server.sse.drop();
  await expect(page.locator("#verify-chain-button")).toBeDisabled({ timeout: 15_000 });
  await expect(page.locator("#pending-retry-button")).toBeDisabled();
  await expect(page.locator("#pending-status")).toBeVisible();
  await page.waitForTimeout(500);
  expect(resolveWrites()).toHaveLength(1);
  expect(db.attention.find((a) => a["attention_key"] === "ATN-001")?.["status"]).toBe("OPEN");

  // Back Live: explicit retry reuses the ORIGINAL key and succeeds.
  server.sse.setMode("ok");
  server.sse.drop();
  await expect(page.locator("#verify-chain-button")).toBeEnabled({ timeout: 20_000 });
  await expect(page.locator("#pending-retry-button")).toBeEnabled();
  await page.locator("#pending-retry-button").click();
  await expect.poll(() => db.attention.find((a) => a["attention_key"] === "ATN-001")?.["status"]).toBe("RESOLVED");
  const all = resolveWrites();
  expect(all).toHaveLength(2);
  expect(all[1]?.key).toBe(all[0]?.key);
  expect(all[1]?.body).toEqual({ decision: "APPROVE", confirm: true });
  expect(all[0]?.body).toEqual({ decision: "APPROVE", confirm: true });
});

test("AC-DLV-024 retry of a pending decision is refused while Syncing, then reuses the original key when Live (REQ-DLV-024)", async ({ page }) => {
  await openApp(page);
  await openSlip(page, "ATN-001");
  db.abortNextResolve = true;
  await page.getByRole("button", { name: "Approve and finish" }).click();
  await confirmDialog(page);
  await expect(page.locator("#pending-status")).toBeVisible({ timeout: 10_000 });
  await page.locator("#pending-reconcile-button").click();
  await expect(page.locator("#pending-retry-button")).toBeVisible({ timeout: 10_000 });
  const resolveWrites = (): WriteRec[] => db.writes.filter((w) => w.path.endsWith("/attention/ATN-001/resolve"));
  expect(resolveWrites()).toHaveLength(1);

  // Drop offline, then reconnect into a held Syncing pass (the
  // authorized project GET is gated, so Live is never earned).
  server.sse.setMode("down");
  server.sse.drop();
  await expect(page.locator("#verify-chain-button")).toBeDisabled({ timeout: 15_000 });
  db.delayProject = true;
  holdProjectGet();
  server.sse.setMode("ok");
  server.sse.drop();
  await expect(page.locator("#offline-banner-text")).toHaveText("Syncing", { timeout: 20_000 });
  await expect(page.locator("#pending-retry-button")).toBeDisabled();
  await page.waitForTimeout(400);
  expect(resolveWrites()).toHaveLength(1);
  expect(db.attention.find((a) => a["attention_key"] === "ATN-001")?.["status"]).toBe("OPEN");

  releaseProjectGet();
  db.delayProject = false;
  await expect(page.locator("#verify-chain-button")).toBeEnabled({ timeout: 20_000 });
  await expect(page.locator("#pending-retry-button")).toBeEnabled();
  await page.locator("#pending-retry-button").click();
  await expect.poll(() => db.attention.find((a) => a["attention_key"] === "ATN-001")?.["status"]).toBe("RESOLVED");
  const all = resolveWrites();
  expect(all).toHaveLength(2);
  expect(all[1]?.key).toBe(all[0]?.key);
  expect(all[1]?.body).toEqual({ decision: "APPROVE", confirm: true });
});

test("AC-DLV-023 leftover snapshot generic rows are pruned on the next live attention render (REQ-DLV-023)", async ({ page }) => {
  await openApp(page);
  await expect(page.getByRole("listitem")).toHaveCount(7);
  // Equivalent of the cold-offline snapshot path: generic rows left
  // in #rows by showColdOffline (main.ts) before reconnecting Live.
  // Injection and the count check happen in one evaluate, so no
  // async render can interleave and remove the row first.
  const injected = await page.evaluate(() => {
    const list = document.getElementById("rows");
    if (list === null) throw new Error("rows missing");
    const li = document.createElement("li");
    const wrap = document.createElement("div");
    wrap.className = "generic-row";
    const title = document.createElement("span");
    title.className = "row-title";
    title.textContent = "Snapshot stale row";
    const meta = document.createElement("span");
    meta.className = "row-keys mono";
    meta.textContent = "ATN-SNAP · TASK-SNAP · Spec changed";
    wrap.append(title, meta);
    li.append(wrap);
    list.append(li);
    return document.querySelectorAll("#rows .generic-row").length;
  });
  expect(injected).toBe(1);
  // Reconnecting Live replays an event and re-renders the queue.
  server.sse.push({ event_id: "evt-stale-prune-1", project: "billing", type: "attention.updated", entity_key: "TASK-101",
    actor: "fixture", source: "fixture", payload: { task_key: "TASK-101" }, created_at: "2026-12-19T10:00:00.000Z" });
  await expect(page.locator("#rows .generic-row")).toHaveCount(0, { timeout: 10_000 });
  await expect(page.getByRole("listitem")).toHaveCount(7);
  await expect(page.locator("#rows")).not.toContainText("Snapshot stale row");
  await expect(page.locator("#rows")).toContainText("ATN-001");
});

test("AC-DLV-012 approve recomputes eligibility from the fresh slip and sends nothing when it turned ineligible (REQ-DLV-012)", async ({ page }) => {
  await openApp(page);
  await openSlip(page, "ATN-001");
  // Dock snapshot: evidence complete, APPROVE enabled.
  await expect(page.getByRole("button", { name: "Approve and finish" })).toBeEnabled();
  // The fresh slip now has a FAILED machine check. No SSE event is
  // delivered, so the dock stays stale; only the re-fetch inside
  // the decision flow can see this.
  const atts = db.attestationsByTask["TASK-101"] ?? [];
  const target = atts.find((a) => a["ac_key"] === "AC-002");
  if (target) target["status"] = "FAIL";
  await page.getByRole("button", { name: "Approve and finish" }).click();
  await expect(page.locator("#view-status")).toContainText(/Approval unavailable/);
  await expect(page.locator("#view-status")).toContainText(/AC-002/);
  await expect(dialog(page)).toBeHidden();
  expect(db.writes.filter((w) => w.path.includes("/resolve"))).toHaveLength(0);
  expect(db.attention.find((a) => a["attention_key"] === "ATN-001")?.["status"]).toBe("OPEN");
});

test("AC-DLV-013 override dialog lists exactly the fresh sealed reasons, once (REQ-DLV-013)", async ({ page }) => {
  await openApp(page);
  await openSlip(page, "ATN-002");
  // Fresh slip reasons differ entirely from the dock snapshot.
  const item = db.attention.find((a) => a["attention_key"] === "ATN-002");
  if (item) {
    item["reasons"] = [
      { code: "GATE_FAILED", ac_key: "AC-002", detail: "Fresh sealed detail: quota exceeded" },
      { code: "MISSING_EVIDENCE", ac_key: "AC-001", detail: "Fresh sealed detail: proof missing" },
    ];
  }
  await page.getByRole("button", { name: "Approve with override" }).click();
  const d = dialog(page);
  await expect(d).toBeVisible({ timeout: 10_000 });
  await expect(d).toContainText("Fresh sealed detail: quota exceeded");
  await expect(d).toContainText("Fresh sealed detail: proof missing");
  await expect(d).not.toContainText("AC-002 deterministic check failed");
  await expect(d).not.toContainText("Tone score 74 within band");
  const sealedCount = await d.evaluate((node) => (node.textContent?.match(/Sealed reason:/g) ?? []).length);
  expect(sealedCount).toBe(2);
  await d.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(d).toBeHidden();
  expect(db.writes.filter((w) => w.path.includes("/resolve"))).toHaveLength(0);
});

test("AC-DLV-006 repin dialog is staled by spec.approved for its spec, not by unrelated events (REQ-DLV-006)", async ({ page }) => {
  await openApp(page);
  await openSlip(page, "ATN-003");
  await page.getByRole("button", { name: "Update to latest spec" }).click();
  const d = dialog(page);
  await expect(d).toBeVisible({ timeout: 10_000 });
  await expect(d).toContainText("Latest approved revision: rev 3");

  // Unrelated spec event: processed (slip re-renders with the new
  // hash) but the repin dialog must stay open.
  const task = db.tasks.find((t) => t["task_key"] === "TASK-103");
  if (task) task["artifact_hash"] = HASH_E;
  server.sse.push({ event_id: "evt-repin-unrelated-1", project: "billing", type: "spec.approved", entity_key: "SPEC-999",
    actor: "fixture", source: "fixture", payload: { rev: 9 }, created_at: "2026-12-19T10:00:00.000Z" });
  await expect(page.getByTestId("decision-slip")).toContainText(HASH_E, { timeout: 10_000 });
  await expect(d).toBeVisible();

  // The pinned spec's approval stales the dialog; nothing is sent.
  server.sse.push({ event_id: "evt-repin-spec-1", project: "billing", type: "spec.approved", entity_key: "SPEC-001",
    actor: "fixture", source: "fixture", payload: { rev: 3 }, created_at: "2026-12-19T10:01:00.000Z" });
  await expect(d).toBeHidden({ timeout: 10_000 });
  expect(db.writes.filter((w) => w.path.includes("/resolve"))).toHaveLength(0);
});
