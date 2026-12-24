// REQ-DLV-023 / AC-DLV-023 and REQ-DLV-025 / AC-DLV-025: mobile shell
// and navigation proof. Serves the real committed ui/dist build via
// serve-helper.mjs and answers /api/v1/* from fixtures held only here
// (Playwright page.route). Real-server E2E is TASK-032.
import { expect, test, type Locator, type Page } from "@playwright/test";
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { startDistServer } from "./serve-helper.mjs";

const TOKEN = "e2e-token-secret-0000";
// When true, the fixture answers every API request with 401 (runtime revocation).
let apiRevoked = false;
const LONG_HASH = "a".repeat(48) + "0123456789abcdef0123456789abcdef";

type FixtureItem = Record<string, unknown>;

const billingItems: FixtureItem[] = [
  {
    attention_key: "ATN-DLV-230001",
    task_key: "TASK-027-" + "A".repeat(70),
    title: "Checkout after pin update",
    status: "OPEN",
    reasons: [
      { code: "SPEC_DRIFT", ac_key: "AC-001" },
      { code: "GATE_FAILED", ac_key: "AC-002" },
    ],
  },
  {
    attention_key: "ATN-DLV-230002",
    task_key: "TASK-031-GATE-FAILED-0123456789ABCDEF",
    title: "Billing export evidence review",
    status: "OPEN",
    reasons: [{ code: "GATE_FAILED", ac_key: "AC-002" }],
  },
  {
    attention_key: "ATN-DLV-230003",
    task_key: "TASK-033-HIGH-RISK-0123456789",
    title: "Payout flow reviewer decision",
    status: "OPEN",
    reasons: [{ code: "LOW_RISK_REQUIRED", ac_key: "AC-003" }],
  },
  {
    attention_key: "ATN-DLV-230004",
    task_key: "TASK-034-BORDERLINE-0123456789",
    title: "Payout report scoring review",
    status: "OPEN",
    reasons: [{ code: "EVAL_BORDERLINE", ac_key: "AC-004" }],
  },
  {
    attention_key: "ATN-DLV-230005",
    task_key: "TASK-035-SIGN-OFF-0123456789",
    title: "Refund flow reviewer decision",
    status: "OPEN",
    reasons: [{ code: "HUMAN_CRITERION", ac_key: "AC-005" }],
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
      { slug: "billing", name: "Payments", stats: { open_attention: 5, by_state: {} } },
      { slug: "editorial", name: "Publishing", stats: { open_attention: 1, by_state: {} } },
      { slug: "infra-ops", name: "Runbooks", stats: { open_attention: 0, by_state: {} } },
    ],
  },
  meta: { project: null, next_cursor: null },
};

function envelope(data: unknown, project: string | null = null): string {
  return JSON.stringify({ ok: true, data, meta: { project, next_cursor: null } });
}

let server: Awaited<ReturnType<typeof startDistServer>>;

test.beforeAll(async () => {
  server = await startDistServer();
});

test.afterAll(async () => {
  await server.close();
});

async function installApiFixtures(page: Page): Promise<void> {
  await page.route("**/api/v1/**", async (route) => {
    const request = route.request();
    await route.request().allHeaders();
    if (apiRevoked) {
      await route.fulfill({
        status: 401,
        contentType: "application/json",
        body: JSON.stringify({
          ok: false,
          error: { code: "UNAUTHORIZED", message: "unauthorized" },
        }),
      });
      return;
    }
    const auth = request.headers()["authorization"];
    const url = new URL(request.url());
    if (auth !== `Bearer ${TOKEN}`) {
      await route.fulfill({
        status: 401,
        contentType: "application/json",
        body: JSON.stringify({
          ok: false,
          error: { code: "UNAUTHORIZED", message: "unauthorized" },
        }),
      });
      return;
    }
    const path = url.pathname;
    const json = async (body: string) =>
      route.fulfill({ status: 200, contentType: "application/json", body });
    if (path === "/api/v1/projects") return json(JSON.stringify(projectsBody));
    const attentionMatch = path.match(
      /^\/api\/v1\/projects\/([^/]+)\/attention\/([^/]+)$/,
    );
    if (attentionMatch) {
      const slug = decodeURIComponent(attentionMatch[1] ?? "");
      const key = decodeURIComponent(attentionMatch[2] ?? "");
      const item = [...billingItems, ...editorialItems].find(
        (row) => row["attention_key"] === key,
      );
      return json(
        envelope({
          attention_key: key,
          task_key: item?.["task_key"],
          title: item?.["title"],
          status: "OPEN",
          reasons: item?.["reasons"],
          project: slug,
          task: {
            task_key: item?.["task_key"],
            title: item?.["title"],
            spec_key: "SPEC-001",
            rev: 2,
            artifact_uri: `artifact-${key}.tar`,
            artifact_hash: LONG_HASH,
          },
          attestations: [],
        }, slug),
      );
    }
    const listMatch = path.match(/^\/api\/v1\/projects\/([^/]+)\/(attention|specs|tasks|grants)$/);
    if (listMatch) {
      const slug = decodeURIComponent(listMatch[1] ?? "");
      const kind = listMatch[2];
      if (kind === "attention") {
        const items = slug === "editorial" ? editorialItems : billingItems;
        return json(envelope({ items }, slug));
      }
      if (kind === "specs") {
        return json(
          envelope(
            { specs: [{ spec_key: "SPEC-001", title: "Payments intent", rev: 2, state: "APPROVED" }] },
            slug,
          ),
        );
      }
      if (kind === "tasks") {
        return json(
          envelope({ tasks: [{ task_key: "TASK-001", title: "Build checkout", state: "READY" }] }, slug),
        );
      }
      return json(
        envelope({ grants: [{ grant_key: "GRT-001", task_key: "TASK-001", mode: "AUTO" }] }, slug),
      );
    }
    const projectMatch = path.match(/^\/api\/v1\/projects\/([^/]+)$/);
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

async function watch(page: Page): Promise<{
  consoleErrors: string[];
  pageErrors: string[];
  crossOrigin: string[];
}> {
  const bag = { consoleErrors: [] as string[], pageErrors: [] as string[], crossOrigin: [] as string[] };
  const origin = new URL(server.base).origin;
  page.on("console", (msg) => {
    if (msg.type() === "error") bag.consoleErrors.push(msg.text());
  });
  page.on("pageerror", (err) => bag.pageErrors.push(String(err)));
  page.on("request", (req) => {
    try {
      if (new URL(req.url()).origin !== origin) bag.crossOrigin.push(req.url());
    } catch {
      bag.crossOrigin.push(req.url());
    }
  });
  return bag;
}

async function signIn(page: Page, token: string = TOKEN): Promise<void> {
  await page.getByRole("textbox", { name: /access token/i }).fill(token);
  await page.getByRole("button", { name: /sign in/i }).click();
}

async function openSignedIn(page: Page): Promise<void> {
  await installApiFixtures(page);
  await page.goto(`${server.base}/#/attention`);
  await expect(page.getByText(/signed out/i).first()).toBeVisible();
  await signIn(page);
  await expect(page.getByRole("listitem")).toHaveCount(5, { timeout: 10_000 });
}

async function expectNoHorizontalOverflow(page: Page, width: number): Promise<void> {
  const metrics = await page.evaluate(() => ({
    docScroll: document.documentElement.scrollWidth,
    docClient: document.documentElement.clientWidth,
    bodyScroll: document.body.scrollWidth,
    bodyClient: document.body.clientWidth,
  }));
  expect(metrics.docScroll).toBeLessThanOrEqual(width);
  expect(metrics.docClient).toBeLessThanOrEqual(width);
  expect(metrics.bodyScroll).toBeLessThanOrEqual(metrics.bodyClient);
}

async function expectControlInViewport(
  locator: Locator,
  width: number,
  label: string,
): Promise<void> {
  const box = await locator.boundingBox();
  expect(box, `${label} bounding box at ${width}px`).not.toBeNull();
  const b = box as { x: number; y: number; width: number; height: number };
  expect(b.width, `${label} width >= 44 at ${width}px`).toBeGreaterThanOrEqual(44);
  expect(b.height, `${label} height >= 44 at ${width}px`).toBeGreaterThanOrEqual(44);
  expect(b.x, `${label} left edge at ${width}px`).toBeGreaterThanOrEqual(0);
  expect(b.x + b.width, `${label} right edge at ${width}px`).toBeLessThanOrEqual(width);
  expect(b.y, `${label} top edge at ${width}px`).toBeGreaterThanOrEqual(0);
}

test("AC-DLV-023 Attention first: five complete rows at 390x844 and widths 360/390/430 (REQ-DLV-023)", async ({ page }) => {
  await openSignedIn(page);
  const nav = page.getByRole("navigation", { name: /primary/i });
  const labels = await nav.getByRole("link").allInnerTexts();
  expect(labels.map((s) => s.split("\n").pop()?.trim())).toEqual(["Attention", "Specs", "Tasks", "Ledger", "Pulse"]);
  await expect(nav.getByRole("link", { name: /attention/i })).toHaveAttribute("aria-current", "page");
  await expect(page.getByRole("heading", { name: "Attention", level: 1 })).toBeVisible();

  const rows = page.getByRole("listitem");
  await expect(rows).toHaveCount(5);
  // Hand-written labels from 04-web-ui-mockups UI Copy Mapping. The
  // fixture titles deliberately contain none of these phrases, so the
  // label can only come from the REASON_LABELS mapping in main.ts.
  const expectedReasons = [
    "Spec changed +1",
    "Check failed",
    "High risk",
    "Borderline score",
    "Needs sign-off",
  ];
  for (let i = 0; i < 5; i += 1) {
    const row = rows.nth(i);
    const item = billingItems[i] as FixtureItem;
    await expect(row.locator(".row-reason")).toHaveText(expectedReasons[i] ?? "");
    await expect(row.locator(".row-title")).toHaveText(String(item["title"]));
    await expect(row).toContainText(String(item["task_key"]));
    await expect(row).toContainText(String(item["attention_key"]));
  }

  for (const width of [360, 390, 430]) {
    await page.setViewportSize({ width, height: 844 });
    await expect(rows).toHaveCount(5);
    const overflow = await page.evaluate(() => ({
      docScroll: document.documentElement.scrollWidth,
      docClient: document.documentElement.clientWidth,
      bodyScroll: document.body.scrollWidth,
      bodyClient: document.body.clientWidth,
    }));
    expect(overflow.docScroll).toBeLessThanOrEqual(overflow.docClient);
    expect(overflow.bodyScroll).toBeLessThanOrEqual(overflow.bodyClient);
  }

  await page.setViewportSize({ width: 390, height: 844 });
  for (let i = 0; i < 5; i += 1) {
    const box = await rows.nth(i).boundingBox();
    expect(box, `row ${i} box`).not.toBeNull();
    expect((box as { y: number; height: number }).y + (box as { y: number; height: number }).height).toBeLessThanOrEqual(844);
    expect((box as { x: number; width: number }).x + (box as { x: number; width: number }).width).toBeLessThanOrEqual(390);
    expect((box as { height: number }).height).toBeGreaterThanOrEqual(44);
  }
});

test("AC-DLV-023 five destinations navigate and Back returns between destinations (REQ-DLV-023)", async ({ page }) => {
  await openSignedIn(page);
  const nav = page.getByRole("navigation", { name: /primary/i });
  await expect(nav.getByRole("link")).toHaveCount(5);

  for (const name of ["Specs", "Tasks", "Ledger", "Pulse"]) {
    await nav.getByRole("link", { name: new RegExp(name, "i") }).click();
    await expect(page.getByRole("heading", { name, level: 1 })).toBeVisible();
    await expect(nav.getByRole("link", { name: new RegExp(name, "i") })).toHaveAttribute("aria-current", "page");
    expect(page.url()).toContain(`#/${name.toLowerCase()}`);
  }
  await page.goBack();
  await expect(page.getByRole("heading", { name: "Ledger", level: 1 })).toBeVisible();
  await page.goBack();
  await expect(page.getByRole("heading", { name: "Tasks", level: 1 })).toBeVisible();
});

test("AC-DLV-023 decision slip opens full-page and Back returns to the filtered list at 360/390/430 (REQ-DLV-023)", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openSignedIn(page);
  const slip = page.getByTestId("decision-slip");
  const backButton = page.getByRole("button", { name: /^back$/i });

  for (const width of [360, 390, 430]) {
    await page.setViewportSize({ width, height: 844 });
    const firstRow = page.getByRole("listitem").first();
    await expect(firstRow).toBeVisible();
    await firstRow.getByRole("button").click();
    await expect(slip).toBeVisible();
    await expect(page.getByRole("heading", { name: /checkout after pin update/i }).first()).toBeVisible();
    await expect(slip).toContainText(LONG_HASH);
    await expect(slip).toContainText("SPEC-001");
    expect(page.url()).toContain("#/attention/ATN-DLV-230001");
    await expectControlInViewport(backButton, width, "Back button");
    await backButton.click();
    await expect(page.getByRole("heading", { name: "Attention", level: 1 })).toBeVisible();
    await expect(page.getByRole("listitem")).toHaveCount(5);
    await expectNoHorizontalOverflow(page, width);

    // Browser Back through the slip route as well, at the same width.
    await page.getByRole("listitem").first().getByRole("button").click();
    await expect(slip).toBeVisible();
    await expectControlInViewport(backButton, width, "Back button (browser-back leg)");
    await page.goBack();
    await expect(page.getByRole("heading", { name: "Attention", level: 1 })).toBeVisible();
    await expect(page.getByRole("listitem")).toHaveCount(5);
    await expectNoHorizontalOverflow(page, width);
  }
});

test("AC-DLV-023 project switcher opens, changes project, and closes at 360/390/430 (REQ-DLV-023)", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openSignedIn(page);
  const panel = page.getByTestId("project-switcher-panel");

  for (const width of [360, 390, 430]) {
    await page.setViewportSize({ width, height: 844 });
    const switcher = page.getByRole("button", { name: /billing/i }).first();
    await expect(switcher).toBeVisible();
    await expectControlInViewport(switcher, width, "project switcher");
    await switcher.click();
    await expect(panel).toBeVisible();
    for (const slug of ["billing", "editorial", "infra-ops"]) {
      const option = panel.getByRole("button", { name: new RegExp(slug, "i") });
      await expect(option).toBeVisible();
      await expectControlInViewport(option, width, `project option ${slug}`);
    }
    await expectNoHorizontalOverflow(page, width);

    // Escape closes without switching.
    await page.keyboard.press("Escape");
    await expect(panel).toBeHidden();
    await expect(page.getByRole("button", { name: /billing/i }).first()).toBeVisible();
    await expectNoHorizontalOverflow(page, width);

    await switcher.click();
    await expect(panel).toBeVisible();
    await panel.getByRole("button", { name: /editorial/i }).click();
    await expect(panel).toBeHidden();
    await expect(page.getByRole("button", { name: /editorial/i }).first()).toBeVisible();
    await expectControlInViewport(
      page.getByRole("button", { name: /editorial/i }).first(),
      width,
      "project switcher after switch",
    );
    // Switching drops the bearer (04 §3): sign in again for the new project.
    await expect(page.getByText(/signed out/i).first()).toBeVisible();
    await signIn(page);
    await expect(page.getByRole("listitem")).toHaveCount(1);
    await expect(page.getByRole("listitem").first()).toContainText("ATN-DLV-240001");
    await expect(page.getByRole("listitem").first().locator(".row-reason")).toHaveText("Needs sign-off");
    await expectNoHorizontalOverflow(page, width);

    // Switch back to billing so the next width starts from the same state.
    await page.getByRole("button", { name: /editorial/i }).first().click();
    await expect(panel).toBeVisible();
    await panel.getByRole("button", { name: /billing/i }).click();
    await expect(panel).toBeHidden();
    await expect(page.getByText(/signed out/i).first()).toBeVisible();
    await signIn(page);
    await expect(page.getByRole("listitem")).toHaveCount(5);
    await expectNoHorizontalOverflow(page, width);
  }
});

test("AC-DLV-023 401 shows signed-out state and token is never persisted (REQ-DLV-023)", async ({ page }) => {
  await installApiFixtures(page);
  await page.goto(`${server.base}/#/attention`);
  await expect(page.getByText(/signed out/i).first()).toBeVisible();

  await signIn(page, "wrong-token-0000");
  await expect(page.getByText(/signed out/i).first()).toBeVisible();
  await expect(page.getByRole("listitem")).toHaveCount(0);

  await signIn(page);
  await expect(page.getByRole("listitem")).toHaveCount(5);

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
    const dbNames =
      "databases" in window
        ? (await (window.indexedDB as IDBFactory & { databases?: () => Promise<{ name: string }[]> }).databases?.()) ?? []
        : [];
    for (const db of dbNames) {
      if (db.name.includes(token)) hits.push("indexeddb-name");
    }
    if (window.caches) {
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
    }
    return hits;
  }, TOKEN);
  expect(leaked).toEqual([]);
  expect(page.url()).not.toContain(TOKEN);
});

test("AC-DLV-023 signed-in session revoked at runtime shows signed-out and clears the token (REQ-DLV-023)", async ({ page }) => {
  const apiAuthHeaders: (string | undefined)[] = [];
  page.on("request", (req) => {
    if (req.url().includes("/api/v1/")) {
      apiAuthHeaders.push(req.headers()["authorization"]);
    }
  });
  await openSignedIn(page);
  await expect(page.getByRole("listitem")).toHaveCount(5);
  // Sanity: signed-in list requests carried the bearer.
  expect(apiAuthHeaders).toContain(`Bearer ${TOKEN}`);

  apiRevoked = true;
  try {
    // Next list GET (Tasks destination) now returns 401.
    await page.getByRole("navigation", { name: /primary/i }).getByRole("link", { name: /tasks/i }).click();
    await expect(page.getByText(/signed out/i).first()).toBeVisible();
    await expect(page.getByRole("listitem")).toHaveCount(0);

    // Token cleared: navigating while signed out issues no authenticated request.
    const before = apiAuthHeaders.length;
    await page.getByRole("navigation", { name: /primary/i }).getByRole("link", { name: /specs/i }).click();
    await page.waitForTimeout(300);
    const afterAuth = apiAuthHeaders.slice(before).filter((h) => h !== undefined);
    expect(afterAuth).toEqual([]);
  } finally {
    apiRevoked = false;
  }

  // Recovery: signing in again (fresh token entry) re-authenticates.
  // The current hash is #/specs from the signed-out navigation above,
  // so the authenticated Specs load renders its single fixture row.
  await signIn(page);
  await expect(page.getByRole("heading", { name: "Specs", level: 1 })).toBeVisible();
  await expect(page.getByText(/signed out/i).first()).toBeHidden();
  await expect(page.getByRole("listitem")).toHaveCount(1);
});

test("AC-DLV-025 exact hashed routes match dist manifest and no remote assets (REQ-DLV-025)", async ({ request }) => {
  const html = await (await request.get(`${server.base}/`)).text();
  const refs = [...html.matchAll(/(?:href|src)="(\/assets\/[^"]+)"/g)].map((m) => m[1] ?? "");
  expect(refs.length).toBeGreaterThanOrEqual(2);
  for (const ref of refs) {
    expect(ref).toMatch(/^\/assets\/[0-9a-f]{64}\.(js|css)$/);
    const res = await request.get(`${server.base}${ref}`);
    expect(res.status()).toBe(200);
  }
  expect(html).not.toMatch(/https?:\/\//);

  const distDir = join(process.cwd(), "dist");
  const manifest = JSON.parse(await readFile(join(distDir, "manifest.json"), "utf8")) as {
    files: { path: string; br?: object; gzip?: object }[];
  };
  const manifestPaths = manifest.files.map((f) => f.path).sort();
  // Compressed representations are part of the exact disk inventory,
  // but only identity paths can be linked from the shell.
  const diskPaths = manifest.files.flatMap(({ path, br, gzip }) => [
    path,
    ...(br ? [path + ".br"] : []),
    ...(gzip ? [path + ".gz"] : []),
  ]);
  const onDisk: string[] = [];
  async function walk(dir: string, prefix = ""): Promise<void> {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) await walk(join(dir, entry.name), rel);
      else if (rel !== "manifest.json") onDisk.push(rel);
    }
  }
  await walk(distDir);
  expect(onDisk.sort()).toEqual(diskPaths.sort());
  for (const ref of refs) {
    expect(manifestPaths).toContain(ref.replace(/^\//, ""));
  }
});

test("AC-DLV-023 no console errors, no cross-origin requests, reduced motion honored (REQ-DLV-023)", async ({ page }) => {
  const bag = await watch(page);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await openSignedIn(page);
  await page.getByRole("listitem").first().getByRole("button").click();
  const slip = page.getByTestId("decision-slip");
  await expect(slip).toBeVisible();
  const transitionDuration = await slip.evaluate((el) => getComputedStyle(el).transitionDuration);
  expect(transitionDuration).toBe("0s");
  await page.getByRole("button", { name: /^back$/i }).click();
  await expect(page.getByRole("listitem")).toHaveCount(5);
  expect(bag.consoleErrors).toEqual([]);
  expect(bag.pageErrors).toEqual([]);
  expect(bag.crossOrigin).toEqual([]);
});
