// TASK-034 accessibility acceptance (REQ-DLV-026 / AC-DLV-026, design
// 08 §3 item 5 and 04 §5): axe over all five views plus EXPLICIT
// composited contrast (text >= 4.5:1, UI/focus >= 3:1 from real
// rendered colours over actual backgrounds, in-flight states
// included), 44x44 targets on the touch viewport, keyboard-only
// operation incl. the decision confirmation, focus trap/restore,
// Escape/cancel, 200% zoom reflow, reduced motion, words-plus-colour
// (never colour alone) and no shortcut approval. The HUMAN sign-off
// for AC-DLV-026 is ui/tests/walkthrough.md; this file never claims
// it. Fixtures mirror decisions.spec.ts (serve-helper static dist +
// page.route backend held only here).
import { expect, test, type Page } from "@playwright/test";
import { createRequire } from "node:module";
import { startDistServer } from "./serve-helper.mjs";

const requireCjs = createRequire(import.meta.url);
const AXE_PATH = requireCjs.resolve("axe-core");
const TOKEN = "accessibility-e2e-token-0000";
const HASH_A = "a".repeat(64);
const HASH_B = "b".repeat(64);
const HASH_C = "c".repeat(64);
const HASH_D = "d".repeat(64);
type Rec = Record<string, unknown>;
interface WriteRec { method: string; path: string; body: Rec }

function freshDb() {
  const criteria = [
    { ac_key: "AC-001", kind: "SPEC", description: "Intent matches spec", threshold: null, borderline_min: null },
    { ac_key: "AC-002", kind: "DETERMINISTIC", description: "Checkout suite passes", threshold: null, borderline_min: null },
    { ac_key: "AC-003", kind: "HUMAN", description: "Legal sign-off", threshold: null, borderline_min: null },
    { ac_key: "AC-004", kind: "EVAL", description: "Tone score", threshold: 80, borderline_min: 70 },
  ];
  const pass = (ac_key: string, kind: string, extra: Rec = {}): Rec =>
    ({ ac_key, kind, status: "PASS", artifact_hash: HASH_A, voided_at: null, void_reason: null, ...extra });
  return {
    attention: [
      { attention_key: "ATN-001", task_key: "TASK-101", title: "Checkout approval", status: "OPEN",
        reasons: [{ code: "HUMAN_CRITERION", ac_key: "AC-003", detail: "Legal sign-off required" }] },
      { attention_key: "ATN-002", task_key: "TASK-102", title: "Export evidence check", status: "OPEN",
        reasons: [{ code: "GATE_FAILED", ac_key: "AC-002", detail: "AC-002 deterministic check failed" },
                  { code: "EVAL_BORDERLINE", ac_key: "AC-004", detail: "Tone score 74 within band" }] },
      { attention_key: "ATN-003", task_key: "TASK-103", title: "Checkout after spec change", status: "OPEN",
        reasons: [{ code: "SPEC_DRIFT", ac_key: "AC-001", detail: "Pinned rev 2 superseded by rev 3" }] },
    ] as Rec[],
    tasks: [
      { task_key: "TASK-101", title: "Checkout approval", state: "NEEDS_ATTENTION", risk: "LOW", spec_key: "SPEC-001", rev: 2, artifact_uri: "artifact-101.tar", artifact_hash: HASH_A },
      { task_key: "TASK-201", title: "Alpha ready task", state: "READY", risk: "LOW", spec_key: "SPEC-001", rev: 2, artifact_uri: null, artifact_hash: null },
      { task_key: "TASK-202", title: "Beta blocked task", state: "READY", risk: "MEDIUM", spec_key: "SPEC-001", rev: 2, artifact_uri: null, artifact_hash: null },
      { task_key: "TASK-205", title: "Epsilon delivered task", state: "DELIVERED", risk: "LOW", spec_key: "SPEC-001", rev: 2, artifact_uri: "artifact-205.tar", artifact_hash: HASH_C },
    ] as Rec[],
    attestations101: [pass("AC-001", "SPEC"), pass("AC-002", "DETERMINISTIC"), pass("AC-003", "HUMAN"), pass("AC-004", "EVAL", { score: 91 })],
    criteria,
    specRevs: {
      "2": { rev: 2, state: "APPROVED", reqs: [
        { req_key: "REQ-001", title: "Checkout intent", content_hash: "h-req1-v2", refs: [{ ref_key: "REF-001" }], criteria: criteria.slice(0, 2) },
        { req_key: "REQ-002", title: "Payout report", content_hash: "h-req2-v2", refs: [], criteria: [criteria[3]] },
      ] },
      "3": { rev: 3, state: "APPROVED", reqs: [
        { req_key: "REQ-001", title: "Checkout intent", content_hash: "h-req1-v3", refs: [{ ref_key: "REF-001" }],
          criteria: [criteria[0], { ac_key: "AC-005", kind: "DETERMINISTIC", description: "Idempotency suite passes", threshold: null, borderline_min: null }] },
      ] },
    } as Record<string, Rec>,
    refs: [
      { ref_key: "REF-001", title: "PCI DSS v4 notes", version: "4.0", uri: "refs/pci.md", sha256: "f".repeat(64), text_excerpt: "Cardholder data must be encrypted in transit and at rest." },
    ] as Rec[],
    grants: [
      { grant_key: "GRT-001", task_key: "TASK-205", spec_key: "SPEC-001", rev: 2, mode: "AUTO", title: "Epsilon delivered task",
        artifact_uri: "artifact-205.tar", artifact_hash: HASH_C, prev_hash: "GENESIS", grant_hash: "1".repeat(64),
        attestation_ids: ["att-205-1"], checks: ["AC-001"], override_reasons_json: null },
    ] as Rec[],
    events: [
      { event_id: "evt-0001", type: "attention.opened", entity_key: "TASK-101", actor: "system", source: "system", payload: {}, created_at: "2026-12-19T09:00:00.000Z" },
      { event_id: "evt-0002", type: "task.delivered", entity_key: "TASK-205", actor: "system", source: "system", payload: {}, created_at: "2026-12-19T09:05:00.000Z" },
    ] as Rec[],
    webhooks: [
      { wh_key: "WHK-001", url: "https://hooks.example.test/deliver", events: ["task.delivered"], secret_ref: "env:DELIVER_WEBHOOK_SECRET", secret: "whsec-canary", resolved_secret: "whsec-canary", enabled: true, state: "ON" },
    ] as Rec[],
    outbox: [
      { outbox_id: "ob-1", wh_key: "WHK-001", event_type: "task.delivered", status: "PENDING" },
      { outbox_id: "ob-2", wh_key: "WHK-001", event_type: "task.delivered", status: "DEAD" },
    ] as Rec[],
    writes: [] as WriteRec[],
    holdResolve: false,
    releaseResolve: null as (() => void) | null,
  };
}
let db = freshDb();
let server: Awaited<ReturnType<typeof startDistServer>>;
test.beforeAll(async () => { server = await startDistServer(); });
test.afterAll(async () => { await server.close(); });
test.beforeEach(() => {
  db = freshDb();
  server.sse.setMode("ok");
  server.sse.drop();
});

function envelope(data: unknown, project: string | null = "billing"): string {
  return JSON.stringify({ ok: true, data, meta: { project, next_cursor: null } });
}
function errBody(code: string, message: string): string {
  return JSON.stringify({ ok: false, error: { code, message, details: {} } });
}
async function installFixtures(page: Page): Promise<void> {
  await page.route(/\/api\/v1\/(?!events(?:\?|$))/, async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname;
    const method = request.method();
    const json = (body: string, status = 200, ct = "application/json") =>
      route.fulfill({ status, contentType: ct, body });
    if (request.headers()["authorization"] !== `Bearer ${TOKEN}` && !(method === "GET" && path === "/api/v1/health")) {
      return json(errBody("UNAUTHORIZED", "unauthorized"), 401);
    }
    let body: Rec = {};
    if (method !== "GET") {
      try { body = JSON.parse(request.postData() ?? "{}") as Rec; } catch { body = {}; }
      db.writes.push({ method, path, body });
    }
    if (path === "/api/v1/health") return json(JSON.stringify({ ok: true, data: { ok: true }, meta: { project: null, next_cursor: null } }));
    if (path === "/api/v1/doctor") return json(envelope({ schema_version: 1, quick_check: "ok", grant_chain_ok: true, wal: { mode: "wal" }, outbox: { pending: 2, dead: 1 } }, null));
    if (path === "/api/v1/projects") {
      return json(envelope({ projects: [
        { id: "01J00000000000000000000001", slug: "billing", name: "Payments", stats: { open_attention: 3, by_state: { READY: 2, DELIVERED: 1, NEEDS_ATTENTION: 3 } } },
        { id: "01J00000000000000000000002", slug: "editorial", name: "Publishing", stats: { open_attention: 0, by_state: {} } },
      ] }, null));
    }
    const proj = path.match(/^\/api\/v1\/projects\/([^/]+)$/);
    if (proj) return json(envelope({ slug: proj[1], name: "Payments", stats: { open_attention: 3, by_state: { READY: 2 } } }, proj[1] ?? "billing"));
    const base = path.match(/^\/api\/v1\/projects\/([^/]+)\/(.+)$/);
    if (!base) return json(errBody("NOT_FOUND", "not found"), 404);
    const rest = base[2] ?? "";
    const slug = decodeURIComponent(base[1] ?? "billing");
    if (rest === "attention" && method === "GET") {
      const status = url.searchParams.get("status") ?? "OPEN";
      return json(envelope({ items: db.attention.filter((a) => a["status"] === status) }, slug));
    }
    const attnDetail = rest.match(/^attention\/([^/]+)$/);
    if (attnDetail && method === "GET") {
      const item = db.attention.find((a) => a["attention_key"] === decodeURIComponent(attnDetail[1] ?? ""));
      if (!item) return json(errBody("NOT_FOUND", "no attention"), 404);
      const tk = String(item["task_key"]);
      const task = { task_key: tk, title: item["title"], state: "NEEDS_ATTENTION", spec_key: "SPEC-001", rev: 2,
        artifact_uri: "artifact.tar", artifact_hash: HASH_A, risk: "LOW", depends_on: [], criteria: db.criteria, missing_gates: [], grant: null };
      const atts = tk === "TASK-101" ? db.attestations101
        : tk === "TASK-102" ? [db.attestations101[0], { ac_key: "AC-002", kind: "DETERMINISTIC", status: "FAIL", artifact_hash: HASH_B, voided_at: null, void_reason: null }]
        : [{ ac_key: "AC-001", kind: "SPEC", status: "PASS", artifact_hash: HASH_C, voided_at: null, void_reason: null }];
      return json(envelope({ ...item, task, attestations: atts }, slug));
    }
    const attnResolve = rest.match(/^attention\/([^/]+)\/resolve$/);
    if (attnResolve && method === "POST") {
      if (db.holdResolve) await new Promise<void>((r) => { db.releaseResolve = r; });
      const item = db.attention.find((a) => a["attention_key"] === decodeURIComponent(attnResolve[1] ?? ""));
      if (item) item["status"] = "RESOLVED";
      return json(envelope({ attention_key: item?.["attention_key"], status: "RESOLVED", decision: body["decision"] }, slug));
    }
    if (rest === "specs" && method === "GET") {
      return json(envelope({ specs: [
        { spec_key: "SPEC-001", title: "Payments intent", rev: 2, state: "APPROVED", status: "APPROVED" },
        { spec_key: "SPEC-002", title: "Publishing intent", rev: 1, state: "APPROVED", status: "APPROVED" },
      ] }, slug));
    }
    const specDetail = rest.match(/^specs\/([^/]+)$/);
    if (specDetail && method === "GET") {
      const revParam = url.searchParams.get("rev");
      const chosen = revParam ? db.specRevs[revParam] : db.specRevs["3"];
      if (!chosen) return json(errBody("NOT_FOUND", "no rev"), 404);
      return json(envelope({ spec_key: specDetail[1], title: "Payments intent", rev: chosen["rev"], state: chosen["state"], status: chosen["state"],
        revisions: Object.values(db.specRevs).map((r) => ({ rev: r["rev"], state: r["state"] })), reqs: chosen["reqs"] }, slug));
    }
    if (/^specs\/[^/]+\/revisions\/\d+\/approve$/.test(rest) && method === "POST") {
      return json(envelope({ state: "APPROVED", drifted_tasks: [] }, slug));
    }
    if (rest === "refs" && method === "GET") return json(envelope({ refs: db.refs }, slug));
    const refDetail = rest.match(/^refs\/([^/]+)$/);
    if (refDetail && method === "GET") {
      const ref = db.refs.find((r) => r["ref_key"] === decodeURIComponent(refDetail[1] ?? ""));
      return ref ? json(envelope(ref, slug)) : json(errBody("NOT_FOUND", "no ref"), 404);
    }
    if (rest === "tasks" && method === "GET") {
      let all = db.tasks;
      const stateP = url.searchParams.get("state");
      if (stateP) { const set = stateP.split(","); all = all.filter((t) => set.includes(String(t["state"]))); }
      return json(envelope({ tasks: all }, slug));
    }
    if (rest === "tasks/dispatch" && method === "POST") {
      return json(envelope({ dispatched: (body["task_keys"] as string[] | undefined) ?? [], blocked: [] }, slug));
    }
    const taskAtts = rest.match(/^tasks\/([^/]+)\/attestations$/);
    if (taskAtts && method === "GET") return json(envelope({ attestations: db.attestations101 }, slug));
    const taskDetail = rest.match(/^tasks\/([^/]+)$/);
    if (taskDetail && method === "GET") {
      const t = db.tasks.find((x) => x["task_key"] === decodeURIComponent(taskDetail[1] ?? ""));
      if (!t) return json(errBody("NOT_FOUND", "no task"), 404);
      return json(envelope({ ...t, depends_on: [] as string[], criteria: db.criteria, attestations: db.attestations101,
        missing_gates: [] as string[], attention: null, grant: t["task_key"] === "TASK-205" ? { grant_key: "GRT-001" } : null }, slug));
    }
    if (/^tasks\/[^/]+\/cancel$/.test(rest) && method === "POST") return json(envelope({ state: "CANCELED" }, slug));
    if (rest === "grants/verify" && method === "POST") return json(envelope({ verified: 1 }, slug));
    if (rest === "grants" && method === "GET") return json(envelope({ grants: db.grants }, slug));
    const grantDetail = rest.match(/^grants\/([^/]+)$/);
    if (grantDetail && method === "GET") {
      const g = db.grants.find((x) => x["grant_key"] === decodeURIComponent(grantDetail[1] ?? ""));
      return g ? json(envelope(g, slug)) : json(errBody("NOT_FOUND", "no grant"), 404);
    }
    if (rest === "events" && method === "GET") return json(envelope({ events: db.events }, slug));
    if (rest === "webhooks" && method === "GET") return json(envelope({ webhooks: db.webhooks }, slug));
    if (rest === "webhooks/outbox" && method === "GET") return json(envelope({ outbox: db.outbox }, slug));
    if (rest === "webhooks/flush" && method === "POST") return json(envelope({ queued: 2 }, slug));
    if (/^webhooks\/[^/]+$/.test(rest) && method === "DELETE") return json(envelope({ enabled: false }, slug));
    if (rest === "export/markdown" && method === "GET") return json("# Deliver export\n", 200, "text/markdown");
    return json(errBody("NOT_FOUND", "not found"), 404);
  });
}

async function openApp(page: Page): Promise<void> {
  await installFixtures(page);
  await page.goto(`${server.base}/#/attention`);
  await expect(page.getByText(/signed out/i).first()).toBeVisible();
  await page.getByRole("textbox", { name: /access token/i }).fill(TOKEN);
  await page.getByRole("button", { name: /sign in/i }).click();
  await expect(page.getByRole("heading", { name: "Attention" })).toBeVisible({ timeout: 15_000 });
  await expect(page.locator(".attention-row").first()).toBeVisible({ timeout: 15_000 });
}
async function openSlip(page: Page): Promise<void> {
  await page.goto(`${server.base}/#/attention/ATN-001`);
  await expect(page.getByTestId("decision-slip")).toBeVisible({ timeout: 10_000 });
  await expect(page.getByRole("button", { name: "Approve and finish" })).toBeVisible();
}
function dialog(page: Page) { return page.getByRole("dialog").last(); }

// --- Explicit composited contrast audit (in-page) ---
interface ContrastViolation { text: string; ratio: number; threshold: number; fg: string; bg: string }
async function textContrastViolations(page: Page, rootSelector = "body"): Promise<ContrastViolation[]> {
  return page.evaluate((rootSel) => {
    type RGBA = [number, number, number, number];
    const parse = (s: string): RGBA => {
      const m = /rgba?\(([^)]+)\)/.exec(s);
      if (!m) return [0, 0, 0, 0];
      const p = (m[1] ?? "").split(",").map((x) => parseFloat(x));
      return [p[0] ?? 0, p[1] ?? 0, p[2] ?? 0, p[3] === undefined ? 1 : p[3]];
    };
    const over = (fg: RGBA, bg: [number, number, number]): [number, number, number] =>
      [fg[0] * fg[3] + bg[0] * (1 - fg[3]), fg[1] * fg[3] + bg[1] * (1 - fg[3]), fg[2] * fg[3] + bg[2] * (1 - fg[3])];
    const lum = (c: [number, number, number]): number => {
      const f = (v: number) => { const x = v / 255; return x <= 0.04045 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4); };
      return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]);
    };
    const root = document.querySelector(rootSel) ?? document.body;
    const out: { text: string; ratio: number; threshold: number; fg: string; bg: string }[] = [];
    const els = root.querySelectorAll("*");
    for (const el of els) {
      const node = el as HTMLElement;
      // Direct text only.
      let ownText = "";
      for (const child of node.childNodes) if (child.nodeType === 3) ownText += child.textContent ?? "";
      if (ownText.trim() === "") continue;
      if (node.closest("[aria-hidden='true']")) continue;
      if (node.classList.contains("visually-hidden")) continue;
      const rect = node.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) continue;
      const cs = getComputedStyle(node);
      if (cs.visibility === "hidden" || cs.display === "none") continue;
      // Ancestor chain from documentElement down to element.
      const chain: HTMLElement[] = [];
      let cur: HTMLElement | null = node;
      while (cur) { chain.unshift(cur); cur = cur.parentElement; }
      let bg: [number, number, number] = [255, 255, 255];
      let opacityChain = 1;
      for (const anc of chain) {
        const acs = getComputedStyle(anc);
        opacityChain *= parseFloat(acs.opacity || "1");
        const bgc = parse(acs.backgroundColor);
        bgc[3] *= parseFloat(acs.opacity || "1");
        bg = over(bgc, bg);
      }
      // Text pixel: foreground alpha scaled by cumulative opacity,
      // composited over the background behind the text (element bg
      // already folded in). This is the group-opacity approximation
      // browsers apply to in-flight/disabled states.
      const fgRaw = parse(cs.color);
      fgRaw[3] *= opacityChain;
      const fg = over(fgRaw, bg);
      const l1 = lum(fg), l2 = lum(bg);
      const ratio = (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
      const size = parseFloat(cs.fontSize);
      const weight = parseInt(cs.fontWeight, 10) || 400;
      const large = size >= 24 || (size >= 18.66 && weight >= 700);
      const threshold = large ? 3 : 4.5;
      if (ratio < threshold - 1e-9) {
        out.push({
          text: ownText.trim().slice(0, 60), ratio: Math.round(ratio * 100) / 100, threshold,
          fg: fg.map((v) => Math.round(v)).join(","), bg: bg.map((v) => Math.round(v)).join(","),
        });
      }
    }
    return out;
  }, rootSelector);
}

interface TargetViolation { label: string; width: number; height: number }
async function targetViolations(page: Page): Promise<TargetViolation[]> {
  return page.evaluate(() => {
    const out: { label: string; width: number; height: number }[] = [];
    const els = document.querySelectorAll("button, a[href], input, select, textarea, summary");
    for (const raw of els) {
      const el = raw as HTMLElement;
      if (el.closest("[aria-hidden='true']")) continue;
      const cs = getComputedStyle(el);
      if (cs.display === "none" || cs.visibility === "hidden") continue;
      const rect = el.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) continue;
      // A checkbox/radio inside a >=44px wrapping label/cell takes
      // the label's box as its real click target.
      let box = rect;
      const input = el as HTMLInputElement;
      if (input.tagName === "INPUT" && (input.type === "checkbox" || input.type === "radio")) {
        const label = input.closest("label");
        const cell = input.closest(".select-cell");
        const host = (label ?? cell) as HTMLElement | null;
        if (host) { const hr = host.getBoundingClientRect(); if (hr.width > 0) box = hr; }
      }
      if (box.width < 43.5 || box.height < 43.5) {
        const label = el.getAttribute("aria-label") || el.textContent?.trim().slice(0, 40) || el.tagName;
        out.push({ label: label ?? el.tagName, width: Math.round(box.width * 10) / 10, height: Math.round(box.height * 10) / 10 });
      }
    }
    return out;
  });
}

async function axeViolations(page: Page): Promise<{ id: string; nodes: number }[]> {
  await page.addScriptTag({ path: AXE_PATH });
  return page.evaluate(async () => {
    const axe = (window as unknown as { axe: { run: (node: Element, opts: unknown) => Promise<{ violations: { id: string; nodes: unknown[] }[] }> } }).axe;
    const result = await axe.run(document, { resultTypes: ["violations"] });
    return result.violations.map((v) => ({ id: v.id, nodes: v.nodes.length }));
  });
}

async function focusViaKeyboard(page: Page, match: (id: string, cls: string, tag: string) => boolean): Promise<boolean> {
  for (let i = 0; i < 60; i += 1) {
    await page.keyboard.press("Tab");
    const hit = await page.evaluate((fnSrc) => {
      const fn = eval(fnSrc) as (id: string, cls: string, tag: string) => boolean;
      const a = document.activeElement as HTMLElement | null;
      return a ? fn(a.id, a.className, a.tagName) : false;
    }, match.toString());
    if (hit) return true;
  }
  return false;
}

const VIEW_HASHES = ["#/attention", "#/specs", "#/tasks", "#/ledger", "#/pulse"] as const;

test("AC-DLV-026 axe reports zero violations on all five views at three sizes (REQ-DLV-026)", async ({ page }) => {
  for (const size of [{ width: 390, height: 844 }, { width: 820, height: 1180 }, { width: 1280, height: 800 }]) {
    await page.setViewportSize(size);
    if (size.width === 390) await openApp(page);
    for (const hash of VIEW_HASHES) {
      await page.goto(`${server.base}/${hash}`);
      await expect(page.getByRole("heading", { level: 1 }).first()).toBeVisible({ timeout: 15_000 });
      // Let async view renders settle.
      await expect.poll(async () => page.locator("#view-status").innerText().catch(() => "")).toBeDefined();
      await page.waitForTimeout(150);
      const violations = await axeViolations(page);
      expect(violations, `${hash} at ${size.width}x${size.height}`).toEqual([]);
    }
  }
});

test("AC-DLV-026 composited text contrast >=4.5:1 on all five views (REQ-DLV-026)", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openApp(page);
  for (const hash of VIEW_HASHES) {
    await page.goto(`${server.base}/${hash}`);
    await expect(page.getByRole("heading", { level: 1 }).first()).toBeVisible({ timeout: 15_000 });
    await expect.poll(async () => page.evaluate(() => document.querySelectorAll("#rows > *, #view-body > *").length)).toBeGreaterThan(0);
    const violations = await textContrastViolations(page);
    expect(violations, `${hash} contrast`).toEqual([]);
  }
  // Decision slip + confirmation dialog states too.
  await openSlip(page);
  expect(await textContrastViolations(page), "slip contrast").toEqual([]);
  await page.getByRole("button", { name: "Approve and finish" }).click();
  await expect(dialog(page)).toBeVisible();
  expect(await textContrastViolations(page, ".review-dialog"), "dialog contrast").toEqual([]);
  await page.keyboard.press("Escape");
});

test("AC-DLV-026 composited contrast holds while a write is in flight (REQ-DLV-026)", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openApp(page);
  await openSlip(page);
  db.holdResolve = true;
  await page.getByRole("button", { name: "Approve and finish" }).click();
  await expect(dialog(page)).toBeVisible();
  await dialog(page).getByRole("button", { name: "Confirm", exact: true }).click();
  await expect(dialog(page).getByRole("button", { name: "Confirm", exact: true })).toBeDisabled();
  // S5: the disabled state keeps a visible cue that is not an
  // opacity drop (contrast above is the >=4.5:1 half of this).
  const cue = await page.evaluate(() => {
    const confirm = [...document.querySelectorAll(".review-dialog button")]
      .find((b) => b.textContent.trim() === "Confirm") as HTMLElement | undefined;
    const cancel = [...document.querySelectorAll(".review-dialog button")]
      .find((b) => b.textContent.trim() === "Cancel") as HTMLElement | undefined;
    const border = (el?: HTMLElement) => {
      if (!el) return "missing";
      const cs = getComputedStyle(el);
      return `${cs.borderTopStyle} ${cs.opacity}`;
    };
    return { confirm: border(confirm), cancel: border(cancel) };
  });
  expect(cue.confirm).toBe("dashed 1");
  expect(cue.cancel).toBe("dashed 1");
  expect(await textContrastViolations(page, ".review-dialog"), "in-flight contrast").toEqual([]);
  db.releaseResolve?.();
  db.holdResolve = false;
  await expect(page.getByTestId("decision-slip")).toBeHidden({ timeout: 10_000 });
});

test("AC-DLV-026 focus indicator is >=3:1 against its backdrop (REQ-DLV-026)", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openApp(page);
  // Keyboard-tab to the token-form Sign in button equivalent on the
  // signed-in shell: the project switcher (first tab stop) and a
  // destination link. Both must show a >=3:1 outline vs backdrop.
  const found = await focusViaKeyboard(page, (id) => id === "project-switcher");
  expect(found, "tab reached project switcher").toBe(true);
  const check = async (label: string) => {
    const info = await page.evaluate(() => {
      const el = document.activeElement as HTMLElement;
      const cs = getComputedStyle(el);
      const parse = (s: string) => { const m = /rgba?\(([^)]+)\)/.exec(s); const p = (m?.[1] ?? "").split(",").map((x) => parseFloat(x)); return [p[0] ?? 0, p[1] ?? 0, p[2] ?? 0, p[3] ?? 1] as [number, number, number, number]; };
      const over = (fg: [number, number, number, number], bg: [number, number, number]) => [fg[0] * fg[3] + bg[0] * (1 - fg[3]), fg[1] * fg[3] + bg[1] * (1 - fg[3]), fg[2] * fg[3] + bg[2] * (1 - fg[3])] as [number, number, number];
      let bg: [number, number, number] = [255, 255, 255];
      const chain: HTMLElement[] = [];
      let cur: HTMLElement | null = el.parentElement;
      while (cur) { chain.unshift(cur); cur = cur.parentElement; }
      for (const anc of chain) bg = over(parse(getComputedStyle(anc).backgroundColor), bg);
      const outline = parse(cs.outlineColor);
      const eff = over(outline, bg);
      const lum = (c: [number, number, number]) => { const f = (v: number) => { const x = v / 255; return x <= 0.04045 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4); }; return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]); };
      const ratio = (Math.max(lum(eff), lum(bg)) + 0.05) / (Math.min(lum(eff), lum(bg)) + 0.05);
      return { width: cs.outlineWidth, style: cs.outlineStyle, ratio: Math.round(ratio * 100) / 100 };
    });
    expect(info.style, `${label} outline style`).not.toBe("none");
    expect(parseFloat(info.width), `${label} outline width`).toBeGreaterThanOrEqual(2);
    expect(info.ratio, `${label} outline contrast`).toBeGreaterThanOrEqual(3);
  };
  await check("project switcher");
  const foundNav = await focusViaKeyboard(page, (id, cls, tag) => tag === "A" && (cls ?? "").includes("") && document.querySelector("a[data-destination]") === document.activeElement);
  expect(foundNav, "tab reached a destination link").toBe(true);
  await check("destination link");
});

test("AC-DLV-026 every interactive control is >=44x44 on the touch viewport (REQ-DLV-026)", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openApp(page);
  expect(await targetViolations(page), "attention targets").toEqual([]);
  await openSlip(page);
  expect(await targetViolations(page), "slip targets").toEqual([]);
  await page.getByRole("button", { name: "Approve and finish" }).click();
  await expect(dialog(page)).toBeVisible();
  expect(await targetViolations(page), "dialog targets").toEqual([]);
  await page.keyboard.press("Escape");
  for (const hash of ["#/specs", "#/tasks", "#/ledger", "#/pulse"] as const) {
    await page.goto(`${server.base}/${hash}`);
    await expect(page.getByRole("heading", { level: 1 }).first()).toBeVisible({ timeout: 15_000 });
    await page.waitForTimeout(150);
    expect(await targetViolations(page), `${hash} targets`).toEqual([]);
  }
});

test("AC-DLV-026 keyboard-only decision: tab to action, confirm via keyboard, focus restored (REQ-DLV-026)", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openApp(page);
  await openSlip(page);
  const trigger = page.getByRole("button", { name: "Approve and finish" });
  await trigger.focus();
  await page.keyboard.press("Enter");
  await expect(dialog(page)).toBeVisible();
  // Focus lands inside the dialog.
  const inside = await page.evaluate(() => !!document.querySelector(".review-dialog")?.contains(document.activeElement));
  expect(inside, "focus inside dialog on open").toBe(true);
  // Tab cycle stays trapped inside the dialog.
  for (let i = 0; i < 12; i += 1) {
    await page.keyboard.press("Tab");
    const still = await page.evaluate(() => !!document.querySelector(".review-dialog")?.contains(document.activeElement));
    expect(still, `trap step ${i}`).toBe(true);
  }
  // Cancel via keyboard alone: no write recorded.
  await dialog(page).getByRole("button", { name: "Cancel" }).focus();
  await page.keyboard.press("Enter");
  await expect(dialog(page)).toBeHidden();
  expect(db.writes.filter((w) => w.path.includes("/resolve"))).toEqual([]);
  // Focus restored to the invoking trigger.
  const restored = await page.evaluate(() => document.activeElement?.textContent?.trim() ?? "");
  expect(restored).toContain("Approve and finish");
  // Reopen and confirm entirely by keyboard.
  await trigger.focus();
  await page.keyboard.press("Enter");
  await expect(dialog(page)).toBeVisible();
  const confirmed = await focusViaKeyboard(page, (id, cls, tag) => tag === "BUTTON" && document.activeElement?.textContent?.trim() === "Confirm");
  expect(confirmed, "tabbed to Confirm").toBe(true);
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("decision-slip")).toBeHidden({ timeout: 10_000 });
  expect(db.writes.find((w) => w.path.includes("/attention/ATN-001/resolve"))?.body).toEqual({ decision: "APPROVE", confirm: true });
});

test("AC-DLV-026 Escape closes the confirmation dialog and restores focus (REQ-DLV-026)", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openApp(page);
  await openSlip(page);
  const trigger = page.getByRole("button", { name: "Approve and finish" });
  await trigger.focus();
  await page.keyboard.press("Enter");
  await expect(dialog(page)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog(page)).toBeHidden();
  expect(db.writes).toEqual([]);
  const restored = await page.evaluate(() => document.activeElement?.textContent?.trim() ?? "");
  expect(restored).toContain("Approve and finish");
  // Explicit restore, not the browser's removal fallback: move
  // focus outside the dialog programmatically, then cancel via
  // the dialog's own Cancel control. Only an explicit restore to
  // the recorded invoker lands focus back on the trigger (the
  // browser fallback would leave it on the outside element).
  await trigger.focus();
  await page.keyboard.press("Enter");
  await expect(dialog(page)).toBeVisible();
  await page.evaluate(() => (document.getElementById("project-switcher") as HTMLElement).focus());
  await page.evaluate(() => {
    const btn = document.querySelector(".review-dialog .back-button") as HTMLElement;
    btn.click();
  });
  await expect(dialog(page)).toBeHidden();
  const restored2 = await page.evaluate(() => document.activeElement?.textContent?.trim() ?? "");
  expect(restored2).toContain("Approve and finish");
});

test("AC-DLV-026 every view is reachable and operable by keyboard alone (REQ-DLV-026)", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openApp(page);
  const names = ["Attention", "Specs", "Tasks", "Ledger", "Pulse"] as const;
  for (const name of names) {
    const link = page.getByRole("link", { name, exact: true });
    await link.focus();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("heading", { level: 1, name: name === "Specs" ? "Specs" : name })).toBeVisible({ timeout: 10_000 });
    await expect(link).toHaveAttribute("aria-current", "page");
  }
  // Open a row by keyboard on the attention list.
  await page.goto(`${server.base}/#/attention`);
  const row = page.locator(".attention-row").first();
  await row.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("decision-slip")).toBeVisible({ timeout: 10_000 });
  // Back by keyboard.
  const back = page.getByRole("button", { name: "Back" });
  await back.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("decision-slip")).toBeHidden({ timeout: 10_000 });
});

test("AC-DLV-026 200% zoom reflows without horizontal scroll and cancel still works (REQ-DLV-026)", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openApp(page);
  await openSlip(page);
  await page.getByRole("button", { name: "Approve and finish" }).click();
  await expect(dialog(page)).toBeVisible();
  // 200% zoom halves the CSS layout viewport of a 390px phone.
  await page.setViewportSize({ width: 195, height: 422 });
  await page.waitForTimeout(200);
  const metrics = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
  }));
  expect(metrics.scrollWidth, "no horizontal overflow at 200% zoom").toBeLessThanOrEqual(metrics.clientWidth + 1);
  const cancel = dialog(page).getByRole("button", { name: "Cancel" });
  await cancel.scrollIntoViewIfNeeded();
  await expect(cancel).toBeVisible();
  await cancel.focus();
  await page.keyboard.press("Enter");
  await expect(dialog(page)).toBeHidden();
  expect(db.writes).toEqual([]);
  // Decision actions remain reachable at 200% zoom.
  const approve = page.getByRole("button", { name: "Approve and finish" });
  await approve.scrollIntoViewIfNeeded();
  await expect(approve).toBeVisible();
});

test("AC-DLV-026 widths 360/430/768/1024 reflow without horizontal scroll (REQ-DLV-026)", async ({ page }) => {
  await openApp(page);
  for (const width of [360, 430, 768, 1024]) {
    await page.setViewportSize({ width, height: 900 });
    for (const hash of VIEW_HASHES) {
      await page.goto(`${server.base}/${hash}`);
      await expect(page.getByRole("heading", { level: 1 }).first()).toBeVisible({ timeout: 15_000 });
      await page.waitForTimeout(120);
      const metrics = await page.evaluate(() => ({
        scrollWidth: document.documentElement.scrollWidth,
        clientWidth: document.documentElement.clientWidth,
      }));
      expect(metrics.scrollWidth, `${hash} at ${width}px`).toBeLessThanOrEqual(metrics.clientWidth + 1);
    }
  }
});

test("AC-DLV-026 prefers-reduced-motion disables non-essential animation and transition (REQ-DLV-026)", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize({ width: 390, height: 844 });
  await openApp(page);
  await openSlip(page);
  const motion = await page.evaluate(() => {
    const slip = document.getElementById("decision-slip");
    const cs = slip ? getComputedStyle(slip) : null;
    const animated: string[] = [];
    for (const el of document.querySelectorAll("*")) {
      const s = getComputedStyle(el as HTMLElement);
      const t = parseFloat(s.transitionDuration) || 0;
      const a = parseFloat(s.animationDuration) || 0;
      const iter = s.animationIterationCount;
      if ((t > 0 && s.transitionProperty !== "none") || (a > 0 && iter !== "0" && iter !== "none")) {
        animated.push(`${el.tagName}.${(el as HTMLElement).className} t=${s.transitionDuration} a=${s.animationDuration}`);
      }
    }
    return { slipTransition: cs?.transitionDuration ?? "missing", animated: animated.slice(0, 10) };
  });
  expect(motion.slipTransition).toBe("0s");
  expect(motion.animated).toEqual([]);
});

test("AC-DLV-026 state is conveyed by words plus colour, never colour alone (REQ-DLV-026)", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openApp(page);
  // Attention rows: words for reason and status.
  const firstRow = page.locator(".attention-row").first();
  await expect(firstRow).toContainText("Needs review");
  await expect(firstRow).toContainText(/Legal sign-off|HUMAN_CRITERION|Spec changed/);
  const stripLabel = await firstRow.locator(".gate-strip").getAttribute("aria-label");
  expect(stripLabel ?? "").not.toBe("");
  // Slip: status/evidence words stand beside any colour coding.
  await openSlip(page);
  await expect(page.getByTestId("decision-slip")).toContainText(/AC-001|Hash|hash/);
  await expect(page.locator("#slip-reason")).toContainText(/sign-off/i);
  // Tasks: state words on rows.
  await page.goto(`${server.base}/#/tasks`);
  await expect(page.locator("#tasks-view")).toContainText("READY");
  // Pulse tiles: counts have text labels.
  await page.goto(`${server.base}/#/pulse`);
  await expect(page.locator("#pulse-view").first()).toContainText(/Needs review/);
  // Ledger grants: mode is words.
  await page.goto(`${server.base}/#/ledger`);
  await expect(page.locator("#ledger-view").first()).toContainText(/AUTO|Grant/i);
  // Current navigation is words/attribute, not colour alone.
  await expect(page.getByRole("link", { name: "Ledger", exact: true })).toHaveAttribute("aria-current", "page");
});

test("AC-DLV-026 no single key press or shortcut approves, dispatches or overrides (REQ-DLV-026)", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openApp(page);
  await openSlip(page);
  const slip = page.getByTestId("decision-slip");
  await slip.scrollIntoViewIfNeeded();
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.press("Tab");
  for (const key of ["a", "A", "y", "Y", "Enter"]) {
    await page.keyboard.press(key);
    // Allow any (forbidden) reaction to settle, then assert no
    // dialog opened and no write was recorded from a bare key.
    await page.waitForTimeout(120);
    expect(db.writes.filter((w) => w.method !== "GET"), `key ${key} wrote`).toEqual([]);
    if (key !== "Enter") await expect(dialog(page)).toHaveCount(0);
  }
  // Ctrl+Enter and Alt+a style chords likewise never confirm.
  for (const key of ["Control+Enter", "Alt+a", "Meta+a"]) {
    await page.keyboard.press(key);
    await page.waitForTimeout(120);
    expect(db.writes.filter((w) => w.method !== "GET"), `chord ${key} wrote`).toEqual([]);
    await expect(dialog(page)).toHaveCount(0);
  }
});

test("AC-DLV-026 async updates use live regions and alerts, not silent changes (REQ-DLV-026)", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openApp(page);
  await openSlip(page);
  const regions = await page.evaluate(() => ({
    viewStatus: !!document.querySelector("[role='status'][aria-live='polite']"),
    connection: !!document.querySelector("#connection-status[aria-live='polite']"),
    alerts: document.querySelectorAll("[role='alert']").length,
  }));
  expect(regions.viewStatus).toBe(true);
  expect(regions.connection).toBe(true);
  expect(regions.alerts).toBeGreaterThanOrEqual(1);
  // Non-vacuous announcement check (W3): open a confirmation
  // dialog, record the status region text, then push an SSE event
  // for the dialog's task. The dialog is dismissed for staleness
  // and the polite region must change to that exact announcement;
  // "Live" in the connection pill (already true before the push)
  // must not be what satisfies this.
  await page.getByRole("button", { name: "Approve and finish" }).click();
  await expect(dialog(page)).toBeVisible();
  const before = await page.locator("#view-status").innerText();
  // Record every status-region text (the refresh render clears
  // the text after announcing, so a final-text poll would race).
  await page.evaluate(() => {
    const el = document.getElementById("view-status");
    const w = window as unknown as { __announcements?: string[] };
    w.__announcements = [];
    if (el) {
      const record = () => { w.__announcements?.push(el.textContent ?? ""); };
      new MutationObserver(record).observe(el, { childList: true, characterData: true, subtree: true });
    }
  });
  server.sse.push({
    event_id: "evt-a11y-dismiss", type: "attention.updated", entity_key: "TASK-101",
    actor: "system", source: "system", payload: { task_key: "TASK-101" },
    created_at: "2026-12-19T09:20:00.000Z",
  });
  await expect(dialog(page)).toBeHidden({ timeout: 10_000 });
  const announcement = "Record changed \u2014 confirmation dismissed. Review the latest details.";
  await expect.poll(async () => page.evaluate(() => {
    const w = window as unknown as { __announcements?: string[] };
    return (w.__announcements ?? []).some((t) => t === "Record changed \u2014 confirmation dismissed. Review the latest details.");
  }), { timeout: 10_000 }).toBe(true);
  expect(before).not.toBe(announcement);
  // Bounded announcements: further events for other tasks must not
  // append one announcement per event.
  for (let i = 1; i <= 3; i += 1) {
    server.sse.push({
      event_id: `evt-a11y-extra-${i}`, type: "task.delivered", entity_key: `TASK-20${i}`,
      actor: "system", source: "system", payload: {},
      created_at: "2026-12-19T09:21:00.000Z",
    });
  }
  await page.waitForTimeout(700);
  const recorded = await page.evaluate(() => {
    const w = window as unknown as { __announcements?: string[] };
    return (w.__announcements ?? []).filter((t) => t.includes("Record changed"));
  });
  expect(recorded.length).toBe(1);
});
