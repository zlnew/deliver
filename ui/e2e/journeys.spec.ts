import { test, expect } from "@playwright/test";
import { spawn, execFileSync, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { startDistServer } from "./serve-helper.mjs";

const binary = resolve(process.env.CARGO_TARGET_DIR ?? "../target", "debug/deliver");
const hash = "b".repeat(64);

test("REQ/AC-DLV-011/014/020/024: offline snapshot, replay, review and approve on the real daemon", async ({ page, context }) => {
  test.setTimeout(60_000);
  const dir = mkdtempSync(join(tmpdir(), "journey-"));
  const options = { cwd: dir, env: { DELIVER_PROJECT: "billing", DELIVER_ACTOR: "operator" } };
  const db = join(dir, "test.db");
  const cli = (args: string) => JSON.parse(execFileSync(binary, ["--json", "--db", db, ...args.split(" ")],
    { ...options, encoding: "utf8", timeout: 10_000, killSignal: "SIGKILL" })).data;
  let daemon: ChildProcess | undefined;
  async function start(bind = "127.0.0.1:0") {
    daemon = spawn(binary, ["serve", "--db", db, "--bind", bind, "--no-webhooks"],
      { ...options, stdio: ["ignore", "ignore", "pipe"], timeout: 55_000, killSignal: "SIGKILL" });
    const lines = createInterface({ input: daemon.stderr! });
    const [line] = await once(lines, "line", { signal: AbortSignal.timeout(10_000) });
    expect(line).toMatch(/^listening on http:\/\/127\.0\.0\.1:\d+$/);
    return line.slice("listening on ".length);
  }
  async function stop() {
    if (!daemon || daemon.exitCode !== null || daemon.signalCode !== null) return;
    const exit = once(daemon, "exit", { signal: AbortSignal.timeout(5_000) });
    daemon.kill("SIGKILL");
    await exit;
  }
  try {
    cli("project create billing --name Billing");
    cli("spec create --title Refund --content policy");
    cli("req add SPEC-001 --rev 1 --title Policy --body refund");
    cli("ac add REQ-001 --kind DETERMINISTIC --description Tests");
    cli("ac add REQ-001 --kind EVAL --description Quality --threshold 0.90 --borderline-min 0.85");
    cli("spec approve SPEC-001 --rev 1 --confirm");
    for (const [task, risk] of [["TASK-001", "low"], ["TASK-002", "high"]]) {
      cli("task create --spec SPEC-001 --rev 1 --title Refund --risk " + risk + " --criteria AC-001,AC-002");
      cli("task ready " + task);
      cli("dispatch " + task);
      cli("task claim " + task);
      cli("task submit " + task + " --artifact-uri urn:refund --artifact-hash " + hash);
      cli("attest " + task + " --criterion AC-001 --artifact-hash " + hash + " --status PASS");
    }
    cli("attest TASK-001 --criterion AC-002 --artifact-hash " + hash + " --status PASS --score 0.94");
    const cursor = cli("events --limit 200").events.at(-1).event_id;
    const base = await start();
    // Compare embedded assets with the dist helper, never use its fixture API.
    const dist = await startDistServer();
    try {
      const html = async (url: string) => (await page.request.get(url, { timeout: 5000 })).text();
      expect(await html(base)).toBe(await html(dist.base));
    } finally {
      await dist.close();
    }

    // Observe decoded network chunks from the app's actual streaming worker.
    // A fresh GET alone can repaint the list; that would not prove SSE replay.
    await page.addInitScript(() => {
      const chunks: string[] = [];
      Object.assign(window, { chunks });
      window.Worker = class extends Worker {
        constructor(url: string | URL, options?: WorkerOptions) {
          super(url, options);
          this.addEventListener("message", ({ data }) => {
            if (data.type === "chunk") chunks.push(data.text);
          });
        }
      };
    });
    const wire = () => page.evaluate(() => (window as Window & { chunks: string[] }).chunks.join(""));
    const live = page.locator("#verify-chain-button");
    await page.goto(base + "/#/ledger");
    await expect(live).toBeEnabled({ timeout: 15_000 });
    await expect(page.locator("#ledger-view")).toContainText("GRT-001");
    await expect(page.locator("#ledger-view")).toContainText(/auto/i);
    await expect.poll(wire).toContain(cursor);
    await page.evaluate(async () => { await navigator.serviceWorker.ready; });
    await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true);
    await page.goto(base + "/#/attention");
    await expect.poll(() => page.evaluate(() => new Promise<string | null>((done, reject) => {
      const open = indexedDB.open("deliver-offline", 1);
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const db = open.result;
        const rows = db.transaction("snapshots").objectStore("snapshots").getAll();
        rows.onerror = () => reject(rows.error);
        rows.onsuccess = () => done(rows.result.find(row => row.slug === "billing")?.lastEventId ?? null);
        db.close();
      };
    })), { timeout: 15_000 }).toBe(cursor);
    await stop();
    await expect(page.getByTestId("offline-banner")).toHaveText(/Offline · last synced .*read only/i);
    await context.setOffline(true);
    await page.reload();
    await expect(page.getByTestId("offline-banner")).toHaveText(/Offline · last synced .*read only/i);
    await expect(live).toBeDisabled();
    const result = cli("attest TASK-002 --criterion AC-002 --artifact-hash " + hash + " --status BORDERLINE --score 0.87");
    expect(result.task_state).toBe("NEEDS_ATTENTION");
    const events = cli("events --limit 200").events;
    const opened = events.find((e: { type: string }) => e.type === "attention.opened");
    expect(opened.entity_key).toBe("ATN-001");
    expect(await start(new URL(base).host)).toBe(base);
    const replay = context.waitForEvent("request", {
      predicate: r => r.url().startsWith(base + "/api/v1/events?") && r.headers()["last-event-id"] === cursor,
      timeout: 10_000,
    });
    await Promise.all([replay, (async () => {
      await context.setOffline(false);
      await page.locator("#offline-retry-button").click({ timeout: 5_000 });
    })()]);
    await expect(live).toBeEnabled();
    await expect.poll(wire).toContain(opened.event_id);
    expect(await wire()).toContain("attention.opened");
    expect(await wire()).not.toContain(cursor);
    await page.goto(base + "/#/attention/ATN-001");
    const slip = page.getByTestId("decision-slip");
    await expect(slip).toContainText(hash);
    await expect(slip).toContainText("urn:refund");
    await expect(slip).toContainText("0.87");
    expect(cli("attention show ATN-001").reasons.map((r: { code: string }) => r.code).sort())
      .toEqual(["EVAL_BORDERLINE", "LOW_RISK_REQUIRED"]);
    await page.getByRole("button", { name: "Approve and finish" }).click();
    const dialog = page.getByRole("dialog").last();
    await expect(dialog).toContainText("TASK-002");
    expect(cli("grant list").grants).toHaveLength(1);
    const resolved = page.waitForResponse(r => r.url().endsWith("/attention/ATN-001/resolve"));
    await dialog.getByRole("button", { name: "Confirm", exact: true }).click();
    const response = await resolved;
    expect(response.ok()).toBe(true);
    expect(response.request().postDataJSON()).toEqual({ decision: "APPROVE", confirm: true });
    await expect(slip).toBeHidden();
    expect(cli("grant show GRT-002")).toMatchObject({ mode: "HUMAN_APPROVED", task_key: "TASK-002" });
    expect(cli("grant verify --all")).toEqual({ verified: 2 });
  } finally {
    try { await stop(); } finally { rmSync(dir, { recursive: true, force: true }); }
  }
});
