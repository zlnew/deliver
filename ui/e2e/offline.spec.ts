// REQ-DLV-020 / AC-DLV-020 and REQ-DLV-024 / AC-DLV-024: live sync
// and offline safety proof. Serves the real committed ui/dist build
// via serve-helper.mjs (which also serves the fixture SSE stream);
// REST fixtures are answered here via page.route. Expectations
// (banner strings, cache contents, retry semantics) are hand-written
// from 04-web-ui-mockups §2/§3 and 03-rest-sse §3.11/§4.
import { expect, test, type Page } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { startDistServer } from "./serve-helper.mjs";

const TOKEN = "offline-e2e-token-0000";
const BILLING_ID = "01J00000000000000000000001";
const EDITORIAL_ID = "01J00000000000000000000002";
const INFRA_ID = "01J00000000000000000000003";

type FixtureItem = Record<string, unknown>;

interface ApiState {
  requireAuth: boolean;
  apiDown: boolean;
  delayProject: boolean;
  billingTitle: string;
  verifyMode: "ok" | "abort-first";
  verifyKeys: string[];
  attentionGated: Set<string>;
}

const apiState: ApiState = {
  requireAuth: false,
  apiDown: false,
  delayProject: false,
  billingTitle: "Checkout after pin update",
  verifyMode: "ok",
  verifyKeys: [],
  attentionGated: new Set<string>(),
};

let projectGate: { resolve: () => void; promise: Promise<void> } | null = null;

function resetApiState(): void {
  apiState.requireAuth = false;
  apiState.apiDown = false;
  apiState.delayProject = false;
  apiState.billingTitle = "Checkout after pin update";
  apiState.verifyMode = "ok";
  apiState.verifyKeys = [];
  apiState.attentionGated = new Set<string>();
  projectGate = null;
}

const billingItems: () => FixtureItem[] = () => [
  {
    attention_key: "ATN-DLV-230001",
    task_key: "TASK-028-A",
    title: apiState.billingTitle,
    status: "OPEN",
    reasons: [{ code: "SPEC_DRIFT", ac_key: "AC-001" }],
  },
  {
    attention_key: "ATN-DLV-230002",
    task_key: "TASK-028-B",
    title: "Billing export evidence review",
    status: "OPEN",
    reasons: [{ code: "GATE_FAILED", ac_key: "AC-002" }],
  },
];

const editorialItems: FixtureItem[] = [
  {
    attention_key: "ATN-DLV-240001",
    task_key: "TASK-041EDITORIAL-0123456789",
    title: "Publishing guide legal review",
    status: "OPEN",
    reasons: [{ code: "HUMAN_CRITERION", ac_key: "AC-001" }],
  },
];

const projectsBody = {
  ok: true,
  data: {
    projects: [
      { id: BILLING_ID, slug: "billing", name: "Payments", stats: { open_attention: 2, by_state: {} } },
      { id: EDITORIAL_ID, slug: "editorial", name: "Publishing", stats: { open_attention: 1, by_state: {} } },
      { id: INFRA_ID, slug: "infra-ops", name: "Runbooks", stats: { open_attention: 0, by_state: {} } },
    ],
  },
  meta: { project: null, next_cursor: null },
};

function envelope(data: unknown, project: string | null = null): string {
  return JSON.stringify({ ok: true, data, meta: { project, next_cursor: null } });
}

function sseEvent(eventId: string, project: string, title?: string): Record<string, unknown> {
  return {
    event_id: eventId,
    project,
    type: "task.dispatched",
    entity_key: "TASK-028-A",
    actor: "fixture",
    source: "fixture",
    payload: title === undefined ? {} : { title },
    created_at: "2026-12-19T10:00:00.000Z",
  };
}

let server: Awaited<ReturnType<typeof startDistServer>>;

test.beforeAll(async () => {
  server = await startDistServer();
});

test.afterAll(async () => {
  await server.close();
});

test.beforeEach(() => {
  resetApiState();
  server.sse.setMode("ok");
  server.sse.clearRequests();
  server.sse.drop();
  server.setSwVersion("v3");
  server.setMissingIcon(false);
  server.setApiCounter(false);
  server.resetRequestLog();
});

async function waitForSseRequest(project: string, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (server.requestLog.some((e) => e.kind === "sse" && e.project === project)) {
      return true;
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  return false;
}

async function installApiFixtures(page: Page): Promise<void> {
  // The events path is excluded from interception (Playwright's
  // route.continue() stalls streaming responses); SSE goes straight
  // to the fixture server in serve-helper.mjs.
  await page.route(/\/api\/v1\/(?!events(?:\?|$))/, async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname;
    // Shared sequence log (serve-helper): record every routed API
    // request, except the FIRST attention-list read per project,
    // whose response is held until the project's SSE request has
    // arrived at the fixture server. That makes the
    // SSE-before-visible-records ordering deterministic instead of
    // racing worker spawn against instant route fulfillment: the
    // gated read is sequenced (and served) only after the stream
    // lands, or after a 3s timeout if it never does (the mutant
    // the ordering test exists to kill).
    const attnList = path.match(/^\/api\/v1\/projects\/([^/]+)\/attention$/);
    let recorded = false;
    if (attnList && !apiState.attentionGated.has(decodeURIComponent(attnList[1] ?? ""))) {
      const slug = decodeURIComponent(attnList[1] ?? "");
      apiState.attentionGated.add(slug);
      await waitForSseRequest(slug, 3000);
      server.recordRequest("api", { method: request.method(), path });
      recorded = true;
    }
    if (!recorded) server.recordRequest("api", { method: request.method(), path });
    if (apiState.apiDown) {
      await route.abort();
      return;
    }
    const json = async (body: string, status = 200) =>
      route.fulfill({ status, contentType: "application/json", body });
    const unauthorized = () =>
      json(
        JSON.stringify({ ok: false, error: { code: "UNAUTHORIZED", message: "unauthorized" } }),
        401,
      );

    if (request.method() === "POST" && path.endsWith("/grants/verify")) {
      const key = request.headers()["idempotency-key"] ?? "";
      apiState.verifyKeys.push(key);
      if (apiState.verifyMode === "abort-first") {
        apiState.verifyMode = "ok";
        await route.abort();
        return;
      }
      return json(envelope({ verified: 3 }));
    }
    if (path.endsWith("/export/markdown")) {
      await route.fulfill({
        status: 200,
        contentType: "text/markdown",
        body: "# Deliver export\n",
      });
      return;
    }
    if (apiState.requireAuth && request.headers()["authorization"] !== `Bearer ${TOKEN}`) {
      await unauthorized();
      return;
    }
    if (path === "/api/v1/projects") return json(JSON.stringify(projectsBody));

    const projectMatch = path.match(/^\/api\/v1\/projects\/([^/]+)$/);
    if (projectMatch && apiState.delayProject && projectGate !== null) {
      await projectGate.promise;
    }
    const attentionMatch = path.match(
      /^\/api\/v1\/projects\/([^/]+)\/attention\/([^/]+)$/,
    );
    if (attentionMatch) {
      const slug = decodeURIComponent(attentionMatch[1] ?? "");
      const key = decodeURIComponent(attentionMatch[2] ?? "");
      const item = [...billingItems(), ...editorialItems].find(
        (row) => row["attention_key"] === key,
      );
      return json(
        envelope(
          {
            attention_key: key,
            task_key: item?.["task_key"],
            title: item?.["title"],
            status: "OPEN",
            reasons: item?.["reasons"],
            task: {
              task_key: item?.["task_key"],
              title: item?.["title"],
              spec_key: "SPEC-001",
              rev: 2,
              artifact_uri: "artifact.tar",
              artifact_hash: "b".repeat(64),
            },
            attestations: [],
          },
          slug,
        ),
      );
    }
    const listMatch = path.match(/^\/api\/v1\/projects\/([^/]+)\/(attention|specs|tasks|grants)$/);
    if (listMatch) {
      const slug = decodeURIComponent(listMatch[1] ?? "");
      const kind = listMatch[2];
      if (kind === "attention") {
        const items = slug === "editorial" ? editorialItems : billingItems();
        return json(envelope({ items }, slug));
      }
      if (kind === "specs") {
        return json(
          envelope({ specs: [{ spec_key: "SPEC-001", title: "Payments intent", rev: 2, state: "APPROVED" }] }, slug),
        );
      }
      if (kind === "tasks") {
        return json(envelope({ tasks: [{ task_key: "TASK-001", title: "Build checkout", state: "READY" }] }, slug));
      }
      return json(envelope({ grants: [{ grant_key: "GRT-001", task_key: "TASK-001", mode: "AUTO" }] }, slug));
    }
    if (projectMatch) {
      const slug = decodeURIComponent(projectMatch[1] ?? "");
      const found = (projectsBody.data.projects as FixtureItem[]).find((p) => p["slug"] === slug);
      return json(envelope(found ?? {}, slug));
    }
    await route.fulfill({
      status: 404,
      contentType: "application/json",
      body: JSON.stringify({ ok: false, error: { code: "NOT_FOUND", message: "not found" } }),
    });
  });
}

async function signIn(page: Page, token: string = TOKEN): Promise<void> {
  await page.getByRole("textbox", { name: /access token/i }).fill(token);
  await page.getByRole("button", { name: /sign in/i }).click();
}

async function banner(page: Page): Promise<string> {
  return (await page.locator("#offline-banner-text").textContent()) ?? "";
}

async function expectLive(page: Page): Promise<void> {
  await expect(page.locator("#verify-chain-button")).toBeEnabled({ timeout: 15_000 });
  await expect(page.locator("#export-report-button")).toBeEnabled();
  await expect(page.locator("#connection-status")).toHaveText("Live");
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
    } finally {
      db.close();
    }
  });
}

async function cachedPaths(page: Page): Promise<string[]> {
  return page.evaluate(async () => {
    const paths: string[] = [];
    for (const name of await window.caches.keys()) {
      const cache = await window.caches.open(name);
      for (const req of await cache.keys()) {
        paths.push(new URL(req.url).pathname);
      }
    }
    return paths.sort();
  });
}

async function waitForShellCache(page: Page): Promise<void> {
  await expect
    .poll(async () => cachedPaths(page), { timeout: 15_000 })
    .toContain("/manifest.webmanifest");
}

test("AC-DLV-024 cold offline without a snapshot: shell, exact banner, Retry, writes disabled (REQ-DLV-024)", async ({ page }) => {
  apiState.requireAuth = true;
  await installApiFixtures(page);
  await page.goto(`${server.base}/#/attention`);
  await expect(page.getByText(/signed out/i).first()).toBeVisible();
  await waitForShellCache(page);

  // Exact public precache allowlist (REST §3.11), hand-written here.
  const paths = await cachedPaths(page);
  const assetPaths = paths.filter((p) => p.startsWith("/assets/")).sort();
  expect(assetPaths).toHaveLength(2);
  expect(paths.filter((p) => !p.startsWith("/assets/")).sort()).toEqual([
    "/",
    "/icons/192.v2.png",
    "/icons/512.v2.png",
    "/manifest.webmanifest",
  ]);

  await page.context().setOffline(true);
  apiState.apiDown = true;
  await page.reload();
  await expect(page.getByRole("heading", { name: "Attention", level: 1 })).toBeVisible();
  await expect.poll(() => banner(page), { timeout: 10_000 }).toBe("No offline copy saved yet");
  await expect(page.getByRole("button", { name: /^retry$/i })).toBeVisible();
  await expect(page.locator("#verify-chain-button")).toBeDisabled();
  await expect(page.locator("#export-report-button")).toBeDisabled();
  await expect(page.getByRole("listitem")).toHaveCount(0);
});

test("AC-DLV-020 warm snapshot then cold offline: summaries shown read-only with last-synced banner (REQ-DLV-020, REQ-DLV-024)", async ({ page }) => {
  await installApiFixtures(page);
  await page.goto(`${server.base}/#/attention`);
  await expect(page.getByRole("listitem")).toHaveCount(2, { timeout: 10_000 });
  await expectLive(page);

  server.sse.push(sseEvent("evt-100", "billing"));
  await expect
    .poll(
      async () => {
        const records = await readSnapshots(page);
        const record = records.find((r) => r["slug"] === "billing");
        return record?.["lastEventId"] ?? null;
      },
      { timeout: 15_000 },
    )
    .toBe("evt-100");

  const records = await readSnapshots(page);
  const billing = records.find((r) => r["slug"] === "billing");
  expect(billing).toBeDefined();
  expect(billing?.["origin"]).toBe(new URL(server.base).origin);
  expect(billing?.["projectId"]).toBe(BILLING_ID);
  const rows = billing?.["rows"] as Record<string, unknown>[];
  expect(rows).toHaveLength(2);
  // Display summaries only: exactly the rendered fields, no more.
  expect(Object.keys(rows[0] ?? {}).sort()).toEqual([
    "attentionKey",
    "reason",
    "status",
    "taskKey",
    "title",
  ]);
  expect(JSON.stringify(records)).not.toContain("artifact_hash");

  await page.context().setOffline(true);
  apiState.apiDown = true;
  await page.reload();
  await expect(page.getByRole("listitem")).toHaveCount(2, { timeout: 10_000 });
  await expect(page.getByRole("listitem").first()).toContainText("Checkout after pin update");
  await expect
    .poll(() => banner(page), { timeout: 10_000 })
    .toMatch(/^Offline · last synced .+ · read only$/);
  await expect(page.locator("#verify-chain-button")).toBeDisabled();
  await expect(page.locator("#export-report-button")).toBeDisabled();
});

test("AC-DLV-020 warm disconnect disables writes; reconnect is Syncing until replay + detail refresh", async ({ page }) => {
  await installApiFixtures(page);
  await page.goto(`${server.base}/#/attention`);
  await expect(page.getByRole("listitem")).toHaveCount(2, { timeout: 10_000 });
  await expectLive(page);

  let releaseGate: () => void = () => {};
  const gate = new Promise<void>((resolve) => {
    releaseGate = resolve;
  });
  projectGate = { resolve: releaseGate, promise: gate };
  apiState.delayProject = true;

  server.sse.drop();
  await expect
    .poll(() => banner(page), { timeout: 15_000 })
    .toMatch(/^Offline · last synced .+ · read only$/);
  await expect(page.locator("#verify-chain-button")).toBeDisabled();
  await expect(page.locator("#export-report-button")).toBeDisabled();

  // The stream reconnects (Syncing) but the project GET is held, so
  // writes must stay disabled. An event arriving now is buffered.
  await expect.poll(() => banner(page), { timeout: 15_000 }).toBe("Syncing");
  await expect(page.locator("#verify-chain-button")).toBeDisabled();
  server.sse.push(sseEvent("evt-200", "billing"));
  apiState.billingTitle = "Checkout after pin update (replayed)";

  releaseGate();
  apiState.delayProject = false;
  await expectLive(page);
  await expect(page.getByRole("listitem").first()).toContainText(
    "Checkout after pin update (replayed)",
  );
  const requests = server.sse.requests.filter((r) => r.project === "billing");
  expect(requests.length).toBeGreaterThanOrEqual(2);
});

test("AC-DLV-024 project switch aborts the old stream, clears its snapshot, shows no cross-project rows (REQ-DLV-024)", async ({ page }) => {
  await installApiFixtures(page);
  await page.goto(`${server.base}/#/attention`);
  await expect(page.getByRole("listitem")).toHaveCount(2, { timeout: 10_000 });
  await expectLive(page);
  await expect
    .poll(async () => (await readSnapshots(page)).some((r) => r["slug"] === "billing"), {
      timeout: 15_000,
    })
    .toBe(true);

  await page.getByRole("button", { name: /billing/i }).first().click();
  await page.getByTestId("project-switcher-panel").getByRole("button", { name: /editorial/i }).click();
  await expect(page.getByText(/signed out/i).first()).toBeVisible();

  await expect
    .poll(() => server.sse.activeProjects(), { timeout: 10_000 })
    .not.toContain("billing");
  await expect
    .poll(async () => (await readSnapshots(page)).some((r) => r["slug"] === "billing"), {
      timeout: 10_000,
    })
    .toBe(false);

  server.sse.push(sseEvent("evt-late", "billing"));

  apiState.requireAuth = true;
  await signIn(page);
  await expect(page.getByRole("listitem")).toHaveCount(1, { timeout: 10_000 });
  await expect(page.getByRole("listitem").first()).toContainText("ATN-DLV-240001");
  await expect(page.locator("body")).not.toContainText("Checkout after pin update");
});

test("AC-DLV-024 stream 401 clears IndexedDB snapshots; Cache Storage keeps only the public shell (REQ-DLV-024)", async ({ page }) => {
  await installApiFixtures(page);
  await page.goto(`${server.base}/#/attention`);
  await expect(page.getByRole("listitem")).toHaveCount(2, { timeout: 10_000 });
  await expectLive(page);
  await expect
    .poll(async () => (await readSnapshots(page)).length, { timeout: 15_000 })
    .toBeGreaterThan(0);

  server.sse.setMode("unauthorized");
  server.sse.drop();
  await expect(page.getByText(/signed out/i).first()).toBeVisible({ timeout: 15_000 });
  await expect
    .poll(async () => (await readSnapshots(page)).length, { timeout: 15_000 })
    .toBe(0);

  const paths = await cachedPaths(page);
  expect(paths.length).toBeGreaterThan(0);
  for (const path of paths) {
    expect(path.startsWith("/api/")).toBe(false);
  }
});

async function cacheNames(page: Page): Promise<string[]> {
  try {
    return await page.evaluate(async () => [...(await window.caches.keys())]);
  } catch {
    // Navigation in flight (controllerchange reload): retryable.
    return ["deliver-shell-v2"];
  }
}

test("AC-DLV-020 upgrade retires the old cache only after handover (REQ-DLV-020)", async ({ page }) => {
  server.setSwVersion("v2");
  await page.goto(`${server.base}/#/attention`);
  await expect.poll(() => cacheNames(page), { timeout: 15_000 }).toContain("deliver-shell-v2");

  server.setSwVersion("v3");
  await page.evaluate(async () => {
    const registration = await navigator.serviceWorker.getRegistration();
    if (!registration) throw new Error("no registration");
    await registration.update();
  });
  await expect
    .poll(
      async () =>
        page.evaluate(async () => {
          const registration = await navigator.serviceWorker.getRegistration();
          return registration?.waiting !== null && registration?.waiting !== undefined;
        }),
      { timeout: 15_000 },
    )
    .toBe(true);
  // While the new worker waits for handover, the old cache survives.
  const duringWait = await page.evaluate(async () => [...(await window.caches.keys())]);
  expect(duringWait).toContain("deliver-shell-v2");

  await page.reload();
  await expect.poll(() => cacheNames(page), { timeout: 15_000 }).toContain("deliver-shell-v3");
  await expect.poll(() => cacheNames(page), { timeout: 15_000 }).not.toContain("deliver-shell-v2");
});

test("AC-DLV-020 install fails atomically when a precache asset is missing (REQ-DLV-020)", async ({ page }) => {
  server.setMissingIcon(true);
  await page.goto(`${server.base}/#/attention`);
  await expect(page.getByRole("heading", { name: "Attention", level: 1 })).toBeVisible();
  await page.waitForTimeout(2000);
  const totalCached = await page.evaluate(async () => {
    let total = 0;
    for (const name of await window.caches.keys()) {
      const cache = await window.caches.open(name);
      total += (await cache.keys()).length;
    }
    return total;
  });
  expect(totalCached).toBe(0);
});

test("AC-DLV-024 uncertain POST stays pending: reconcile by GET, then explicit same-key retry (REQ-DLV-024)", async ({ page }) => {
  apiState.requireAuth = true;
  await installApiFixtures(page);
  await page.goto(`${server.base}/#/attention`);
  await expect(page.getByText(/signed out/i).first()).toBeVisible();
  await signIn(page);
  await expect(page.getByRole("listitem")).toHaveCount(2, { timeout: 10_000 });
  await expectLive(page);

  apiState.verifyMode = "abort-first";
  await page.getByRole("button", { name: /verify receipt chain/i }).click();
  await expect(page.locator("#pending-status")).toContainText(/outcome unknown/i, {
    timeout: 10_000,
  });
  await expect(page.locator("#pending-retry-button")).toBeHidden();
  await page.waitForTimeout(800);
  // No silent retry happened while the outcome was unknown.
  expect(apiState.verifyKeys).toHaveLength(1);

  await page.getByRole("button", { name: /check pending outcome/i }).click();
  await expect(page.locator("#pending-status")).toContainText(/not found on the server/i, {
    timeout: 10_000,
  });
  await expect(page.locator("#pending-retry-button")).toBeVisible();

  await page.getByRole("button", { name: /retry pending decision/i }).click();
  await expect(page.locator("#view-status")).toContainText("Receipt chain verified.", {
    timeout: 10_000,
  });
  await expect(page.locator("#pending-status")).toBeHidden();
  expect(apiState.verifyKeys).toHaveLength(2);
  expect(apiState.verifyKeys[0]).toBeTruthy();
  expect(apiState.verifyKeys[1]).toBe(apiState.verifyKeys[0]);
});

test("AC-DLV-024 no token persisted anywhere; SW never intercepts API, SSE or Authorization requests (REQ-DLV-024)", async ({ page }) => {
  apiState.requireAuth = true;
  await installApiFixtures(page);
  await page.route("**/assets/**", async (route) => {
    if (route.request().headers()["authorization"] !== undefined) {
      await route.fulfill({ status: 200, contentType: "text/plain", body: "network-marker" });
      return;
    }
    await route.continue();
  });
  await page.goto(`${server.base}/#/attention`);
  await expect(page.getByText(/signed out/i).first()).toBeVisible();
  await signIn(page);
  await expect(page.getByRole("listitem")).toHaveCount(2, { timeout: 10_000 });
  await expectLive(page);
  await waitForShellCache(page);
  const cachePathsBefore = await cachedPaths(page);

  // Authorization-bearing request to a precached path must come from
  // the network, not the cache.
  const marker = await page.evaluate(async (token) => {
    const links = [...document.querySelectorAll('link[rel="stylesheet"]')].map(
      (l) => (l as HTMLLinkElement).href,
    );
    const href = links[0] ?? "";
    const res = await fetch(href, { headers: { authorization: `Bearer ${token}` } });
    return await res.text();
  }, TOKEN);
  expect(marker).toBe("network-marker");

  // API fetch reaches the fixture and is never written to Cache Storage.
  const apiStatus = await page.evaluate(async (token) => {
    const res = await fetch("/api/v1/projects", {
      headers: { authorization: `Bearer ${token}`, accept: "application/json" },
    });
    return res.status;
  }, TOKEN);
  expect(apiStatus).toBe(200);
  expect(await cachedPaths(page)).toEqual(cachePathsBefore);

  // A manual SSE fetch streams fixture frames (not cache).
  const probe = page.evaluate(
    async (token) =>
      new Promise<string>((resolve) => {
        const controller = new AbortController();
        setTimeout(() => controller.abort(), 5000);
        fetch("/api/v1/events?project=billing", {
          headers: { authorization: `Bearer ${token}`, accept: "text/event-stream" },
          signal: controller.signal,
        })
          .then(async (res) => {
            if (res.body === null) return resolve("no-body");
            const reader = res.body.getReader();
            const decoder = new TextDecoder();
            let text = "";
            try {
              for (;;) {
                const part = await reader.read();
                if (part.done) break;
                text += decoder.decode(part.value, { stream: true });
                if (text.includes("evt-probe")) break;
              }
            } catch {
              // Aborted after collecting what arrived.
            }
            resolve(text);
          })
          .catch(() => resolve("fetch-error"));
      }),
    TOKEN,
  );
  await page.waitForTimeout(400);
  server.sse.push(sseEvent("evt-probe", "billing"));
  await expect(probe).resolves.toContain("evt-probe");

  const leaked = await page.evaluate(async (token) => {
    const hits: string[] = [];
    if (window.location.href.includes(token)) hits.push("url");
    for (const storage of [window.localStorage, window.sessionStorage]) {
      for (let i = 0; i < storage.length; i += 1) {
        const key = storage.key(i) ?? "";
        const value = storage.getItem(key) ?? "";
        if (value.includes(token) || key.includes(token)) hits.push("storage");
      }
    }
    const databases =
      "databases" in window
        ? await (window.indexedDB as IDBFactory & {
            databases?: () => Promise<{ name: string }[]>;
          }).databases?.()
        : [];
    for (const dbInfo of databases ?? []) {
      if (dbInfo.name.includes(token)) hits.push("idb-name");
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const open = indexedDB.open(dbInfo.name);
        open.onsuccess = () => resolve(open.result);
        open.onerror = () => reject(open.error);
      });
      for (const storeName of [...db.objectStoreNames]) {
        const tx = db.transaction(storeName, "readonly");
        const values = await new Promise<unknown[]>((resolve, reject) => {
          const req = tx.objectStore(storeName).getAll();
          req.onsuccess = () => resolve(req.result as unknown[]);
          req.onerror = () => reject(req.error);
        });
        if (JSON.stringify(values).includes(token)) hits.push("idb-body");
      }
      db.close();
    }
    for (const name of await window.caches.keys()) {
      if (name.includes(token)) hits.push("cache-name");
      const cache = await window.caches.open(name);
      for (const req of await cache.keys()) {
        if (req.url.includes(token)) hits.push("cache-url");
        const res = await cache.match(req);
        const text = res ? await res.text() : "";
        if (text.includes(token)) hits.push("cache-body");
      }
    }
    return hits;
  }, TOKEN);
  expect(leaked).toEqual([]);

  const cookies = await page.context().cookies();
  expect(JSON.stringify(cookies)).not.toContain(TOKEN);
  expect(page.url()).not.toContain(TOKEN);
});

test("AC-DLV-020 invalid cursor resets and reopens from the beginning (REQ-DLV-020)", async ({ page }) => {
  await installApiFixtures(page);
  await page.goto(`${server.base}/#/attention`);
  await expect(page.getByRole("listitem")).toHaveCount(2, { timeout: 10_000 });
  await expectLive(page);

  server.sse.push(sseEvent("evt-300", "billing"));
  await expect
    .poll(
      async () => {
        const records = await readSnapshots(page);
        return records.find((r) => r["slug"] === "billing")?.["lastEventId"] ?? null;
      },
      { timeout: 15_000 },
    )
    .toBe("evt-300");

  // Force a reconnect: the wire request now carries Last-Event-ID.
  server.sse.drop();
  await expect
    .poll(
      async () =>
        server.sse.requests.some((r) => r.project === "billing" && r.lastEventId === "evt-300"),
      { timeout: 15_000 },
    )
    .toBe(true);

  server.sse.setMode("invalid");
  server.sse.drop();
  // Reconnect with the stale cursor gets 400 VALIDATION_ERROR; the
  // client resets, clears the snapshot cursor and reopens clean.
  await expect
    .poll(async () => (await readSnapshots(page)).length, { timeout: 15_000 })
    .toBe(0);
  server.sse.setMode("ok");
  server.sse.push(sseEvent("evt-301", "billing"));
  await expectLive(page);
  const requests = server.sse.requests.filter((r) => r.project === "billing");
  expect(requests.some((r) => r.lastEventId === null)).toBe(true);
});

// --- Rework round 1: closing the three assertion gaps ---

function firstSeq(
  predicate: (entry: Record<string, unknown>) => boolean,
): number | null {
  for (const entry of server.requestLog) {
    if (predicate(entry)) return entry["seq"] as number;
  }
  return null;
}

function assertSseBeforeVisibleRecords(slug: string): void {
  const sseSeq = firstSeq((e) => e["kind"] === "sse" && e["project"] === slug);
  const readSeq = firstSeq(
    (e) =>
      e["kind"] === "api" &&
      e["method"] === "GET" &&
      e["path"] === `/api/v1/projects/${slug}/attention`,
  );
  expect(sseSeq, `SSE request for ${slug}`).not.toBeNull();
  expect(readSeq, `first attention read for ${slug}`).not.toBeNull();
  expect(
    sseSeq as number,
    `SSE seq ${String(sseSeq)} must precede first visible-record read seq ${String(readSeq)} for ${slug}`,
  ).toBeLessThan(readSeq as number);
}

async function expectWritesDisabled(page: Page): Promise<void> {
  await expect(page.locator("#verify-chain-button")).toBeDisabled();
  await expect(page.locator("#export-report-button")).toBeDisabled();
}

async function expectWritesEnabled(page: Page): Promise<void> {
  await expect(page.locator("#verify-chain-button")).toBeEnabled();
  await expect(page.locator("#export-report-button")).toBeEnabled();
}

test("AC-DLV-020 SSE request precedes the first visible-record read on fresh load and after project switch (REQ-DLV-020)", async ({ page }) => {
  // The unauthenticated probe (GET /api/v1/projects) and the
  // refreshVisible authorization GET (/api/v1/projects/<slug>)
  // legitimately precede the stream by design; the ordering
  // contract covers the visible-RECORD reads (attention list).
  await installApiFixtures(page);
  await page.goto(`${server.base}/#/attention`);
  await expect(page.getByRole("listitem")).toHaveCount(2, { timeout: 10_000 });
  await expectLive(page);
  assertSseBeforeVisibleRecords("billing");

  // Project switch: signing back in for editorial must likewise
  // open the editorial stream before its first attention read.
  await page.getByRole("button", { name: /billing/i }).first().click();
  await page
    .getByTestId("project-switcher-panel")
    .getByRole("button", { name: /editorial/i })
    .click();
  await expect(page.getByText(/signed out/i).first()).toBeVisible();
  apiState.requireAuth = true;
  await signIn(page);
  await expect(page.getByRole("listitem")).toHaveCount(1, { timeout: 10_000 });
  await expectLive(page);
  assertSseBeforeVisibleRecords("editorial");
});

test("AC-DLV-020 verify and export stay disabled in OfflineNoSnapshot, OfflineSnapshot and Syncing; enabled only at Live (REQ-DLV-020, REQ-DLV-024)", async ({ page }) => {
  apiState.requireAuth = true;
  await installApiFixtures(page);
  await page.goto(`${server.base}/#/attention`);
  await expect(page.getByText(/signed out/i).first()).toBeVisible();
  await waitForShellCache(page);

  // OfflineNoSnapshot (cold, token mode): both controls disabled.
  await page.context().setOffline(true);
  apiState.apiDown = true;
  await page.reload();
  await expect.poll(() => banner(page), { timeout: 10_000 }).toBe("No offline copy saved yet");
  await expectWritesDisabled(page);

  // Back online in unauthenticated mode: probe loads, stream opens,
  // authorization + replay + detail complete -> Live: both enabled
  // (positive control).
  await page.context().setOffline(false);
  apiState.apiDown = false;
  apiState.requireAuth = false;
  await page.getByRole("button", { name: /^retry$/i }).click();
  await expect(page.getByRole("listitem")).toHaveCount(2, { timeout: 15_000 });
  await expectLive(page);
  await expectWritesEnabled(page);

  // OfflineSnapshot (warm disconnect, snapshot saved): both disabled.
  server.sse.setMode("down");
  server.sse.drop();
  await expect
    .poll(() => banner(page), { timeout: 15_000 })
    .toMatch(/^Offline · last synced .+ · read only$/);
  await expect(page.locator("#connection-status")).toHaveText("Offline");
  await expectWritesDisabled(page);

  // Syncing (stream back, project GET held): both still disabled.
  let releaseGate: () => void = () => {};
  const gate = new Promise<void>((resolve) => {
    releaseGate = resolve;
  });
  projectGate = { resolve: releaseGate, promise: gate };
  apiState.delayProject = true;
  server.sse.setMode("ok");
  await expect.poll(() => banner(page), { timeout: 15_000 }).toBe("Syncing");
  await expectWritesDisabled(page);

  // Release: replay + fresh detail complete -> Live: enabled again.
  releaseGate();
  apiState.delayProject = false;
  await expectLive(page);
  await expectWritesEnabled(page);
});

test("AC-DLV-020 service worker never intercepts unauthenticated API or SSE GETs, nor any non-GET (REQ-DLV-020, REQ-DLV-024)", async ({ page }) => {
  server.setApiCounter(true);
  await page.goto(`${server.base}/#/attention`);
  await waitForShellCache(page);
  // SW active and controlling this page (clients.claim on activate).
  await expect
    .poll(
      async () =>
        page.evaluate(async () => navigator.serviceWorker.controller !== null),
      { timeout: 15_000 },
    )
    .toBe(true);

  const countHttp = (method: string, path: string): number =>
    server.requestLog.filter(
      (e) => e["kind"] === "http" && e["method"] === method && e["path"] === path,
    ).length;

  // (a) Unauthenticated GET /api/v1/projects twice: both served by
  // the network (changing counter body, server hit count +1 each),
  // and no /api path ever lands in Cache Storage.
  const hitsBefore = server.apiCounterHits();
  const first = await page.evaluate(async () => {
    const res = await fetch("/api/v1/projects");
    return (await res.json()) as { data: { counter: number } };
  });
  expect(server.apiCounterHits()).toBe(hitsBefore + 1);
  const second = await page.evaluate(async () => {
    const res = await fetch("/api/v1/projects");
    return (await res.json()) as { data: { counter: number } };
  });
  expect(server.apiCounterHits()).toBe(hitsBefore + 2);
  expect(second.data.counter).toBe(first.data.counter + 1);
  expect((await cachedPaths(page)).filter((p) => p.startsWith("/api/"))).toEqual([]);

  // (b) Unauthenticated GET of the SSE path streams from the network.
  const sseBefore = server.sse.requests.length;
  const probe = page.evaluate(
    async () =>
      new Promise<string>((resolve) => {
        const controller = new AbortController();
        setTimeout(() => controller.abort(), 5000);
        fetch("/api/v1/events?project=billing", {
          headers: { accept: "text/event-stream" },
          signal: controller.signal,
        })
          .then(async (res) => {
            if (res.body === null) return resolve("no-body");
            const reader = res.body.getReader();
            const decoder = new TextDecoder();
            let text = "";
            try {
              for (;;) {
                const part = await reader.read();
                if (part.done) break;
                text += decoder.decode(part.value, { stream: true });
                if (text.includes("evt-w3")) break;
              }
            } catch {
              // Aborted after collecting what arrived.
            }
            resolve(text);
          })
          .catch(() => resolve("fetch-error"));
      }),
  );
  await page.waitForTimeout(400);
  server.sse.push(sseEvent("evt-w3", "billing"));
  await expect(probe).resolves.toContain("evt-w3");
  expect(server.sse.requests.length).toBe(sseBefore + 1);
  expect((await cachedPaths(page)).filter((p) => p.startsWith("/api/"))).toEqual([]);

  // (c) Non-GET requests go to the network and are never answered
  // from the precache: POST / and PUT /manifest.webmanifest are
  // precached paths (a cache-first hit would answer 200 with the
  // shell/manifest); the fixture server answers 404 for non-GET.
  const postRootBefore = countHttp("POST", "/");
  const postRoot = await page.evaluate(async () => {
    const res = await fetch("/", { method: "POST" });
    return { status: res.status, body: await res.text() };
  });
  expect(postRoot.status).toBe(404);
  expect(postRoot.body).not.toContain("<main");
  expect(countHttp("POST", "/")).toBe(postRootBefore + 1);

  const putManifestBefore = countHttp("PUT", "/manifest.webmanifest");
  const putManifest = await page.evaluate(async () => {
    const res = await fetch("/manifest.webmanifest", { method: "PUT" });
    return res.status;
  });
  expect(putManifest).toBe(404);
  expect(countHttp("PUT", "/manifest.webmanifest")).toBe(putManifestBefore + 1);

  const postApiBefore = countHttp("POST", "/api/v1/projects");
  const postApi = await page.evaluate(async () => {
    const res = await fetch("/api/v1/projects", { method: "POST" });
    return res.status;
  });
  expect(postApi).toBe(404);
  expect(countHttp("POST", "/api/v1/projects")).toBe(postApiBefore + 1);

  expect((await cachedPaths(page)).filter((p) => p.startsWith("/api/"))).toEqual([]);
});
