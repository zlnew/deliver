// TASK-034 rework W2: keyed row placement must preserve exact
// server order after removals/reorders (append-only-when-moved
// corrupts [A,B,C]->[B,C] into [C,B]) while keeping focus on a
// row whose position did not change. Fixture mirrors
// offline/decisions patterns; order is driven server-side here and
// delivered by SSE refresh.
import { expect, test, type Page } from "@playwright/test";
import { startDistServer } from "./serve-helper.mjs";

const TOKEN = "keyed-order-token-0000";
type Rec = Record<string, unknown>;
const state = {
  attentionOrder: ["ATN-A", "ATN-B", "ATN-C"] as string[],
  taskOrder: ["TASK-A", "TASK-B", "TASK-C"] as string[],
};
const attentionTitles: Record<string, string> = {
  "ATN-A": "Alpha attention", "ATN-B": "Bravo attention", "ATN-C": "Charlie attention",
};
const taskTitles: Record<string, string> = {
  "TASK-A": "Alpha task", "TASK-B": "Bravo task", "TASK-C": "Charlie task",
};
function resetState(): void {
  state.attentionOrder = ["ATN-A", "ATN-B", "ATN-C"];
  state.taskOrder = ["TASK-A", "TASK-B", "TASK-C"];
}
function envelope(data: unknown, project: string | null = "billing"): string {
  return JSON.stringify({ ok: true, data, meta: { project, next_cursor: null } });
}
let server: Awaited<ReturnType<typeof startDistServer>>;
test.beforeAll(async () => { server = await startDistServer(); });
test.afterAll(async () => { await server.close(); });
test.beforeEach(() => {
  resetState();
  server.sse.setMode("ok");
  server.sse.drop();
});

async function install(page: Page): Promise<void> {
  await page.route(/\/api\/v1\/(?!events(?:\?|$))/, async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname;
    const method = request.method();
    const json = (body: string, status = 200) => route.fulfill({ status, contentType: "application/json", body });
    if (path === "/api/v1/health") return json(envelope({ ok: true }, null));
    if (path === "/api/v1/projects") {
      return json(envelope({ projects: [{ id: "01J00000000000000000000001", slug: "billing", name: "Payments", stats: { open_attention: 3, by_state: {} } }] }, null));
    }
    const proj = path.match(/^\/api\/v1\/projects\/([^/]+)$/);
    if (proj) return json(envelope({ slug: "billing", name: "Payments", stats: { open_attention: 3, by_state: {} } }, "billing"));
    const base = path.match(/^\/api\/v1\/projects\/([^/]+)\/(.+)$/);
    if (!base) return json(envelope({}, null), 404);
    const rest = base[2] ?? "";
    if (rest === "attention" && method === "GET") {
      const items = state.attentionOrder.map((key) => ({
        attention_key: key, task_key: key.replace("ATN", "TASK"), title: attentionTitles[key],
        status: "OPEN", reasons: [{ code: "SPEC_DRIFT", ac_key: "AC-001" }],
      }));
      return json(envelope({ items }));
    }
    const attnDetail = rest.match(/^attention\/([^/]+)$/);
    if (attnDetail && method === "GET") {
      const key = decodeURIComponent(attnDetail[1] ?? "");
      return json(envelope({
        attention_key: key, task_key: key.replace("ATN", "TASK"), title: attentionTitles[key],
        status: "OPEN", reasons: [{ code: "SPEC_DRIFT", ac_key: "AC-001" }],
        task: { task_key: key.replace("ATN", "TASK"), title: attentionTitles[key], spec_key: "SPEC-001", rev: 1, artifact_uri: "a.tar", artifact_hash: "b".repeat(64), criteria: [] },
        attestations: [],
      }));
    }
    if (rest === "tasks" && method === "GET") {
      const tasks = state.taskOrder.map((key) => ({
        task_key: key, title: taskTitles[key], state: "READY", risk: "LOW", spec_key: "SPEC-001", rev: 1,
      }));
      return json(envelope({ tasks }));
    }
    const taskDetail = rest.match(/^tasks\/([^/]+)$/);
    if (taskDetail && method === "GET") {
      const key = decodeURIComponent(taskDetail[1] ?? "");
      return json(envelope({
        task_key: key, title: taskTitles[key], state: "READY", risk: "LOW", spec_key: "SPEC-001", rev: 1,
        depends_on: [], criteria: [], attestations: [], missing_gates: [], attention: null, grant: null,
      }));
    }
    if (rest.startsWith("tasks/") && rest.endsWith("/attestations")) return json(envelope({ attestations: [] }));
    return json(envelope({}));
  });
}

async function openSignedIn(page: Page, hash: string): Promise<void> {
  await install(page);
  await page.goto(`${server.base}/${hash}`);
  // Unauthenticated loopback: the probe loads the project directly.
  await expect(page.getByRole("listitem").first()).toBeVisible({ timeout: 15_000 });
}

function pushEvent(eventId: string, entityKey: string): void {
  server.sse.push({
    event_id: eventId, project: "billing", type: "attention.updated", entity_key: entityKey,
    actor: "fixture", source: "fixture", payload: {}, created_at: "2026-12-19T10:00:00.000Z",
  });
}

test("W2 attention order after first row removed is exact and focus survives", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openSignedIn(page, "#/attention");
  await expect(page.locator("#rows button[data-attention-key]")).toHaveCount(3);
  const bravo = page.locator('#rows button[data-attention-key="ATN-B"]');
  await bravo.focus();
  state.attentionOrder = ["ATN-B", "ATN-C"];
  pushEvent("evt-w2-attn-remove", "TASK-A");
  await expect(page.locator("#rows button[data-attention-key]")).toHaveCount(2, { timeout: 15_000 });
  const keys = await page.locator("#rows button[data-attention-key]").evaluateAll(
    (els) => els.map((e) => (e as HTMLElement).dataset["attentionKey"] ?? ""),
  );
  expect(keys).toEqual(["ATN-B", "ATN-C"]);
  const focusKey = await page.evaluate(() => (document.activeElement as HTMLElement | null)?.dataset?.["attentionKey"] ?? "");
  expect(focusKey).toBe("ATN-B");
});

test("W2 attention reorder to [C,B] renders exactly [C,B] with focus kept", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openSignedIn(page, "#/attention");
  await expect(page.locator("#rows button[data-attention-key]")).toHaveCount(3);
  const bravo = page.locator('#rows button[data-attention-key="ATN-B"]');
  await bravo.focus();
  state.attentionOrder = ["ATN-C", "ATN-B"];
  pushEvent("evt-w2-attn-reorder", "TASK-C");
  await expect.poll(async () => page.locator("#rows button[data-attention-key]").evaluateAll(
    (els) => els.map((e) => (e as HTMLElement).dataset["attentionKey"] ?? ""),
  ), { timeout: 15_000 }).toEqual(["ATN-C", "ATN-B"]);
  const focusKey = await page.evaluate(() => (document.activeElement as HTMLElement | null)?.dataset?.["attentionKey"] ?? "");
  expect(focusKey).toBe("ATN-B");
});

test("W2 tasks order after first row removed is exact and focus survives", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openSignedIn(page, "#/tasks");
  await expect(page.locator("#tasks-view button[data-task-key]")).toHaveCount(3, { timeout: 15_000 });
  const bravo = page.locator('#tasks-view button[data-task-key="TASK-B"]');
  await bravo.focus();
  state.taskOrder = ["TASK-B", "TASK-C"];
  pushEvent("evt-w2-task-remove", "TASK-A");
  await expect(page.locator("#tasks-view button[data-task-key]")).toHaveCount(2, { timeout: 15_000 });
  const keys = await page.locator("#tasks-view button[data-task-key]").evaluateAll(
    (els) => els.map((e) => (e as HTMLElement).dataset["taskKey"] ?? ""),
  );
  expect(keys).toEqual(["TASK-B", "TASK-C"]);
  const focusKey = await page.evaluate(() => (document.activeElement as HTMLElement | null)?.dataset["taskKey"] ?? "");
  expect(focusKey).toBe("TASK-B");
});
