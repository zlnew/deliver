// TASK-034 rework (C1/W4): the Live gate. Writes (Verify/Export,
// canWrite) must stay disabled until authorized project GET +
// replay of everything buffered + a fresh visible render that
// began after the last buffered event have ALL settled
// (04 §2 / AC-DLV-024). Also: a superseded project's stale 401
// must never sign out the new session (W4). Fixture pattern mirrors
// offline.spec.ts (serve-helper dist + SSE, page.route REST) with
// one-shot holds on the project GET and attention list GETs.
import { expect, test, type Page } from "@playwright/test";
import { startDistServer } from "./serve-helper.mjs";

const TOKEN = "live-gate-token-0000";
type Rec = Record<string, unknown>;

interface Gate {
  promise: Promise<void>;
  resolve: () => void;
  entered: Promise<void>;
  enteredResolve: () => void;
}
function makeGate(): Gate {
  let resolve: () => void = () => {};
  let enteredResolve: () => void = () => {};
  const promise = new Promise<void>((r) => { resolve = r; });
  const entered = new Promise<void>((r) => { enteredResolve = r; });
  return { promise, resolve, entered, enteredResolve };
}

const apiState = {
  billingTitle: "Checkout v1",
  titles: [] as string[],
  projectGate: null as (Gate & { slug: string }) | null,
  project401Slugs: new Set<string>(),
  attentionHolds: [] as Gate[],
  grantsHolds: [] as Gate[],
  tasksHolds: [] as Gate[],
  failAttention: false,
  failGrants: false,
  failTasks: false,
  failSpecs: false,
  failDoctor: false,
  failPrevSpecs: false,
  failTaskDetail: false,
  failAttentionDetail: false,
  failProject: false,
  attentionListCount: 0,
  projectGetCount: 0,
  writes: [] as string[],
};

function resetState(): void {
  apiState.billingTitle = "Checkout v1";
  apiState.projectGate = null;
  apiState.project401Slugs = new Set<string>();
  apiState.attentionHolds = [];
  apiState.grantsHolds = [];
  apiState.tasksHolds = [];
  apiState.failAttention = false;
  apiState.failGrants = false;
  apiState.failTasks = false;
  apiState.failSpecs = false;
  apiState.failDoctor = false;
  apiState.failPrevSpecs = false;
  apiState.failTaskDetail = false;
  apiState.failAttentionDetail = false;
  apiState.failProject = false;
  apiState.attentionListCount = 0;
  apiState.projectGetCount = 0;
  apiState.writes = [];
}

function billingItems(): Rec[] {
  return [
    { attention_key: "ATN-001", task_key: "TASK-101", title: apiState.billingTitle, status: "OPEN", reasons: [{ code: "SPEC_DRIFT", ac_key: "AC-001" }] },
    { attention_key: "ATN-002", task_key: "TASK-102", title: "Billing export review", status: "OPEN", reasons: [{ code: "GATE_FAILED", ac_key: "AC-002" }] },
  ];
}
const editorialItems: Rec[] = [
  { attention_key: "ATN-E01", task_key: "TASK-E01", title: "Editorial legal review", status: "OPEN", reasons: [{ code: "HUMAN_CRITERION", ac_key: "AC-001" }] },
];
const projectsBody = {
  ok: true,
  data: { projects: [
    { id: "01J00000000000000000000001", slug: "billing", name: "Payments", stats: { open_attention: 2, by_state: {} } },
    { id: "01J00000000000000000000002", slug: "editorial", name: "Publishing", stats: { open_attention: 1, by_state: {} } },
  ] },
  meta: { project: null, next_cursor: null },
};
function envelope(data: unknown, project: string | null = null): string {
  return JSON.stringify({ ok: true, data, meta: { project, next_cursor: null } });
}
function sseEvent(eventId: string, entityKey = "TASK-101"): Rec {
  return { event_id: eventId, project: "billing", type: "attention.updated", entity_key: entityKey,
    actor: "fixture", source: "fixture", payload: {}, created_at: "2026-12-19T10:00:00.000Z" };
}

let server: Awaited<ReturnType<typeof startDistServer>>;
test.beforeAll(async () => { server = await startDistServer(); });
test.afterAll(async () => { await server.close(); });
test.beforeEach(() => {
  resetState();
  server.sse.setMode("ok");
  server.sse.clearRequests();
  server.sse.drop();
});

async function install(page: Page): Promise<void> {
  await page.route(/\/api\/v1\/(?!events(?:\?|$))/, async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname;
    const method = request.method();
    const json = (body: string, status = 200) => route.fulfill({ status, contentType: "application/json", body });
    if (method !== "GET") apiState.writes.push(`${method} ${path}`);
    if (path === "/api/v1/health") return json(envelope({ ok: true }));
    if (path === "/api/v1/projects") return json(JSON.stringify(projectsBody));
    const projMatch = path.match(/^\/api\/v1\/projects\/([^/]+)$/);
    if (projMatch) {
      apiState.projectGetCount += 1;
      if (apiState.failProject) {
        return json(JSON.stringify({ ok: false, error: { code: "INTERNAL_ERROR", message: "fixture 500" } }), 500);
      }
      const slug = decodeURIComponent(projMatch[1] ?? "");
      const gate = apiState.projectGate;
      if (gate && gate.slug === slug) {
        gate.enteredResolve();
        await gate.promise;
      }
      if (apiState.project401Slugs.has(slug)) {
        try {
          return await json(JSON.stringify({ ok: false, error: { code: "UNAUTHORIZED", message: "unauthorized" } }), 401);
        } catch { return; }
      }
      const found = (projectsBody.data.projects as Rec[]).find((p) => p["slug"] === slug);
      return json(envelope(found ?? {}, slug));
    }
    const attnList = path.match(/^\/api\/v1\/projects\/([^/]+)\/attention$/);
    if (attnList && method === "GET") apiState.attentionListCount += 1;
    if (attnList && method === "GET" && apiState.failAttention) {
      return json(JSON.stringify({ ok: false, error: { code: "INTERNAL_ERROR", message: "fixture 500" } }), 500);
    }
    if (attnList && method === "GET") {
      const slug = decodeURIComponent(attnList[1] ?? "");
      // Snapshot at arrival: a held response is stale by design.
      const items = slug === "editorial" ? editorialItems : billingItems();
      const body = envelope({ items }, slug);
      const hold = apiState.attentionHolds.shift();
      if (hold) {
        hold.enteredResolve();
        await hold.promise;
      }
      return json(body);
    }
    const attnDetail = path.match(/^\/api\/v1\/projects\/([^/]+)\/attention\/([^/]+)$/);
    if (attnDetail && method === "GET" && apiState.failAttentionDetail) {
      return json(JSON.stringify({ ok: false, error: { code: "INTERNAL_ERROR", message: "fixture 500" } }), 500);
    }
    if (attnDetail && method === "GET") {
      const slug = decodeURIComponent(attnDetail[1] ?? "");
      const key = decodeURIComponent(attnDetail[2] ?? "");
      const item = [...billingItems(), ...editorialItems].find((r) => r["attention_key"] === key);
      return json(envelope({
        attention_key: key, task_key: item?.["task_key"], title: item?.["title"], status: "OPEN",
        reasons: item?.["reasons"] ?? [],
        task: { task_key: item?.["task_key"], title: item?.["title"], spec_key: "SPEC-001", rev: 2, artifact_uri: "a.tar", artifact_hash: "b".repeat(64) },
        attestations: [],
      }, slug));
    }
    if (path === "/api/v1/doctor") {
      if (apiState.failDoctor) return json(JSON.stringify({ ok: false, error: { code: "INTERNAL_ERROR", message: "fixture 500" } }), 500);
      return json(envelope({ schema_version: 1, quick_check: "ok", grant_chain_ok: true, wal: { mode: "wal" }, outbox: { pending: 0, dead: 0 } }, null));
    }
    const grantsList = path.match(/^\/api\/v1\/projects\/([^/]+)\/grants$/);
    if (grantsList && method === "GET") {
      if (apiState.failGrants) return json(JSON.stringify({ ok: false, error: { code: "INTERNAL_ERROR", message: "fixture 500" } }), 500);
      const body = envelope({ grants: [{ grant_key: "GRT-001", task_key: "TASK-101", spec_key: "SPEC-001", rev: 2, mode: "AUTO", title: "Checkout v1", artifact_uri: "a.tar", artifact_hash: "b".repeat(64), prev_hash: "GENESIS", grant_hash: "1".repeat(64), attestation_ids: [], checks: ["AC-001"], override_reasons_json: null }] }, "billing");
      const hold = apiState.grantsHolds.shift();
      if (hold) { hold.enteredResolve(); await hold.promise; }
      return json(body);
    }
    const tasksList = path.match(/^\/api\/v1\/projects\/([^/]+)\/tasks$/);
    if (tasksList && method === "GET") {
      if (apiState.failTasks) return json(JSON.stringify({ ok: false, error: { code: "INTERNAL_ERROR", message: "fixture 500" } }), 500);
      const body = envelope({ tasks: [{ task_key: "TASK-101", title: "Checkout v1 task", state: "READY", risk: "LOW", spec_key: "SPEC-001", rev: 1 }] });
      const hold = apiState.tasksHolds.shift();
      if (hold) { hold.enteredResolve(); await hold.promise; }
      return json(body);
    }
    const taskDetail = path.match(/^\/api\/v1\/projects\/([^/]+)\/tasks\/([^/]+)$/);
    if (taskDetail && method === "GET" && apiState.failTaskDetail) {
      return json(JSON.stringify({ ok: false, error: { code: "INTERNAL_ERROR", message: "fixture 500" } }), 500);
    }
    if (taskDetail && method === "GET") {
      return json(envelope({ task_key: "TASK-101", title: "Checkout v1 task", state: "READY", risk: "LOW", spec_key: "SPEC-001", rev: 1, depends_on: [], criteria: [], attestations: [], missing_gates: [], attention: null, grant: null }));
    }
    if (path.endsWith("/attestations")) return json(envelope({ attestations: [] }));
    const specsList = path.match(/^\/api\/v1\/projects\/([^/]+)\/specs$/);
    if (specsList && method === "GET") {
      if (apiState.failSpecs) return json(JSON.stringify({ ok: false, error: { code: "INTERNAL_ERROR", message: "fixture 500" } }), 500);
      return json(envelope({ specs: [{ spec_key: "SPEC-001", title: "Payments intent", rev: 2, state: "APPROVED", status: "APPROVED" }] }));
    }
    const specDetail = path.match(/^\/api\/v1\/projects\/([^/]+)\/specs\/([^/]+)$/);
    if (specDetail && method === "GET") {
      const revParam = url.searchParams.get("rev");
      if (revParam === "1") {
        if (apiState.failPrevSpecs) return json(JSON.stringify({ ok: false, error: { code: "INTERNAL_ERROR", message: "fixture 500" } }), 500);
        return json(envelope({ spec_key: "SPEC-001", title: "Payments intent", rev: 1, state: "APPROVED", status: "APPROVED", revisions: [{ rev: 1, state: "APPROVED" }, { rev: 2, state: "APPROVED" }], reqs: [{ req_key: "REQ-001", title: "Checkout intent", content_hash: "h-req1", refs: [], criteria: [] }] }));
      }
      return json(envelope({ spec_key: "SPEC-001", title: "Payments intent", rev: 2, state: "APPROVED", status: "APPROVED", revisions: [{ rev: 1, state: "APPROVED" }, { rev: 2, state: "APPROVED" }], reqs: [{ req_key: "REQ-001", title: "Checkout intent", content_hash: "h-req1", refs: [], criteria: [] }] }));
    }
    if (path.endsWith("/webhooks/outbox")) return json(envelope({ outbox: [] }));
    if (path.endsWith("/webhooks")) return json(envelope({ webhooks: [] }));
    return json(envelope({}, null));
  });
}

async function banner(page: Page): Promise<string> {
  return (await page.locator("#offline-banner-text").textContent().catch(() => "")) ?? "";
}
async function expectLive(page: Page): Promise<void> {
  await expect(page.locator("#verify-chain-button")).toBeEnabled({ timeout: 15_000 });
  await expect(page.locator("#export-report-button")).toBeEnabled();
  await expect(page.locator("#connection-status")).toHaveText("Live");
}
async function openLiveBilling(page: Page): Promise<void> {
  await install(page);
  await page.goto(`${server.base}/#/attention`);
  await expect(page.getByRole("listitem")).toHaveCount(2, { timeout: 15_000 });
  await expectLive(page);
}
async function readSnapshots(page: Page): Promise<Record<string, unknown>[]> {
  return page.evaluate(async () => {
    const open = indexedDB.open("deliver-offline", 1);
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      open.onsuccess = () => resolve(open.result);
      open.onerror = () => reject(open.error);
    });
    try {
      if (!db.objectStoreNames.contains("snapshots")) return [];
      const tx = db.transaction("snapshots", "readonly");
      const req = tx.objectStore("snapshots").getAll();
      const values = await new Promise<unknown[]>((resolve, reject) => {
        req.onsuccess = () => resolve(req.result as unknown[]);
        req.onerror = () => reject(req.error);
      });
      return values as Record<string, unknown>[];
    } finally { db.close(); }
  });
}

test("C1 held project GET + late event + held fresh render: writes stay gated until replay and fresh render settle", async ({ page }) => {
  await openLiveBilling(page);
  // Warm disconnect, then reconnect into a held project GET.
  server.sse.setMode("down");
  server.sse.drop();
  await expect.poll(() => banner(page), { timeout: 15_000 }).toMatch(/^Offline/);
  const projGate = { ...makeGate(), slug: "billing" };
  apiState.projectGate = projGate;
  server.sse.setMode("ok");
  server.sse.drop();
  await expect.poll(() => banner(page), { timeout: 15_000 }).toBe("Syncing");
  // The concurrent first render completes with v1 while GET is held.
  await expect(page.getByRole("listitem").first()).toContainText("Checkout v1");
  await page.waitForTimeout(300);
  // Late event arrives after that render; title changes server-side.
  const attnHold = makeGate();
  apiState.attentionHolds.push(attnHold);
  server.sse.push(sseEvent("evt-c1-late"));
  apiState.billingTitle = "Checkout v2 replayed";
  projGate.resolve();
  apiState.projectGate = null;
  // The fresh (post-authorization) render is now held. Until it
  // lands: still Syncing, writes disabled, no POST sent.
  await Promise.race([attnHold.entered, page.waitForTimeout(5000)]);
  await expect.poll(() => banner(page), { timeout: 2000 }).toBe("Syncing");
  await expect(page.locator("#verify-chain-button")).toBeDisabled();
  await expect(page.locator("#export-report-button")).toBeDisabled();
  await expect(page.locator("#connection-status")).toHaveText("Syncing");
  expect(apiState.writes).toEqual([]);
  attnHold.resolve();
  await expect(page.getByRole("listitem").first()).toContainText("Checkout v2 replayed", { timeout: 15_000 });
  await expectLive(page);
});

test("C1 reverse order: GET settles first, event arrives during held first render", async ({ page }) => {
  await openLiveBilling(page);
  server.sse.setMode("down");
  server.sse.drop();
  await expect.poll(() => banner(page), { timeout: 15_000 }).toMatch(/^Offline/);
  // Hold the first attention render of the reconnect refresh; the
  // project GET settles immediately (reverse order).
  const hold1 = makeGate();
  apiState.attentionHolds.push(hold1);
  server.sse.setMode("ok");
  server.sse.drop();
  await hold1.entered;
  await expect.poll(() => banner(page), { timeout: 15_000 }).toBe("Syncing");
  // Event lands mid-render (render captured v1 at arrival).
  server.sse.push(sseEvent("evt-c1-rev"));
  apiState.billingTitle = "Checkout v2 replayed";
  // Arm the hold for the corrective second render, then release 1.
  const hold2 = makeGate();
  apiState.attentionHolds.push(hold2);
  hold1.resolve();
  await Promise.race([hold2.entered, page.waitForTimeout(3000)]);
  await page.waitForTimeout(300);
  await expect.poll(() => banner(page), { timeout: 2000 }).toBe("Syncing");
  await expect(page.locator("#verify-chain-button")).toBeDisabled();
  await expect(page.locator("#export-report-button")).toBeDisabled();
  expect(apiState.writes).toEqual([]);
  hold2.resolve();
  await expect(page.getByRole("listitem").first()).toContainText("Checkout v2 replayed", { timeout: 15_000 });
  await expectLive(page);
});

test("W4 stale project 401 after switch does not sign out the new session", async ({ page }) => {
  await openLiveBilling(page);
  await expect.poll(async () => (await readSnapshots(page)).some((r) => r["slug"] === "billing"), { timeout: 15_000 }).toBe(true);
  // Held billing revalidation, then switch to editorial and sign
  // in. The editorial refresh queues behind the held billing one.
  server.sse.setMode("down");
  server.sse.drop();
  await expect.poll(() => banner(page), { timeout: 15_000 }).toMatch(/^Offline/);
  const projGate = { ...makeGate(), slug: "billing" };
  apiState.projectGate = projGate;
  server.sse.setMode("ok");
  server.sse.drop();
  await expect.poll(() => banner(page), { timeout: 15_000 }).toBe("Syncing");
  await page.getByRole("button", { name: /billing/i }).first().click();
  await page.getByTestId("project-switcher-panel").getByRole("button", { name: /editorial/i }).click();
  await expect(page.getByText(/signed out/i).first()).toBeVisible({ timeout: 15_000 });
  await page.getByRole("textbox", { name: /access token/i }).fill(TOKEN);
  await page.getByRole("button", { name: /sign in/i }).click();
  await expect(page.locator("#current-project-slug")).toHaveText(/editorial/);
  // The held billing GET now resolves with a stale 401. The new
  // editorial session must survive it: queued refresh proceeds,
  // editorial goes Live, rows render, snapshot is saved.
  apiState.project401Slugs.add("billing");
  projGate.resolve();
  apiState.projectGate = null;
  await expect(page.locator("#signed-out")).toBeHidden({ timeout: 15_000 });
  await expect(page.getByRole("listitem").first()).toContainText("Editorial legal review", { timeout: 15_000 });
  await expectLive(page);
});

test("W4 current-project 401 still signs out and clears private snapshots", async ({ page }) => {
  await openLiveBilling(page);
  await expect.poll(async () => (await readSnapshots(page)).some((r) => r["slug"] === "billing"), { timeout: 15_000 }).toBe(true);
  server.sse.setMode("down");
  server.sse.drop();
  await expect.poll(() => banner(page), { timeout: 15_000 }).toMatch(/^Offline/);
  const projGate = { ...makeGate(), slug: "billing" };
  apiState.projectGate = projGate;
  server.sse.setMode("ok");
  server.sse.drop();
  await expect.poll(() => banner(page), { timeout: 15_000 }).toBe("Syncing");
  apiState.project401Slugs.add("billing");
  projGate.resolve();
  apiState.projectGate = null;
  await expect(page.locator("#signed-out")).toBeVisible({ timeout: 15_000 });
  await expect.poll(async () => (await readSnapshots(page)).length, { timeout: 15_000 }).toBe(0);
});

test("F2 event during held post-authorization render stales it; corrective render earns Live", async ({ page }) => {
  await openLiveBilling(page);
  server.sse.setMode("down");
  server.sse.drop();
  await expect.poll(() => banner(page), { timeout: 15_000 }).toMatch(/^Offline/);
  const projGate = { ...makeGate(), slug: "billing" };
  apiState.projectGate = projGate;
  server.sse.setMode("ok");
  server.sse.drop();
  await expect.poll(() => banner(page), { timeout: 15_000 }).toBe("Syncing");
  await expect(page.getByRole("listitem").first()).toContainText("Checkout v1");
  await page.waitForTimeout(300);
  // Phase-2 (post-authorization) render will be held.
  const phase2Hold = makeGate();
  apiState.attentionHolds.push(phase2Hold);
  projGate.resolve();
  apiState.projectGate = null;
  await phase2Hold.entered;
  await expect.poll(() => banner(page), { timeout: 2000 }).toBe("Syncing");
  // Event arrives DURING the held Phase-2 render; arm the
  // corrective render's hold before releasing Phase-2.
  const correctiveHold = makeGate();
  apiState.attentionHolds.push(correctiveHold);
  server.sse.push(sseEvent("evt-f2-during-phase2"));
  apiState.billingTitle = "Checkout v2 replayed";
  phase2Hold.resolve();
  await correctiveHold.entered;
  await expect.poll(() => banner(page), { timeout: 2000 }).toBe("Syncing");
  await expect(page.locator("#verify-chain-button")).toBeDisabled();
  await expect(page.locator("#export-report-button")).toBeDisabled();
  expect(apiState.writes).toEqual([]);
  correctiveHold.resolve();
  await expect(page.getByRole("listitem").first()).toContainText("Checkout v2 replayed", { timeout: 15_000 });
  await expectLive(page);
});

test("F1 Probe4: pre-event resize render held across the event cannot earn Live", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openLiveBilling(page);
  server.sse.setMode("down");
  server.sse.drop();
  await expect.poll(() => banner(page), { timeout: 15_000 }).toMatch(/^Offline/);
  const projGate = { ...makeGate(), slug: "billing" };
  apiState.projectGate = projGate;
  server.sse.setMode("ok");
  server.sse.drop();
  await expect.poll(() => banner(page), { timeout: 15_000 }).toBe("Syncing");
  await expect(page.getByRole("listitem").first()).toContainText("Checkout v1");
  await page.waitForTimeout(300);
  // Phase-2 render (after authorization) will be held.
  const phase2Hold = makeGate();
  apiState.attentionHolds.push(phase2Hold);
  projGate.resolve();
  apiState.projectGate = null;
  await phase2Hold.entered;
  // Resize across 1024 starts a user render; hold its attention GET.
  const userHold = makeGate();
  apiState.attentionHolds.push(userHold);
  await page.setViewportSize({ width: 1280, height: 800 });
  await userHold.entered;
  // Event lands while the user render is held; server moves to v2.
  server.sse.push(sseEvent("evt-f1-probe4"));
  apiState.billingTitle = "Checkout v2 replayed";
  // Corrective render (after the aborted Phase-2) will be held next.
  const correctiveHold = makeGate();
  apiState.attentionHolds.push(correctiveHold);
  phase2Hold.resolve();
  await Promise.race([correctiveHold.entered, page.waitForTimeout(4000)]);
  // Release the stale user render (captured v1). It must not earn
  // Live: status stays Syncing and writes stay disabled while the
  // corrective render is still held.
  userHold.resolve();
  await page.waitForTimeout(600);
  await expect.poll(() => banner(page), { timeout: 2000 }).toBe("Syncing");
  await expect(page.locator("#verify-chain-button")).toBeDisabled();
  await expect(page.locator("#export-report-button")).toBeDisabled();
  await expect(page.locator("#connection-status")).toHaveText("Syncing");
  expect(apiState.writes).toEqual([]);
  correctiveHold.resolve();
  await expect(page.getByRole("listitem").first()).toContainText("Checkout v2 replayed", { timeout: 15_000 });
  await expectLive(page);
});

async function dropAndReconnect(page: Page): Promise<void> {
  server.sse.setMode("down");
  server.sse.drop();
  await expect.poll(() => banner(page), { timeout: 15_000 }).toMatch(/^Offline/);
  server.sse.setMode("ok");
  server.sse.drop();
  await expect.poll(() => banner(page), { timeout: 15_000 }).toMatch(/^(Syncing|Live)$/);
}
async function expectGated(page: Page): Promise<void> {
  await expect.poll(() => banner(page), { timeout: 2000 }).toBe("Syncing");
  await expect(page.locator("#verify-chain-button")).toBeDisabled();
  await expect(page.locator("#export-report-button")).toBeDisabled();
  await expect(page.locator("#connection-status")).toHaveText("Syncing");
  expect(apiState.writes).toEqual([]);
}

test("E1 ledger grants 500 in Phase 2 cannot earn Live; later successful render does", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openLiveBilling(page);
  await page.goto(`${server.base}/#/ledger`);
  await expect(page.locator("#ledger-view")).toContainText("GRT-001", { timeout: 15_000 });
  apiState.failGrants = true;
  await dropAndReconnect(page);
  await expect(page.locator("#ledger-view")).toContainText("Could not load grants.", { timeout: 15_000 });
  await page.waitForTimeout(900);
  await expectGated(page);
  apiState.failGrants = false;
  server.sse.push(sseEvent("evt-e1-recover"));
  await expectLive(page);
  await expect(page.locator("#ledger-view")).toContainText("GRT-001");
});

test("E2 tasks list 500 in Phase 2 cannot earn Live; later successful render does", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openLiveBilling(page);
  await page.goto(`${server.base}/#/tasks`);
  await expect(page.locator("#tasks-view")).toContainText("TASK-101", { timeout: 15_000 });
  apiState.failTasks = true;
  await dropAndReconnect(page);
  await expect(page.locator("#tasks-view")).toContainText("Could not load tasks.", { timeout: 15_000 });
  await page.waitForTimeout(900);
  await expectGated(page);
  apiState.failTasks = false;
  server.sse.push(sseEvent("evt-e2-recover"));
  await expectLive(page);
  await expect(page.locator("#tasks-view")).toContainText("TASK-101");
});

test("E-specs specs list 500 in Phase 2 cannot earn Live; later successful render does", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openLiveBilling(page);
  await page.goto(`${server.base}/#/specs`);
  await expect(page.locator("#specs-view")).toContainText("SPEC-001", { timeout: 15_000 });
  apiState.failSpecs = true;
  await dropAndReconnect(page);
  await expect(page.locator("#load-error")).toContainText("Could not load specs.", { timeout: 15_000 });
  await page.waitForTimeout(900);
  await expectGated(page);
  apiState.failSpecs = false;
  server.sse.push(sseEvent("evt-es-recover"));
  await expectLive(page);
  await expect(page.locator("#specs-view")).toContainText("SPEC-001");
});

test("E-pulse doctor 500 in Phase 2 cannot earn Live; later successful render does", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openLiveBilling(page);
  await page.goto(`${server.base}/#/pulse`);
  await expect(page.locator("#pulse-view")).toContainText(/System health|Export report/, { timeout: 15_000 });
  apiState.failDoctor = true;
  await dropAndReconnect(page);
  await page.waitForTimeout(1200);
  await expectGated(page);
  apiState.failDoctor = false;
  server.sse.push(sseEvent("evt-ep-recover"));
  await expectLive(page);
});

test("E3 ledger render aborted by a held user render must not note", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openLiveBilling(page);
  await page.goto(`${server.base}/#/ledger`);
  await expect(page.locator("#ledger-view")).toContainText("GRT-001", { timeout: 15_000 });
  server.sse.setMode("down");
  server.sse.drop();
  await expect.poll(() => banner(page), { timeout: 15_000 }).toMatch(/^Offline/);
  const projGate = { ...makeGate(), slug: "billing" };
  apiState.projectGate = projGate;
  server.sse.setMode("ok");
  server.sse.drop();
  await expect.poll(() => banner(page), { timeout: 15_000 }).toBe("Syncing");
  await expect(page.locator("#ledger-view")).toContainText("GRT-001");
  await page.waitForTimeout(300);
  const grantsHold = makeGate();
  apiState.grantsHolds.push(grantsHold);
  projGate.resolve();
  apiState.projectGate = null;
  await grantsHold.entered;
  const tasksHold = makeGate();
  const retryHold = makeGate();
  apiState.tasksHolds.push(tasksHold, retryHold);
  await page.getByRole("link", { name: "Tasks", exact: true }).click();
  await Promise.race([tasksHold.entered, page.waitForTimeout(4000)]);
  // The aborted ledger Phase-2 loops into a retry render of the
  // now-current Tasks route; hold that too so no legitimate note
  // can occur while we assert gating.
  await Promise.race([retryHold.entered, page.waitForTimeout(4000)]);
  await page.waitForTimeout(500);
  await expectGated(page);
  retryHold.resolve();
  tasksHold.resolve();
  grantsHold.resolve();
  await expectLive(page);
  await expect(page.locator("#tasks-view")).toContainText("TASK-101", { timeout: 15_000 });
});

test("W1 exhausted retries: next buffered event schedules a gated refresh to Live without reload", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openLiveBilling(page);
  apiState.failAttention = true;
  await dropAndReconnect(page);
  await expect(page.locator("#load-error")).toContainText("Could not load", { timeout: 15_000 });
  await page.waitForTimeout(900);
  await expectGated(page);
  apiState.failAttention = false;
  server.sse.push(sseEvent("evt-w1-kick"));
  await expectLive(page);
  await expect(page.getByRole("listitem").first()).toContainText("Checkout v1", { timeout: 15_000 });
});

test("success paths still earn Live on tasks, specs, ledger and pulse", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openLiveBilling(page);
  for (const hash of ["#/tasks", "#/specs", "#/ledger", "#/pulse"] as const) {
    await page.goto(`${server.base}/${hash}`);
    await expect(page.getByRole("heading", { level: 1 }).first()).toBeVisible({ timeout: 15_000 });
    await dropAndReconnect(page);
    await expectLive(page);
  }
});

test("F-R4-1 prev-revision 500 in Phase 2 cannot earn Live or mislabel lineage", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openLiveBilling(page);
  await page.goto(`${server.base}/#/specs/SPEC-001`);
  await expect(page.locator("#specs-view")).toContainText("Unchanged", { timeout: 15_000 });
  apiState.failPrevSpecs = true;
  await dropAndReconnect(page);
  await expect(page.locator("#load-error")).toContainText(/previous revision/i, { timeout: 15_000 });
  await page.waitForTimeout(900);
  await expectGated(page);
  await expect(page.locator("#specs-view")).not.toContainText("Original");
  apiState.failPrevSpecs = false;
  server.sse.push(sseEvent("evt-r4-prev-recover"));
  await expectLive(page);
  await expect(page.locator("#specs-view")).toContainText("Unchanged", { timeout: 15_000 });
});

test("F-R4-2 desktop tasks auto-detail 500 in Phase 2 cannot earn Live", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await openLiveBilling(page);
  await page.goto(`${server.base}/#/tasks`);
  await expect(page.locator("#tasks-view")).toContainText("TASK-101", { timeout: 15_000 });
  await expect(page.locator(".tasks-detail")).toContainText("TASK-101", { timeout: 15_000 });
  apiState.failTaskDetail = true;
  await dropAndReconnect(page);
  await page.waitForTimeout(1200);
  await expectGated(page);
  apiState.failTaskDetail = false;
  server.sse.push(sseEvent("evt-r4-taskdetail-recover"));
  await expectLive(page);
});

test("F-R4-2 desktop attention auto-detail 500 in Phase 2 cannot earn Live", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await openLiveBilling(page);
  await expect(page.getByTestId("decision-slip")).toBeVisible({ timeout: 15_000 });
  apiState.failAttentionDetail = true;
  await dropAndReconnect(page);
  await page.waitForTimeout(1200);
  await expectGated(page);
  apiState.failAttentionDetail = false;
  server.sse.push(sseEvent("evt-r4-attndetail-recover"));
  await expectLive(page);
});

test("F-R4-3 buffered event while Syncing but not authorized does not schedule a refresh", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openLiveBilling(page);
  // Reconnect with the project GET failing (500): the refresh
  // exhausts and parks in Syncing, unauthorized, nothing in flight.
  apiState.failProject = true;
  await dropAndReconnect(page);
  await expect(page.getByRole("listitem").first()).toContainText("Checkout v1");
  await page.waitForTimeout(700);
  await expect(page.locator("#connection-status")).toHaveText("Syncing");
  await expect(page.locator("#verify-chain-button")).toBeDisabled();
  apiState.attentionListCount = 0;
  apiState.projectGetCount = 0;
  // A buffered event now must NOT schedule a refresh (not yet
  // authorized): no project or attention GET may be issued.
  server.sse.push(sseEvent("evt-r4-unauth-event"));
  await page.waitForTimeout(900);
  expect(apiState.projectGetCount, "no revalidation GET may be scheduled while unauthorized").toBe(0);
  expect(apiState.attentionListCount, "no list GET may be issued while unauthorized").toBe(0);
  await expect(page.locator("#connection-status")).toHaveText("Syncing");
  // Recovery path: reconnect with the failure cleared earns Live.
  apiState.failProject = false;
  server.sse.setMode("down");
  server.sse.drop();
  await expect.poll(() => banner(page), { timeout: 15_000 }).toMatch(/^Offline/);
  server.sse.setMode("ok");
  server.sse.drop();
  await expectLive(page);
});
