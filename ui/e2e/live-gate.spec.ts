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
  writes: [] as string[],
};

function resetState(): void {
  apiState.billingTitle = "Checkout v1";
  apiState.projectGate = null;
  apiState.project401Slugs = new Set<string>();
  apiState.attentionHolds = [];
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
