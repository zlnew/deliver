// TASK-030 desktop/tablet layouts (REQ-DLV-023 / AC-DLV-023).
// Serves the rebuilt ui/dist build via serve-helper.mjs and answers
// /api/v1/* from a fixture held only here (page.route, the pattern
// of decisions.spec.ts). Every expected number below is hand-written
// from 04-web-ui-mockups section 3: desktop >=1024 rail 192px,
// gutters 24px, content cap 1240px, master:detail 36:64; tablet
// 768-1023 gutters 20px, two-column lists, full-page detail.
import { expect, test, type Page } from "@playwright/test";
import { startDistServer } from "./serve-helper.mjs";

const TOKEN = "layout-e2e-token-0000";
const LONG_HASH = "a".repeat(64);
const LONG_TITLE =
  "Unbroken" + "VeryLongWord".repeat(8) + "EndsHere0123456789";

type Rec = Record<string, unknown>;

const attentionBilling: Rec[] = [
  { attention_key: "ATN-001", task_key: "TASK-101", title: "Checkout approval", status: "OPEN",
    reasons: [{ code: "SPEC_DRIFT", ac_key: "AC-001", detail: "Pinned rev superseded" }] },
  { attention_key: "ATN-002", task_key: "TASK-102", title: "Beta export review", status: "OPEN",
    reasons: [{ code: "GATE_FAILED", ac_key: "AC-002", detail: "Check failed" }] },
  { attention_key: "ATN-003", task_key: "TASK-103", title: LONG_TITLE, status: "OPEN",
    reasons: [{ code: "GATE_FAILED", ac_key: "AC-002", detail: "Check failed" }] },
  { attention_key: "ATN-004", task_key: "TASK-104", title: "Short", status: "OPEN",
    reasons: [{ code: "HUMAN_CRITERION", ac_key: "AC-003", detail: "Sign-off" }] },
];
const attentionEditorial: Rec[] = [
  { attention_key: "ATN-E01", task_key: "TASK-E01", title: "Editorial legal review", status: "OPEN",
    reasons: [{ code: "HUMAN_CRITERION", ac_key: "AC-001", detail: "Legal" }] },
];
const tasksBilling: Rec[] = [
  { task_key: "TASK-201", title: "Alpha ready task", state: "READY", risk: "LOW", spec_key: "SPEC-001", rev: 3, artifact_hash: LONG_HASH },
  { task_key: "TASK-202", title: "Beta ready task", state: "READY", risk: "LOW", spec_key: "SPEC-001", rev: 3, artifact_hash: null },
  { task_key: "TASK-203", title: "Gamma ready task", state: "READY", risk: "MEDIUM", spec_key: "SPEC-001", rev: 3, artifact_hash: null },
  { task_key: "TASK-204", title: "Delta active task", state: "IN_PROGRESS", risk: "LOW", spec_key: "SPEC-001", rev: 2, artifact_hash: LONG_HASH },
];

function envelope(data: unknown, project: string | null = "billing"): string {
  return JSON.stringify({ ok: true, data, meta: { project, next_cursor: null } });
}
function errBody(code: string, message: string): string {
  return JSON.stringify({ ok: false, error: { code, message, details: {} } });
}

let server: Awaited<ReturnType<typeof startDistServer>>;
test.beforeAll(async () => { server = await startDistServer(); });
test.afterAll(async () => { await server.close(); });
test.beforeEach(() => {
  server.sse.setMode("ok");
  server.sse.drop();
  attentionLive = [...attentionBilling];
  holdTask202 = false;
  taskGatePromise = null;
  taskGateResolve = null;
});

let attentionLive: Rec[] = [...attentionBilling];
let holdTask202 = false;
let taskGatePromise: Promise<void> | null = null;
let taskGateResolve: (() => void) | null = null;
function hold202Detail(): void {
  holdTask202 = true;
  taskGatePromise = new Promise<void>((resolve) => { taskGateResolve = resolve; });
}
function release202Detail(): void {
  holdTask202 = false;
  taskGateResolve?.();
  taskGatePromise = null;
  taskGateResolve = null;
}

const apiLog: string[] = [];

async function installFixtures(page: Page): Promise<void> {
  await page.route(/\/api\/v1\/(?!events(?:\?|$))/, async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname;
    const method = request.method();
    if (method === "GET") apiLog.push(path);
    const json = (body: string, status = 200, ct = "application/json") =>
      route.fulfill({ status, contentType: ct, body });
    if (request.headers()["authorization"] !== `Bearer ${TOKEN}` &&
        !(method === "GET" && path === "/api/v1/health")) {
      return json(errBody("UNAUTHORIZED", "unauthorized"), 401);
    }
    if (path === "/api/v1/health") {
      return json(JSON.stringify({ ok: true, data: { ok: true }, meta: { project: null, next_cursor: null } }));
    }
    if (path === "/api/v1/doctor") {
      return json(envelope({ schema_version: 1, quick_check: "ok", grant_chain_ok: true, wal: { mode: "wal" }, outbox: { pending: 1, dead: 0 } }, null));
    }
    if (path === "/api/v1/projects") {
      return json(envelope({ projects: [
        { id: "01J00000000000000000000001", slug: "billing", name: "Payments", stats: { open_attention: 4, by_state: { READY: 3 } } },
        { id: "01J00000000000000000000002", slug: "editorial", name: "Publishing", stats: { open_attention: 1, by_state: { READY: 1 } } },
      ] }, null));
    }
    const proj = path.match(/^\/api\/v1\/projects\/([^/]+)$/);
    if (proj) {
      const slug = decodeURIComponent(proj[1] ?? "");
      return json(envelope({ slug, name: slug === "editorial" ? "Publishing" : "Payments",
        stats: { open_attention: slug === "editorial" ? 1 : 4, by_state: { READY: 3, DELIVERED: 1, IN_PROGRESS: 1 } } }, slug));
    }
    const base = path.match(/^\/api\/v1\/projects\/([^/]+)\/(.+)$/);
    if (!base) return json(errBody("NOT_FOUND", "not found"), 404);
    const slug = decodeURIComponent(base[1] ?? "");
    const rest = base[2] ?? "";
    const isBill = slug === "billing";

    if (rest === "attention" && method === "GET") {
      const status = url.searchParams.get("status") ?? "OPEN";
      const all = (isBill ? attentionLive : attentionEditorial)
        .filter((a) => a["status"] === status);
      return json(envelope({ items: all }, slug));
    }
    const attnDetail = rest.match(/^attention\/([^/]+)$/);
    if (attnDetail && method === "GET") {
      const key = decodeURIComponent(attnDetail[1] ?? "");
      const item = [...attentionLive, ...attentionEditorial]
        .find((a) => a["attention_key"] === key);
      if (!item) return json(errBody("NOT_FOUND", "no attention"), 404);
      const tk = String(item["task_key"]);
      return json(envelope({ ...item, task: {
        task_key: tk, title: item["title"], spec_key: "SPEC-001", rev: 2,
        artifact_uri: "artifact.tar", artifact_hash: LONG_HASH,
        depends_on: [], criteria: [
          { ac_key: "AC-001", kind: "SPEC", description: "Intent matches" },
          { ac_key: "AC-002", kind: "DETERMINISTIC", description: "Suite passes" },
        ], missing_gates: [], grant: null,
      }, attestations: [
        { ac_key: "AC-001", kind: "SPEC", status: "PASS", artifact_hash: LONG_HASH, voided_at: null, void_reason: null },
      ] }, slug));
    }
    if (rest === "specs" && method === "GET") {
      return json(envelope({ specs: [
        { spec_key: "SPEC-001", title: "Payments intent", rev: 2, state: "APPROVED" },
      ] }, slug));
    }
    const specDetail = rest.match(/^specs\/([^/]+)$/);
    if (specDetail && method === "GET") {
      return json(envelope({ spec_key: "SPEC-001", title: "Payments intent", rev: 2, state: "APPROVED",
        revisions: [{ rev: 1, state: "APPROVED" }, { rev: 2, state: "APPROVED" }],
        reqs: [
          { req_key: "REQ-001", title: "Checkout intent", content_hash: LONG_HASH, refs: [{ ref_key: "REF-001" }],
            criteria: [{ ac_key: "AC-001", kind: "SPEC", description: "Intent matches", threshold: null, borderline_min: null }] },
          { req_key: "REQ-002", title: "Payout report with a considerably longer title that wraps over several lines in the detail panel", content_hash: "b".repeat(64), refs: [], criteria: [] },
        ] }, slug));
    }
    if (rest === "refs" && method === "GET") {
      return json(envelope({ refs: [
        { ref_key: "REF-001", title: "PCI notes", version: "4.0", uri: "refs/pci.md", sha256: "f".repeat(64) },
      ] }, slug));
    }
    if (rest === "tasks" && method === "GET") {
      let all = isBill ? tasksBilling : [
        { task_key: "TASK-E01", title: "Editorial ready", state: "READY", risk: "LOW", spec_key: "SPEC-002", rev: 1 },
      ];
      const st = url.searchParams.get("state");
      if (st && !st.includes(",")) all = all.filter((t) => t["state"] === st);
      return json(envelope({ tasks: all }, slug));
    }
    const taskDetail = rest.match(/^tasks\/([^/]+)$/);
    if (taskDetail && method === "GET") {
      const tk = decodeURIComponent(taskDetail[1] ?? "");
      const t = [...tasksBilling, { task_key: "TASK-E01", title: "Editorial ready", state: "READY" }]
        .find((x) => x["task_key"] === tk);
      if (!t) return json(errBody("NOT_FOUND", "no task"), 404);
      if (tk === "TASK-202" && holdTask202 && taskGatePromise !== null) {
        await taskGatePromise;
      }
      return json(envelope({ ...t, depends_on: [], criteria: [], attestations: [
        { ac_key: "AC-001", kind: "SPEC", status: "PASS", artifact_hash: LONG_HASH, voided_at: null, void_reason: null },
      ], missing_gates: [], attention: null, grant: null }, slug));
    }
    if (rest === "grants" && method === "GET") {
      return json(envelope({ grants: [
        { grant_key: "GRT-001", task_key: "TASK-201", spec_key: "SPEC-001", rev: 2, mode: "AUTO",
          title: "Alpha ready task", artifact_uri: "artifact.tar", artifact_hash: LONG_HASH,
          prev_hash: "GENESIS", grant_hash: "c".repeat(64), attestation_ids: [], checks: ["AC-001"], override_reasons_json: null },
      ] }, slug));
    }
    if (rest === "events" && method === "GET") {
      return json(envelope({ events: [
        { event_id: "evt-1", type: "task.delivered", entity_key: "TASK-201", actor: "fixture", source: "fixture", payload: {}, created_at: "2026-12-19T09:00:00.000Z" },
      ] }, slug));
    }
    if (rest === "webhooks" && method === "GET") {
      return json(envelope({ webhooks: [
        { wh_key: "WHK-001", url: "https://hooks.example.test/x", events: ["task.delivered"], secret_ref: "env:SECRET_NAME", enabled: true, state: "ON" },
      ] }, slug));
    }
    if (rest === "webhooks/outbox" && method === "GET") {
      return json(envelope({ outbox: [
        { outbox_id: "ob-1", wh_key: "WHK-001", event_type: "task.delivered", status: "PENDING" },
      ] }, slug));
    }
    if (rest === "export/markdown" && method === "GET") {
      return json("# Deliver export\n", 200, "text/markdown");
    }
    return json(errBody("NOT_FOUND", "not found"), 404);
  });
}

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

async function box(page: Page, selector: string) {
  const b = await page.locator(selector).first().boundingBox();
  expect(b, `${selector} box`).not.toBeNull();
  return b as { x: number; y: number; width: number; height: number };
}
async function noHOverflow(page: Page): Promise<void> {
  const m = await page.evaluate(() => ({
    docScroll: document.documentElement.scrollWidth,
    docClient: document.documentElement.clientWidth,
    bodyScroll: document.body.scrollWidth,
    bodyClient: document.body.clientWidth,
  }));
  expect(m.docScroll, "document scrollWidth").toBeLessThanOrEqual(m.docClient);
  expect(m.bodyScroll, "body scrollWidth").toBeLessThanOrEqual(m.bodyClient);
}
async function nestedScrollers(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const bad: string[] = [];
    for (const el of Array.from(document.querySelectorAll("*"))) {
      const cs = getComputedStyle(el);
      if (cs.overflowY !== "auto" && cs.overflowY !== "scroll") continue;
      if (el.scrollHeight <= el.clientHeight + 1) continue;
      if (el.tagName === "DIALOG" || el.classList.contains("review-dialog")) continue;
      bad.push(`${el.tagName}.${String(el.className).slice(0, 40)}`);
    }
    return bad;
  });
}

test("AC-DLV-023 desktop 1280x800 rail, cap, gutters, 36:64 master/detail with first match shown (REQ-DLV-023)", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await openApp(page);
  await expect(page.getByRole("listitem")).toHaveCount(4, { timeout: 10_000 });

  // Rail: the five destinations in a 192px left rail, no bottom bar.
  const nav = await box(page, "#destinations");
  expect(nav.width).toBeGreaterThanOrEqual(190);
  expect(nav.width).toBeLessThanOrEqual(194);
  expect(nav.x).toBe(0);
  expect(nav.height).toBeGreaterThan(400);
  const links = page.locator("#destinations a");
  await expect(links).toHaveCount(5);
  const linkBoxes = await Promise.all([0, 1, 2, 3, 4].map(async (i) => {
    const b = await links.nth(i).boundingBox();
    expect(b).not.toBeNull();
    return b as { x: number; y: number; width: number; height: number };
  }));
  for (let i = 1; i < 5; i += 1) {
    expect(linkBoxes[i]!.y).toBeGreaterThan(linkBoxes[i - 1]!.y + 20);
  }
  for (const b of linkBoxes) {
    expect(b.x + b.width).toBeLessThanOrEqual(194);
    expect(b.height).toBeGreaterThanOrEqual(44);
  }

  // Gutters 24px and content cap 1240px (centred in the rail-offset area).
  const mainPad = await page.evaluate(() => {
    const cs = getComputedStyle(document.querySelector("main") as Element);
    const r = (document.querySelector("main") as Element).getBoundingClientRect();
    return { left: cs.paddingLeft, right: cs.paddingRight, x: r.x, width: r.width };
  });
  expect(mainPad.left).toBe("24px");
  expect(mainPad.right).toBe("24px");
  expect(mainPad.width).toBeLessThanOrEqual(1240);
  await page.setViewportSize({ width: 1600, height: 900 });
  await expect.poll(async () => {
    const r = await page.locator("main").first().boundingBox();
    return r ? r.width : 0;
  }).toBeLessThanOrEqual(1240);
  const capped = await page.evaluate(() => {
    const r = (document.querySelector("main") as Element).getBoundingClientRect();
    return { x: r.x, width: r.width, rightGap: window.innerWidth - (r.x + r.width), leftGap: r.x - 192 };
  });
  expect(capped.width).toBeLessThanOrEqual(1240);
  // Centred within the area right of the 192px rail: gaps agree.
  expect(Math.abs(capped.leftGap - capped.rightGap)).toBeLessThanOrEqual(2);
  await page.setViewportSize({ width: 1280, height: 800 });

  // Attention master:detail ~36:64, first match detail visible unclicked.
  await expect(page.getByTestId("decision-slip")).toBeVisible({ timeout: 10_000 });
  await expect(page.getByTestId("decision-slip")).toContainText("Checkout approval");
  await expect(page.getByTestId("decision-slip")).toContainText(LONG_HASH);
  const listBox = await box(page, "#rows");
  const slipBox = await box(page, "#decision-slip");
  expect(slipBox.x).toBeGreaterThan(listBox.x + listBox.width - 2);
  const share = listBox.width / (listBox.width + slipBox.width);
  // 36:64 of the split area; borders/gap shift it by <1pt, +-3pt is slack.
  expect(Math.abs(share - 0.36)).toBeLessThanOrEqual(0.03);
  const selected = page.locator('#rows button[data-attention-key="ATN-001"]');
  const selClass = await selected.getAttribute("class");
  expect(`${selClass ?? ""} ${await selected.getAttribute("aria-current") ?? ""}`)
    .toMatch(/is-selected|true/);

  // Tasks master:detail ~36:64, first task detail visible unclicked.
  await page.goto(`${server.base}/#/tasks`);
  await expect(page.locator(".tasks-detail")).toContainText("TASK-201", { timeout: 10_000 });
  await expect(page.locator(".tasks-detail")).toContainText("Alpha ready task");
  const masterBox = await box(page, ".tasks-master");
  const detailBox = await box(page, ".tasks-detail");
  expect(detailBox.x).toBeGreaterThan(masterBox.x + masterBox.width - 2);
  const tShare = masterBox.width / (masterBox.width + detailBox.width);
  expect(Math.abs(tShare - 0.36)).toBeLessThanOrEqual(0.03);
  // select-cell hit area folded-in fix: >=44x44 (REQ-DLV-023).
  const cell = await box(page, ".select-cell");
  expect(cell.width).toBeGreaterThanOrEqual(44);
  expect(cell.height).toBeGreaterThanOrEqual(44);

  // Independent cards align to start: spec requirement panels are not
  // stretched to equal height.
  await page.goto(`${server.base}/#/specs/SPEC-001`);
  await expect(page.locator("#specs-view")).toContainText("REQ-001", { timeout: 10_000 });
  const panels = page.locator("#specs-view .view-panel.inset");
  await expect(panels).toHaveCount(2);
  const p0 = await panels.nth(0).boundingBox();
  const p1 = await panels.nth(1).boundingBox();
  expect(p0 && p1).toBeTruthy();
  expect(Math.abs((p0 as { height: number }).height - (p1 as { height: number }).height)).toBeGreaterThan(4);

  // Exactly one vertical scroller: document scrolls, no nested pane.
  await page.goto(`${server.base}/#/attention`);
  await expect(page.getByTestId("decision-slip")).toBeVisible({ timeout: 10_000 });
  expect(await nestedScrollers(page)).toEqual([]);
  const doc = await page.evaluate(() => ({
    scrollHeight: document.documentElement.scrollHeight,
    clientHeight: document.documentElement.clientHeight,
  }));
  expect(doc.scrollHeight).toBeGreaterThan(doc.clientHeight);
  await noHOverflow(page);
});

test("AC-DLV-023 tablet 820x1180 gutters, two-column lists, full-page slip, no rail (REQ-DLV-023)", async ({ page }) => {
  await page.setViewportSize({ width: 820, height: 1180 });
  await openApp(page);
  await expect(page.getByRole("listitem")).toHaveCount(4, { timeout: 10_000 });

  const pad = await page.evaluate(() => getComputedStyle(document.querySelector("main") as Element).paddingLeft);
  expect(pad).toBe("20px");
  // No rail: destinations are the bottom bar spanning the viewport.
  const nav = await box(page, "#destinations");
  expect(nav.width).toBeGreaterThanOrEqual(818);
  expect(nav.y + nav.height).toBeGreaterThanOrEqual(1178);
  expect(nav.height).toBeLessThan(90);

  // Two-column attention list: first two rows share a line.
  const r0 = await page.getByRole("listitem").nth(0).boundingBox();
  const r1 = await page.getByRole("listitem").nth(1).boundingBox();
  expect(r0 && r1).toBeTruthy();
  expect(Math.abs((r0 as { y: number }).y - (r1 as { y: number }).y)).toBeLessThanOrEqual(2);
  expect((r1 as { x: number }).x).toBeGreaterThan((r0 as { x: number }).x + 100);
  expect(Math.abs((r0 as { width: number }).width - (r1 as { width: number }).width)).toBeLessThanOrEqual(30);
  // Cards align to start, not equal height: measured geometry, not
  // a computed-style echo. Row 3 carries the long unbroken title and
  // must be taller than its short neighbour in the same grid line
  // without stretching it.
  const alignItems = await page.evaluate(() =>
    getComputedStyle(document.querySelector("#rows") as Element).alignItems);
  expect(alignItems).toBe("start");
  const longRow = await page.getByRole("listitem").nth(2).boundingBox();
  const shortRow = await page.getByRole("listitem").nth(3).boundingBox();
  expect(longRow && shortRow).toBeTruthy();
  expect(Math.abs((longRow as { y: number }).y - (shortRow as { y: number }).y)).toBeLessThanOrEqual(2);
  expect((longRow as { height: number }).height - (shortRow as { height: number }).height).toBeGreaterThan(4);

  // Filter, then select: full-page slip (no side panel), Back returns
  // to the filtered list.
  await page.getByRole("button", { name: /search and filter/i }).click();
  await page.getByLabel(/search attention/i).fill("Beta");
  await expect(page.getByRole("listitem")).toHaveCount(1);
  await page.getByRole("listitem").first().getByRole("button").click();
  await expect(page.getByTestId("decision-slip")).toBeVisible({ timeout: 10_000 });
  const slip = await box(page, "#decision-slip");
  const mainBox = await box(page, "main");
  expect(slip.width).toBeGreaterThan((mainBox.width - 40) * 0.9);
  expect(Math.abs(slip.x - (mainBox.x + 20))).toBeLessThanOrEqual(2);
  await expect(page.getByRole("listitem")).toHaveCount(0);
  await page.getByRole("button", { name: /^back$/i }).click();
  await expect(page.getByRole("listitem")).toHaveCount(1);
  await expect(page.getByRole("listitem").first()).toContainText("Beta export review");

  // Tasks: two-column list at tablet too.
  await page.goto(`${server.base}/#/tasks`);
  await expect(page.locator("#tasks-view")).toContainText("TASK-201", { timeout: 10_000 });
  await expect(page.locator(".tasks-detail")).toHaveCount(0);
  const t0 = await page.locator("#tasks-view .view-list > li").nth(0).boundingBox();
  const t1 = await page.locator("#tasks-view .view-list > li").nth(1).boundingBox();
  expect(t0 && t1).toBeTruthy();
  expect(Math.abs((t0 as { y: number }).y - (t1 as { y: number }).y)).toBeLessThanOrEqual(2);
  expect((t1 as { x: number }).x).toBeGreaterThan((t0 as { x: number }).x + 100);
  // Selecting a task opens a full-page detail, not a side panel.
  await page.locator("#tasks-view .view-list > li").nth(1).getByRole("button").click();
  await expect(page.locator("#tasks-view")).toContainText("TASK-202", { timeout: 10_000 });
  await expect(page.locator("#tasks-view .view-list")).toHaveCount(0);
  await page.getByRole("button", { name: /back to tasks/i }).click();
  await expect(page.locator("#tasks-view .view-list")).toBeVisible({ timeout: 10_000 });
  await noHOverflow(page);
  expect(await nestedScrollers(page)).toEqual([]);
});

test("AC-DLV-023 exact boundaries 767/768 and 1023/1024 (REQ-DLV-023)", async ({ page }) => {
  await page.setViewportSize({ width: 767, height: 900 });
  await openApp(page);
  await expect(page.getByRole("listitem")).toHaveCount(4, { timeout: 10_000 });
  const state = async () => page.evaluate(() => {
    const nav = document.querySelector("#destinations") as Element;
    const r = nav.getBoundingClientRect();
    const cs = getComputedStyle(document.querySelector("main") as Element);
    return { navWidth: r.width, navHeight: r.height, navBottom: r.bottom,
      pad: cs.paddingLeft, vw: window.innerWidth };
  });
  let s = await state();
  expect(s.pad).toBe("16px");
  expect(s.navWidth).toBeLessThanOrEqual(767);
  expect(s.navHeight).toBeLessThan(90); // bottom bar, one column
  const rowYs = await Promise.all([0, 1].map(async (i) => {
    const b = await page.getByRole("listitem").nth(i).boundingBox();
    return (b as { y: number }).y;
  }));
  expect(Math.abs(rowYs[0]! - rowYs[1]!)).toBeGreaterThan(20); // single column

  await page.setViewportSize({ width: 768, height: 1024 });
  s = await state();
  expect(s.pad).toBe("20px");
  expect(s.navWidth).toBeGreaterThanOrEqual(766); // still bottom bar
  expect(s.navHeight).toBeLessThan(90);

  await page.setViewportSize({ width: 1023, height: 900 });
  s = await state();
  expect(s.pad).toBe("20px");
  expect(s.navWidth).toBeGreaterThanOrEqual(1021);

  await page.setViewportSize({ width: 1024, height: 900 });
  await expect.poll(async () => (await state()).pad).toBe("24px");
  s = await state();
  expect(s.navWidth).toBeGreaterThanOrEqual(190);
  expect(s.navWidth).toBeLessThanOrEqual(194);
  expect(s.navHeight).toBeGreaterThan(400); // rail, not bottom bar
});

test("AC-DLV-023 long hashes and titles wrap without clipping; badges not clipped (REQ-DLV-023)", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await openApp(page);
  for (const vp of [{ width: 1280, height: 800 }, { width: 820, height: 1180 }, { width: 390, height: 844 }]) {
    await page.setViewportSize(vp);
    await page.goto(`${server.base}/#/attention/ATN-003`);
    await expect(page.getByTestId("decision-slip")).toBeVisible({ timeout: 10_000 });
    await expect(page.getByTestId("decision-slip")).toContainText(LONG_TITLE);
    await expect(page.getByTestId("decision-slip")).toContainText(LONG_HASH);
    await noHOverflow(page);
    const clipped = await page.evaluate(() => {
      const bad: string[] = [];
      for (const el of Array.from(document.querySelectorAll(
        "#decision-slip *, main .view-panel *, main li",
      ))) {
        const e = el as HTMLElement;
        if (e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).overflowX !== "visible") {
          bad.push(`${e.tagName}.${String(e.className).slice(0, 30)}`);
        }
        if (e.scrollWidth > e.clientWidth + 1 && e.clientWidth > 0 &&
            getComputedStyle(e).whiteSpace === "nowrap") {
          bad.push(`nowrap ${e.tagName}.${String(e.className).slice(0, 30)}`);
        }
      }
      return bad;
    });
    expect(clipped).toEqual([]);
    const chip = page.locator(".chip").first();
    if (await chip.count() > 0) {
      const cb = await chip.boundingBox();
      expect(cb).not.toBeNull();
      expect((cb as { x: number }).x).toBeGreaterThanOrEqual(0);
      expect((cb as { x: number; width: number }).x + (cb as { width: number }).width)
        .toBeLessThanOrEqual(vp.width);
    }
  }
  // Specs badges at desktop and tablet.
  await page.setViewportSize({ width: 820, height: 1180 });
  await page.goto(`${server.base}/#/specs/SPEC-001`);
  await expect(page.locator(".chip").first()).toBeVisible({ timeout: 10_000 });
  await noHOverflow(page);
});

test("AC-DLV-023 selected detail and focus preserved across live SSE refresh on desktop (REQ-DLV-023)", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await openApp(page);
  await expect(page.getByTestId("decision-slip")).toBeVisible({ timeout: 10_000 });
  const second = page.locator('#rows button[data-attention-key="ATN-002"]');
  await second.click();
  await expect(page.getByTestId("decision-slip")).toContainText("Beta export review", { timeout: 10_000 });
  await page.locator('#rows button[data-attention-key="ATN-002"]').focus();
  server.sse.push({ event_id: "evt-layout-1", project: "billing", type: "attention.updated",
    entity_key: "TASK-102", actor: "fixture", source: "fixture",
    payload: { task_key: "TASK-102" }, created_at: "2026-12-19T10:00:00.000Z" });
  await expect(page.getByTestId("decision-slip")).toContainText("Beta export review", { timeout: 15_000 });
  const focusKey = await page.evaluate(() => {
    const a = document.activeElement as HTMLElement | null;
    return a?.dataset?.["attentionKey"] ?? a?.tagName ?? "";
  });
  expect(focusKey).toBe("ATN-002");
  const selClass = await page.locator('#rows button[data-attention-key="ATN-002"]').getAttribute("class");
  expect(selClass ?? "").toContain("is-selected");
});

test("AC-DLV-023 Specs Ledger Pulse fit at 1280 and 820 without horizontal scroll (REQ-DLV-023)", async ({ page }) => {
  await openApp(page);
  for (const vp of [{ width: 1280, height: 800 }, { width: 820, height: 1180 }]) {
    await page.setViewportSize(vp);
    for (const dest of ["specs", "ledger", "pulse"]) {
      await page.goto(`${server.base}/#/${dest}`);
      await expect(page.getByRole("heading", { name: new RegExp(dest, "i"), level: 1 }))
        .toBeVisible({ timeout: 10_000 });
      await page.waitForTimeout(300);
      await noHOverflow(page);
      expect(await nestedScrollers(page)).toEqual([]);
    }
  }
});

test("AC-DLV-023 project switch returns to Attention and keeps history isolated on desktop (REQ-DLV-023)", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await openApp(page);
  await expect(page.getByTestId("decision-slip")).toBeVisible({ timeout: 10_000 });
  await page.getByRole("button", { name: /billing/i }).first().click();
  await page.getByTestId("project-switcher-panel")
    .getByRole("button", { name: /editorial/i }).click();
  await expect(page.getByText(/signed out/i).first()).toBeVisible({ timeout: 10_000 });
  await signIn(page);
  await expect(page.getByRole("heading", { name: "Attention", level: 1 })).toBeVisible({ timeout: 10_000 });
  await expect(page.getByRole("listitem")).toHaveCount(1);
  await expect(page.locator("#rows")).toContainText("Editorial legal review");
  await expect(page.locator("#rows")).not.toContainText("Checkout approval");
  expect(page.url()).toContain("#/attention");
});

test("AC-DLV-023 mobile regression 390x844 bottom bar, no rail, single column (REQ-DLV-023)", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openApp(page);
  await expect(page.getByRole("listitem")).toHaveCount(4, { timeout: 10_000 });
  const nav = await box(page, "#destinations");
  expect(nav.width).toBeGreaterThanOrEqual(388);
  expect(nav.y + nav.height).toBeGreaterThanOrEqual(842);
  expect(nav.height).toBeLessThan(90);
  await expect(page.locator(".tasks-detail")).toHaveCount(0);
  const y0 = await page.getByRole("listitem").nth(0).boundingBox();
  const y1 = await page.getByRole("listitem").nth(1).boundingBox();
  expect(Math.abs((y0 as { y: number }).y - (y1 as { y: number }).y)).toBeGreaterThan(20);
  await page.getByRole("listitem").first().getByRole("button").click();
  await expect(page.getByTestId("decision-slip")).toBeVisible({ timeout: 10_000 });
  await page.getByRole("button", { name: /^back$/i }).click();
  await expect(page.getByRole("listitem")).toHaveCount(4);
  await noHOverflow(page);
});

test("AC-DLV-023 desktop Back on the auto-selected first match hides the slip (REQ-DLV-023)", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await openApp(page); // lands on #/attention: first match auto-selected, URL unchanged
  await expect(page.getByTestId("decision-slip")).toBeVisible({ timeout: 10_000 });
  await expect(page.getByTestId("decision-slip")).toContainText("Checkout approval");
  expect(page.url()).toContain("#/attention");
  expect(page.url()).not.toContain("ATN-001");
  await page.locator("#back-button").click();
  await expect(page.getByTestId("decision-slip")).toBeHidden({ timeout: 10_000 });
  await expect(page.getByRole("listitem")).toHaveCount(4);
  // Selection marks cleared on Back (round-2 item 3).
  await expect(page.locator('#rows button.is-selected')).toHaveCount(0);
  await expect(page.locator('#rows button[aria-current]')).toHaveCount(0);
  // Picking a row afterwards shows that row's slip again.
  await page.locator('#rows button[data-attention-key="ATN-002"]').click();
  await expect(page.getByTestId("decision-slip")).toContainText("Beta export review", { timeout: 10_000 });

  // Tasks equivalent: auto-selected first task, Back hides the pane.
  await page.goto(`${server.base}/#/tasks`);
  await expect(page.locator(".tasks-detail")).toContainText("TASK-201", { timeout: 10_000 });
  await page.locator(".tasks-detail").getByRole("button", { name: /back to tasks/i }).click();
  await expect(page.locator(".tasks-detail")).toBeHidden({ timeout: 10_000 });
  await expect(page.locator(".master-detail")).toHaveClass(/is-single/);
  // Wait until the rebuilt rows actually exist: is-single/hidden
  // are set on creation, before the async list rebuild lands.
  await expect(page.locator("#tasks-view .view-row")).toHaveCount(4, { timeout: 10_000 });
  await expect(page.locator("#tasks-view .view-row.is-selected")).toHaveCount(0);
  await expect(page.locator("#tasks-view .view-row[aria-current]")).toHaveCount(0);
  await page.locator('#tasks-view button[data-task-key="TASK-202"]').click();
  await expect(page.locator(".tasks-detail")).toContainText("TASK-202", { timeout: 10_000 });
});

test("AC-DLV-023 desktop zero-match filters hide the detail pane; clearing restores first match (REQ-DLV-023)", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await openApp(page);
  await expect(page.getByTestId("decision-slip")).toBeVisible({ timeout: 10_000 });

  // Attention audit: zero matches -> no slip, no split; clear -> back.
  await page.getByRole("button", { name: /search and filter/i }).click();
  await page.getByLabel(/search attention/i).fill("zzz-no-match");
  await expect(page.getByTestId("decision-slip")).toBeHidden({ timeout: 10_000 });
  await expect(page.locator("main")).not.toHaveClass(/layout-split/);
  await expect(page.locator("#empty-state")).toContainText(/No matches/);
  await page.getByLabel(/search attention/i).fill("");
  await expect(page.getByTestId("decision-slip")).toBeVisible({ timeout: 10_000 });
  await expect(page.getByTestId("decision-slip")).toContainText("Checkout approval");

  // Tasks: zero matches hides the stale detail and collapses split.
  await page.goto(`${server.base}/#/tasks`);
  await expect(page.locator(".tasks-detail")).toContainText("TASK-201", { timeout: 10_000 });
  await page.getByLabel(/search tasks/i).fill("zzz-no-match");
  await expect(page.locator("#tasks-view")).toContainText("No tasks match.", { timeout: 10_000 });
  await expect(page.locator(".tasks-detail")).toBeHidden({ timeout: 10_000 });
  await expect(page.locator(".master-detail")).toHaveClass(/is-single/);
  await expect(page.locator("#tasks-view .view-row.is-selected")).toHaveCount(0);
  // A filtered-out previously shown task switches to the new first match.
  await page.getByLabel(/search tasks/i).fill("Beta");
  await expect(page.locator(".tasks-detail")).toContainText("TASK-202", { timeout: 10_000 });
  await expect(page.locator(".tasks-detail")).not.toContainText("Alpha ready task");
  // Clearing the filter restores the first match's detail.
  await page.getByLabel(/search tasks/i).fill("");
  await expect(page.locator(".tasks-detail")).toContainText("TASK-201", { timeout: 10_000 });
  await expect(page.locator(".master-detail")).not.toHaveClass(/is-single/);
});

test("AC-DLV-023 sticky suppression clears on row pick, filter change and project switch (REQ-DLV-023)", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await openApp(page);
  await expect(page.getByTestId("decision-slip")).toBeVisible({ timeout: 10_000 });
  await page.locator("#back-button").click();
  await expect(page.getByTestId("decision-slip")).toBeHidden({ timeout: 10_000 });
  // Row pick clears suppression: explicit slip shows...
  await page.locator('#rows button[data-attention-key="ATN-002"]').click();
  await expect(page.getByTestId("decision-slip")).toContainText("Beta export review", { timeout: 10_000 });
  // ...and returning to the bare list auto-selects the first match again.
  await page.goto(`${server.base}/#/attention`);
  await expect(page.getByTestId("decision-slip")).toContainText("Checkout approval", { timeout: 10_000 });
  // Filter change after the pick auto-selects the first match again.
  await page.getByRole("button", { name: /search and filter/i }).click();
  await page.getByLabel(/search attention/i).fill("Beta");
  await expect(page.getByTestId("decision-slip")).toContainText("Beta export review", { timeout: 10_000 });
  await page.getByLabel(/search attention/i).fill("");
  await expect(page.getByTestId("decision-slip")).toContainText("Checkout approval", { timeout: 10_000 });

  // Project switch after Back (reset clears suppression): the new
  // project's first match auto-selects.
  await page.locator("#back-button").click();
  await expect(page.getByTestId("decision-slip")).toBeHidden({ timeout: 10_000 });
  await page.getByRole("button", { name: /billing/i }).first().click();
  await page.getByTestId("project-switcher-panel").getByRole("button", { name: /editorial/i }).click();
  await expect(page.getByText(/signed out/i).first()).toBeVisible({ timeout: 10_000 });
  await signIn(page);
  await expect(page.getByTestId("decision-slip")).toContainText("Editorial legal review", { timeout: 10_000 });

  // Tasks equivalent: Back, pick a row, filter to another first match.
  await page.getByRole("button", { name: /editorial/i }).first().click();
  await page.getByTestId("project-switcher-panel").getByRole("button", { name: /billing/i }).click();
  await expect(page.getByText(/signed out/i).first()).toBeVisible({ timeout: 10_000 });
  await signIn(page);
  await page.goto(`${server.base}/#/tasks`);
  await expect(page.locator(".tasks-detail")).toContainText("TASK-201", { timeout: 10_000 });
  await page.locator(".tasks-detail").getByRole("button", { name: /back to tasks/i }).click();
  await expect(page.locator(".tasks-detail")).toBeHidden({ timeout: 10_000 });
  await page.locator('#tasks-view button[data-task-key="TASK-202"]').click();
  await expect(page.locator(".tasks-detail")).toContainText("TASK-202", { timeout: 10_000 });
  await page.goto(`${server.base}/#/tasks`);
  await expect(page.locator(".tasks-detail")).toContainText("TASK-201", { timeout: 10_000 });
  await page.getByLabel(/search tasks/i).fill("Beta");
  await expect(page.locator(".tasks-detail")).toContainText("TASK-202", { timeout: 10_000 });
});

test("AC-DLV-023 resize across 1024 re-renders master/detail mode (REQ-DLV-023)", async ({ page }) => {
  await page.setViewportSize({ width: 1023, height: 900 });
  await openApp(page);
  await expect(page.getByRole("listitem")).toHaveCount(4, { timeout: 10_000 });
  await expect(page.getByTestId("decision-slip")).toBeHidden();
  await page.setViewportSize({ width: 1024, height: 900 });
  await expect(page.getByTestId("decision-slip")).toBeVisible({ timeout: 10_000 });
  await expect(page.getByTestId("decision-slip")).toContainText("Checkout approval");
  await expect(page.locator("main")).toHaveClass(/layout-split/);
  await page.setViewportSize({ width: 1023, height: 900 });
  await expect(page.getByTestId("decision-slip")).toBeHidden({ timeout: 10_000 });
  await expect(page.locator("main")).not.toHaveClass(/layout-split/);
  await expect(page.getByRole("listitem")).toHaveCount(4);

  // Tasks: detail pane appears/disappears with the same crossing.
  await page.goto(`${server.base}/#/tasks`);
  await expect(page.locator(".tasks-detail")).toHaveCount(0, { timeout: 10_000 });
  await page.setViewportSize({ width: 1024, height: 900 });
  await expect(page.locator(".tasks-detail")).toContainText("TASK-201", { timeout: 10_000 });
  await page.setViewportSize({ width: 1023, height: 900 });
  await expect(page.locator(".tasks-detail")).toHaveCount(0, { timeout: 10_000 });
});

test("AC-DLV-023 resize 700->1100 issues exactly one list and one slip fetch (REQ-DLV-023)", async ({ page }) => {
  await page.setViewportSize({ width: 700, height: 900 });
  await openApp(page);
  await expect(page.getByRole("listitem")).toHaveCount(4, { timeout: 10_000 });
  await page.waitForTimeout(400);
  apiLog.length = 0;
  await page.setViewportSize({ width: 1100, height: 900 });
  await expect(page.getByTestId("decision-slip")).toBeVisible({ timeout: 10_000 });
  await page.waitForTimeout(600);
  const listFetches = apiLog.filter((p) => p.endsWith("/attention")).length;
  const slipFetches = apiLog.filter((p) => p.endsWith("/attention/ATN-001")).length;
  expect(slipFetches, `slip fetches in ${JSON.stringify(apiLog)}`).toBe(1);
  expect(listFetches, `list fetches in ${JSON.stringify(apiLog)}`).toBe(1);
  await expect(page.locator("main")).toHaveClass(/layout-split/);
});

function pushSse(entityKey: string, id: string): void {
  server.sse.push({ event_id: id, project: "billing", type: "attention.updated",
    entity_key: entityKey, actor: "fixture", source: "fixture",
    payload: { task_key: entityKey }, created_at: "2026-12-19T10:00:00.000Z" });
}

test("AC-DLV-023 desktop SSE refresh emptying queue or filter hides stale slip (REQ-DLV-023)", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await openApp(page);
  await expect(page.getByTestId("decision-slip")).toContainText("Checkout approval", { timeout: 10_000 });

  // (a) SSE refresh returns an empty queue: no stale slip beside it.
  attentionLive = [];
  pushSse("TASK-101", "evt-r2-empty-1");
  await expect(page.locator("#empty-state")).toContainText(/All caught up/, { timeout: 15_000 });
  await expect(page.getByTestId("decision-slip")).toBeHidden({ timeout: 10_000 });
  await expect(page.locator("main")).not.toHaveClass(/layout-split/);

  // Queue returns via SSE: first match auto-selected again.
  attentionLive = [...attentionBilling];
  pushSse("TASK-101", "evt-r2-empty-2");
  await expect(page.getByTestId("decision-slip")).toContainText("Checkout approval", { timeout: 15_000 });
  await expect(page.locator("main")).toHaveClass(/layout-split/);

  // (b) Filter active, SSE removes the only match: slip hides.
  await page.getByRole("button", { name: /search and filter/i }).click();
  await page.getByLabel(/search attention/i).fill("Beta");
  await expect(page.getByTestId("decision-slip")).toContainText("Beta export review", { timeout: 10_000 });
  attentionLive = attentionBilling.filter((a) => a["attention_key"] !== "ATN-002");
  pushSse("TASK-102", "evt-r2-filter-1");
  await expect(page.locator("#empty-state")).toContainText(/No matches/, { timeout: 15_000 });
  await expect(page.getByTestId("decision-slip")).toBeHidden({ timeout: 10_000 });
  await expect(page.locator("main")).not.toHaveClass(/layout-split/);

  // A new matching item appears via SSE: auto-selected again.
  attentionLive = [...attentionLive, {
    attention_key: "ATN-009", task_key: "TASK-109", title: "Beta returns",
    status: "OPEN", reasons: [{ code: "GATE_FAILED", ac_key: "AC-002", detail: "Check failed" }],
  }];
  pushSse("TASK-109", "evt-r2-filter-2");
  await expect(page.getByTestId("decision-slip")).toContainText("Beta returns", { timeout: 15_000 });
  await expect(page.locator("main")).toHaveClass(/layout-split/);
});

test("AC-DLV-023 desktop explicit slip whose item disappears hides stale pane (REQ-DLV-023)", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await openApp(page);
  await page.goto(`${server.base}/#/attention/ATN-002`);
  await expect(page.getByTestId("decision-slip")).toContainText("Beta export review", { timeout: 10_000 });
  attentionLive = attentionBilling.filter((a) => a["attention_key"] !== "ATN-002");
  pushSse("TASK-102", "evt-r2-explicit-1");
  await expect(page.getByTestId("decision-slip")).toBeHidden({ timeout: 15_000 });
  await expect(page.locator("main")).not.toHaveClass(/layout-split/);
  await expect(page.locator("#load-error")).toBeVisible();
  await expect(page.getByRole("listitem")).toHaveCount(3);
});

test("AC-DLV-023 tasks stale silent detail response does not hide newer pane (REQ-DLV-023)", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await openApp(page);
  await page.goto(`${server.base}/#/tasks`);
  await expect(page.locator(".tasks-detail")).toContainText("TASK-201", { timeout: 10_000 });

  // Hold TASK-202's detail response, request it via a silent filter
  // auto-select, then quickly request TASK-203 the same way.
  // The observer catches even a transient hide of the pane (which
  // a later success would mask in a final-state assertion).
  await page.evaluate(() => {
    const el = document.querySelector(".tasks-detail") as HTMLElement;
    const w = window as unknown as { __hideLog?: number[] };
    w.__hideLog = [];
    new MutationObserver(() => {
      if (el.hidden) w.__hideLog?.push(Date.now());
    }).observe(el, { attributes: true, attributeFilter: ["hidden"] });
  });
  hold202Detail();
  const before202 = apiLog.filter((p) => p.endsWith("/tasks/TASK-202")).length;
  await page.getByLabel(/search tasks/i).fill("Beta");
  await expect.poll(() =>
    apiLog.filter((p) => p.endsWith("/tasks/TASK-202")).length,
  ).toBeGreaterThan(before202);
  await page.getByLabel(/search tasks/i).fill("Gamma");
  await expect(page.locator(".tasks-detail")).toContainText("TASK-203", { timeout: 10_000 });
  await expect(page.locator(".tasks-detail")).toContainText("Gamma ready task");
  // Synchronise on the success branch itself: the is-selected mark
  // is applied only there, proving the newer call fully landed
  // before the stale response is released.
  await expect(page.locator('#tasks-view .view-row.is-selected[data-task-key="TASK-203"]'))
    .toHaveCount(1, { timeout: 10_000 });

  // Release the stale response: newer pane must stay, unhidden,
  // with no transient hide either (MutationObserver record).
  release202Detail();
  await page.waitForTimeout(600);
  const hideLog = await page.evaluate(() =>
    (window as unknown as { __hideLog?: number[] }).__hideLog ?? []);
  expect(hideLog, "transient hides of the detail pane").toEqual([]);
  await expect(page.locator(".tasks-detail")).toBeVisible();
  await expect(page.locator(".tasks-detail")).toContainText("TASK-203");
  await expect(page.locator(".tasks-detail")).not.toContainText("Beta ready task");
  await expect(page.locator(".master-detail")).not.toHaveClass(/is-single/);
});
