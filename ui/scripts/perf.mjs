// Performance acceptance (REQ-DLV-025 / AC-DLV-025, TASK-034).
//
// Design contract (docs/design/deliver-v1/08-tech-stack-and-rdd-tdd-edd.md
// §3 item 6 and docs/design/deliver-v1/04-web-ui-mockups.md §5 lines
// 165-174): for the first 50 rows use 20 runs, 390px phone, 4x CPU
// throttle, 10 Mbps / 50 ms RTT, p75 per metric: cold FCP <= 1.0 s,
// LCP <= 1.8 s, warm offline shell <= 500 ms, SSE receipt to row
// paint <= 100 ms, INP <= 200 ms, CLS <= 0.1. Record traces, not
// just Lighthouse grades; Lighthouse is supporting evidence only
// and is NOT used here. The byte budgets in
// ui/scripts/check-budgets.mjs are a separate gate (TASK-031).
//
// This script drives the REAL built `deliver serve` binary:
//   * default: builds target/debug/deliver if missing
//     (`cargo build --locked -p deliver-cli`), seeds a temp DB with
//     the first 50 rows (one project, one approved spec, 50 READY
//     tasks) through the real CLI, starts the binary on an
//     ephemeral loopback port, and measures with Chromium from the
//     already-installed @playwright/test (no new browser downloads;
//     DELIVER_BROWSER_PATH overrides the executable when set).
//   * BASE_URL=http://127.0.0.1:<port>: measure an already-running
//     server instead (it must already hold the same seeded fixture:
//     project `perfproj`, spec `SPEC-001`, titles "Perf task N").
//
// One warm-up cold run is performed and not counted; none of the
// 20 measured runs per metric is discarded. Raw per-run values and
// timing entries go to a compact JSON report (default: a fresh
// temp directory outside the repo; override with --report PATH or
// PERF_REPORT_PATH) plus a full CDP trace of the first measured
// cold run next to it. Nothing large is written into the repo.
// A summary table (metric, p75, ceiling, margin) is printed.
// Exit 0 = every p75 within ceiling; 1 = a threshold miss or a
// failed measurement; 2 = usage/setup error.
//
// Fixture mode for unit tests: `--fixture runs.json` reads
// {coldFcpMs:[...], coldLcpMs:[...], warmOfflineMs:[...],
//  sseToRowPaintMs:[...], inpMs:[...], cls:[...]} (or nested under
// `runs`), evaluates the same thresholds, prints the table, and
// exits 0/1 accordingly. No browser or server is started.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

// --- Design §4 profile and thresholds (named constants, 08 §3.6 / 04 §5) ---
export const PROFILE = Object.freeze({
  viewport: Object.freeze({ width: 390, height: 844 }),
  cpuThrottlingRate: 4,
  downloadThroughputMbps: 10,
  uploadThroughputMbps: 10,
  rttMs: 50,
  runs: 20,
  warmupRuns: 1,
  seededRows: 50,
  reference:
    "docs/design/deliver-v1/08-tech-stack-and-rdd-tdd-edd.md section 3 item 6; docs/design/deliver-v1/04-web-ui-mockups.md section 5",
});
export const COLD_FCP_MAX_MS = 1000;
export const COLD_LCP_MAX_MS = 1800;
export const WARM_OFFLINE_SHELL_MAX_MS = 500;
export const SSE_TO_ROW_PAINT_MAX_MS = 100;
export const INP_MAX_MS = 200;
export const CLS_MAX = 0.1;
export const METRICS = Object.freeze([
  Object.freeze({ id: "coldFcpMs", label: "Cold FCP", unit: "ms", max: COLD_FCP_MAX_MS }),
  Object.freeze({ id: "coldLcpMs", label: "Cold LCP", unit: "ms", max: COLD_LCP_MAX_MS }),
  Object.freeze({ id: "warmOfflineMs", label: "Warm offline shell", unit: "ms", max: WARM_OFFLINE_SHELL_MAX_MS }),
  Object.freeze({ id: "sseToRowPaintMs", label: "SSE receipt -> row paint", unit: "ms", max: SSE_TO_ROW_PAINT_MAX_MS }),
  Object.freeze({ id: "inpMs", label: "INP", unit: "ms", max: INP_MAX_MS }),
  Object.freeze({ id: "cls", label: "CLS", unit: "score", max: CLS_MAX }),
]);

export class UsageError extends Error {
  constructor(message) {
    super(message);
    this.name = "UsageError";
    this.exitCode = 2;
  }
}

// Nearest-rank p75: the value at rank ceil(0.75 * n) in ascending
// order (the 15th of 20 runs). Deterministic, no interpolation.
export function percentile75(values) {
  if (!Array.isArray(values) || values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.max(1, Math.ceil(0.75 * sorted.length));
  return sorted[rank - 1];
}

export function evaluateRuns(runsByMetric = {}) {
  const rows = [];
  for (const metric of METRICS) {
    const values = runsByMetric[metric.id];
    // Exactly the design's 20 measured runs (S6): any other count
    // is a failed measurement, never silently accepted.
    const valid =
      Array.isArray(values) && values.length === PROFILE.runs &&
      values.every((v) => typeof v === "number" && Number.isFinite(v) && v >= 0);
    if (!valid) {
      rows.push({ ...metric, ceiling: metric.max, p75: null, margin: null, pass: false, n: Array.isArray(values) ? values.length : 0, min: null, max: null });
      continue;
    }
    const p75 = percentile75(values);
    rows.push({
      ...metric,
      ceiling: metric.max,
      p75,
      margin: metric.max - p75,
      pass: p75 <= metric.max,
      n: values.length,
      min: Math.min(...values),
      max: Math.max(...values),
    });
  }
  return rows;
}

export function formatSummary(rows) {
  const lines = ["metric                       p75        ceiling    margin     n    min        max        result"];
  for (const row of rows) {
    const fmt = (v, unit) => (v === null || v === undefined ? "-" : `${Math.round(v * 100) / 100}${unit === "ms" ? "ms" : ""}`);
    lines.push(
      `${row.label.padEnd(28)} ${fmt(row.p75, row.unit).padStart(9)} ${fmt(row.ceiling ?? row.max, row.unit).padStart(9)} ${fmt(row.margin, row.unit).padStart(9)} ${String(row.n).padStart(3)} ${fmt(row.min, row.unit).padStart(9)} ${fmt(row.max, row.unit).padStart(9)} ${row.pass ? "PASS" : "FAIL"}`,
    );
  }
  return lines.join("\n");
}

export function buildReport({ generatedAt, baseUrl, spawnedServer, binaryName, slug, runs, rows, traces, warmup }) {
  const clean = (values) => (Array.isArray(values) ? values.map((v) => Math.round(v * 1000) / 1000) : values);
  return {
    contract: "REQ-DLV-025 / AC-DLV-025 (TASK-034 performance acceptance)",
    profile: { ...PROFILE },
    generatedAt,
    baseUrl,
    server: { spawned: spawnedServer, binary: binaryName, slug },
    warmup: warmup ?? null,
    runs: {
      coldFcpMs: clean(runs.coldFcpMs),
      coldLcpMs: clean(runs.coldLcpMs),
      warmOfflineMs: clean(runs.warmOfflineMs),
      sseToRowPaintMs: clean(runs.sseToRowPaintMs),
      inpMs: clean(runs.inpMs),
      cls: clean(runs.cls),
    },
    summary: rows.map((r) => ({ id: r.id, label: r.label, p75: r.p75, ceiling: r.ceiling ?? r.max, margin: r.margin, pass: r.pass, n: r.n, min: r.min, max: r.max })),
    traces,
    pass: rows.every((r) => r.pass),
  };
}

export function parseArgs(argv, env = process.env) {
  const out = { fixture: null, report: null, binary: null, help: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") out.help = true;
    else if (arg === "--fixture") out.fixture = argv[++i] ?? null;
    else if (arg === "--report") out.report = argv[++i] ?? null;
    else if (arg === "--binary") out.binary = argv[++i] ?? null;
    else throw new UsageError(`unknown argument: ${arg}`);
    if ((arg === "--fixture" || arg === "--report" || arg === "--binary") && out[arg.slice(2)] === null) {
      throw new UsageError(`${arg} requires a value`);
    }
  }
  out.report = out.report ?? env.PERF_REPORT_PATH ?? null;
  out.binary = out.binary ?? env.PERF_BINARY ?? null;
  out.baseUrl = env.BASE_URL ?? null;
  out.slug = env.PERF_PROJECT_SLUG ?? "perfproj";
  return out;
}

function parseBaseUrl(value) {
  if (value === null || value === undefined || String(value).trim() === "") return null;
  let url;
  try { url = new URL(value); } catch { throw new UsageError("BASE_URL is not a valid URL"); }
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new UsageError("BASE_URL must use http or https");
  if (url.username || url.password) throw new UsageError("BASE_URL must not carry credentials");
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  const loopback = host === "localhost" || host === "::1" || host.split(".").length === 4 && host.split(".")[0] === "127";
  if (!loopback) throw new UsageError("BASE_URL must be a loopback host");
  if (url.pathname !== "/" && url.pathname !== "") throw new UsageError("BASE_URL must be an origin (no path)");
  return url.origin;
}

const scriptDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(scriptDir, "../..");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function runCli(binary, args, { timeoutMs = 60_000 } = {}) {
  const res = spawnSync(binary, args, { encoding: "utf8", timeout: timeoutMs, maxBuffer: 8 * 1024 * 1024 });
  if (res.error) throw new Error(`cli ${args.join(" ")}: ${res.error.message}`);
  if (res.status !== 0) throw new Error(`cli ${args.join(" ")} exited ${res.status}: ${(res.stderr ?? "").slice(0, 300)}`);
  try { return JSON.parse(res.stdout); } catch { throw new Error(`cli ${args.join(" ")} returned non-JSON`); }
}

function seedFixture(binary, dbPath, slug, rows) {
  const base = ["--db", dbPath, "--project", slug, "--json"];
  runCli(binary, ["--db", dbPath, "--json", "init"]);
  runCli(binary, ["--db", dbPath, "--json", "project", "create", slug, "--name", "Perf Project"]);
  const spec = runCli(binary, [...base, "spec", "create", "--title", "Perf spec", "--content", "Perf fixture content for measurement rows only."]);
  const specKey = spec.data.spec_key;
  const req = runCli(binary, [...base, "req", "add", specKey, "--rev", "1", "--title", "Perf requirement", "--body", "First fifty rows fixture."]);
  const reqKey = req.data.req_key;
  const ac = runCli(binary, [...base, "ac", "add", reqKey, "--kind", "SPEC", "--description", "Perf row renders"]);
  const acKey = ac.data.ac_keys[0];
  runCli(binary, [...base, "spec", "approve", specKey, "--rev", "1", "--confirm"]);
  const taskKeys = [];
  for (let i = 1; i <= rows; i += 1) {
    const created = runCli(binary, [...base, "task", "create", "--spec", specKey, "--rev", "1", "--title", `Perf task ${i}`, "--risk", "low", "--criteria", acKey]);
    const key = created.data.task_keys[0];
    taskKeys.push(key);
    runCli(binary, [...base, "task", "ready", key]);
  }
  return { specKey, acKey, taskKeys };
}

function createTask(binary, dbPath, opts, title) {
  const serverArgs = opts.baseUrlForCli
    ? ["--server", opts.baseUrlForCli, "--project", opts.slug, "--json"]
    : ["--db", dbPath, "--project", opts.slug, "--json"];
  const created = runCli(binary, [...serverArgs, "task", "create", "--spec", opts.specKey, "--rev", "1", "--title", title, "--risk", "low", "--criteria", opts.acKey]);
  return created.data.task_keys[0];
}

function freePort() {
  return new Promise((resolvePromise, reject) => {
    const srv = createServer();
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const port = srv.address().port;
      srv.close(() => resolvePromise(port));
    });
  });
}

async function waitForHealth(base, deadlineMs = 30_000) {
  const start = Date.now();
  while (Date.now() - start < deadlineMs) {
    try {
      const res = await fetch(`${base}/api/v1/health`, { signal: AbortSignal.timeout(2000) });
      if (res.ok) return true;
    } catch { /* retry until deadline */ }
    await sleep(200);
  }
  return false;
}

const COLLECTOR_INIT = () => {
  window.__perf = { fcp: null, lcp: [], cls: 0, nav: null, shifts: 0 };
  try {
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) {
        if (e.name === "first-contentful-paint") window.__perf.fcp = e.startTime;
      }
    }).observe({ type: "paint", buffered: true });
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) window.__perf.lcp.push(Math.round(e.startTime * 1000) / 1000);
    }).observe({ type: "largest-contentful-paint", buffered: true });
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) {
        if (!e.hadRecentInput) { window.__perf.cls += e.value; window.__perf.shifts += 1; }
      }
    }).observe({ type: "layout-shift", buffered: true });
  } catch { /* collector unavailable: measurements fail loudly below */ }
};

// The exact CDP call list for the design §4 profile, built only
// from PROFILE so unit tests can pin the throttle values.
export function buildCdpCalls({ offline = false } = {}) {
  return [
    { method: "Network.enable", params: undefined },
    {
      method: "Network.emulateNetworkConditions",
      params: {
        offline,
        latency: PROFILE.rttMs,
        downloadThroughput: (PROFILE.downloadThroughputMbps * 1024 * 1024) / 8,
        uploadThroughput: (PROFILE.uploadThroughputMbps * 1024 * 1024) / 8,
      },
    },
    { method: "Emulation.setCPUThrottlingRate", params: { rate: PROFILE.cpuThrottlingRate } },
  ];
}

async function throttledSession(ctx, page, { offline = false } = {}) {
  const session = await ctx.newCDPSession(page);
  for (const call of buildCdpCalls({ offline })) {
    await session.send(call.method, call.params);
  }
  return session;
}

async function pollFor(page, fn, timeoutMs, label) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const value = await page.evaluate(fn).catch(() => null);
    if (value) return value;
    await sleep(100);
  }
  throw new Error(`timeout waiting for ${label}`);
}

async function measureCold(browser, base, slug, { trace = false } = {}) {
  const ctx = await browser.newContext({
    viewport: PROFILE.viewport,
    isMobile: true,
    hasTouch: true,
  });
  try {
    const page = await ctx.newPage();
    const session = await throttledSession(ctx, page);
    await page.addInitScript(COLLECTOR_INIT);
    let traceEvents = null;
    if (trace) {
      traceEvents = [];
      session.on("Tracing.dataCollected", (ev) => { for (const e of ev.value ?? []) traceEvents.push(e); });
      await session.send("Tracing.start", {
        transferMode: "ReportAllEvents",
        categories: "devtools.timeline,v8.execute,blink.user_timing,rail",
      }).catch(() => { traceEvents = null; });
    }
    await page.goto(`${base}/#/tasks`, { waitUntil: "load", timeout: 60_000 });
    await page.locator("#tasks-view").getByText("Perf task 1").first().waitFor({ timeout: 60_000 });
    await page.waitForTimeout(750);
    const data = await page.evaluate(() => {
      const nav = performance.getEntriesByType("navigation")[0];
      return {
        fcp: window.__perf?.fcp ?? null,
        lcp: window.__perf?.lcp?.length ? window.__perf.lcp[window.__perf.lcp.length - 1] : null,
        cls: window.__perf?.cls ?? null,
        shifts: window.__perf?.shifts ?? null,
        rows: document.querySelectorAll("#tasks-view .view-row").length,
        nav: nav ? { durationMs: Math.round(nav.duration), responseEndMs: Math.round(nav.responseEnd) } : null,
      };
    });
    if (trace && traceEvents) {
      await session.send("Tracing.end").catch(() => {});
      await sleep(300);
    }
    if (data.fcp === null || data.lcp === null || data.cls === null) {
      throw new Error(`cold measurement incomplete: ${JSON.stringify(data)}`);
    }
    if (data.rows < PROFILE.seededRows) throw new Error(`cold run rendered ${data.rows} rows, expected >= ${PROFILE.seededRows}`);
    return { fcpMs: data.fcp, lcpMs: data.lcp, cls: data.cls, detail: data, traceEvents };
  } finally {
    await ctx.close().catch(() => {});
  }
}

async function measureWarmOffline(browser, base) {
  const ctx = await browser.newContext({ viewport: PROFILE.viewport, isMobile: true, hasTouch: true });
  const values = [];
  try {
    const page = await ctx.newPage();
    const session = await throttledSession(ctx, page);
    await page.addInitScript(COLLECTOR_INIT);
    await page.goto(`${base}/#/tasks`, { waitUntil: "load", timeout: 60_000 });
    await page.locator("#tasks-view").getByText("Perf task 1").first().waitFor({ timeout: 60_000 });
    // Service worker controlling: wait for readiness, reload online once.
    await page.evaluate(async () => { await navigator.serviceWorker.ready; });
    await page.reload({ waitUntil: "load", timeout: 60_000 });
    await page.getByRole("heading", { level: 1 }).first().waitFor({ timeout: 60_000 });
    await session.send("Network.emulateNetworkConditions", { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 });
    for (let i = 0; i < PROFILE.runs; i += 1) {
      await page.reload({ waitUntil: "load", timeout: 60_000 });
      await page.getByRole("heading", { level: 1 }).first().waitFor({ timeout: 60_000 });
      const value = await pollFor(page, () => window.__perf?.fcp ?? null, 15_000, "offline FCP entry");
      values.push(value);
    }
    await session.send("Network.emulateNetworkConditions", {
      offline: false,
      latency: PROFILE.rttMs,
      downloadThroughput: (PROFILE.downloadThroughputMbps * 1024 * 1024) / 8,
      uploadThroughput: (PROFILE.uploadThroughputMbps * 1024 * 1024) / 8,
    });
    return { context: ctx, page, session, values };
  } catch (error) {
    await ctx.close().catch(() => {});
    throw error;
  }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    console.log("Usage: node ui/scripts/perf.mjs [--fixture runs.json] [--report path] [--binary path]\nEnv: BASE_URL, PERF_REPORT_PATH, PERF_BINARY, PERF_PROJECT_SLUG, DELIVER_BROWSER_PATH");
    return 0;
  }

  if (opts.fixture) {
    let parsed;
    try { parsed = JSON.parse(readFileSync(opts.fixture, "utf8")); }
    catch (error) { throw new UsageError(`cannot read fixture ${opts.fixture}: ${error.message}`); }
    const runs = parsed.runs ?? parsed;
    const rows = evaluateRuns(runs);
    console.log(formatSummary(rows));
    if (opts.report) {
      writeFileSync(opts.report, `${JSON.stringify(buildReport({
        generatedAt: new Date().toISOString(), baseUrl: "fixture", spawnedServer: false,
        binaryName: "fixture", slug: opts.slug, runs, rows, traces: [], warmup: null,
      }), null, 2)}\n`);
    }
    return rows.every((r) => r.pass) ? 0 : 1;
  }

  const externalBase = parseBaseUrl(opts.baseUrl);
  const { chromium } = await import("@playwright/test");
  const binary = opts.binary
    ? resolve(opts.binary)
    : join(repoRoot, "target/debug/deliver");
  if (!externalBase && !existsSync(binary)) {
    const build = spawnSync("cargo", ["build", "--locked", "-p", "deliver-cli"], {
      cwd: repoRoot, encoding: "utf8", timeout: 600_000, maxBuffer: 16 * 1024 * 1024,
    });
    if (build.status !== 0) throw new UsageError(`cargo build failed: ${(build.stderr ?? "").slice(-500)}`);
  }

  const scratch = mkdtempSync(join(tmpdir(), "deliver-perf-"));
  const reportPath = opts.report
    ? resolve(opts.report)
    : join(scratch, "perf-report.json");
  let serverProc = null;
  let base = externalBase;
  let seeded = null;
  const slug = opts.slug;
  try {
    if (!externalBase) {
      const dbPath = join(scratch, "perf.db");
      seeded = seedFixture(binary, dbPath, slug, PROFILE.seededRows);
      const port = await freePort();
      base = `http://127.0.0.1:${port}`;
      serverProc = spawn(binary, ["--db", dbPath, "serve", "--bind", `127.0.0.1:${port}`, "--no-webhooks"], {
        stdio: ["ignore", "ignore", "pipe"],
      });
      let serverLog = "";
      serverProc.stderr.on("data", (d) => { serverLog = `${serverLog}${d}`.slice(-2000); });
      if (!(await waitForHealth(base))) {
        throw new Error(`server did not become healthy: ${serverLog.trim()}`);
      }
      var dbPathForCli = dbPath;
    } else {
      seeded = { specKey: process.env.PERF_SPEC_KEY ?? "SPEC-001", acKey: process.env.PERF_AC_KEY ?? "AC-001" };
    }

    const browser = await chromium.launch(
      process.env.DELIVER_BROWSER_PATH ? { executablePath: process.env.DELIVER_BROWSER_PATH } : {},
    );
    const runs = { coldFcpMs: [], coldLcpMs: [], warmOfflineMs: [], sseToRowPaintMs: [], inpMs: [], cls: [] };
    const traces = [];
    let warmupResult = null;
    try {
      for (let i = 0; i < PROFILE.warmupRuns; i += 1) {
        warmupResult = await measureCold(browser, base, slug);
      }
      for (let i = 0; i < PROFILE.runs; i += 1) {
        const result = await measureCold(browser, base, slug, { trace: i === 0 });
        runs.coldFcpMs.push(result.fcpMs);
        runs.coldLcpMs.push(result.lcpMs);
        runs.cls.push(result.cls);
        traces.push({
          run: i + 1, kind: "cold",
          fcpMs: result.fcpMs, lcpMs: result.lcpMs, cls: result.cls,
          nav: result.detail.nav, rows: result.detail.rows, shifts: result.detail.shifts,
          cdpTraceEvents: result.traceEvents ? result.traceEvents.length : null,
        });
        if (result.traceEvents) {
          const tracePath = `${reportPath}.trace-run1.json`;
          writeFileSync(tracePath, JSON.stringify({ traceEvents: result.traceEvents }));
          traces[traces.length - 1].cdpTraceFile = tracePath.split("/").pop();
        }
        console.log(`cold run ${i + 1}/${PROFILE.runs}: FCP ${Math.round(result.fcpMs)}ms LCP ${Math.round(result.lcpMs)}ms CLS ${result.cls}`);
      }

      const warm = await measureWarmOffline(browser, base);
      try {
        runs.warmOfflineMs.push(...warm.values);

        // SSE receipt -> row paint, 20 runs on the seeded Tasks view.
        const page = warm.page;
        await page.goto(`${base}/#/tasks`, { waitUntil: "load", timeout: 60_000 });
        await page.locator("#tasks-view").getByText("Perf task 1").first().waitFor({ timeout: 60_000 });
        await pollFor(page, () => {
          const el = document.getElementById("connection-status");
          return el && el.textContent.trim() === "Live" ? true : null;
        }, 30_000, "Live sync status");
        // SSE receipt -> row paint. The server polls its event
        // store per connection (250 ms, crates/deliver-server
        // events.rs), so a second probe stream's receipt differs
        // from the app's by poll phase and cannot measure this
        // metric. Receipt is therefore operationalised as the
        // app's own receipt point: the first revalidation fetch
        // the app issues after the event (its stream handler has
        // dispatched by then). The harness wraps window.fetch
        // in-page only (no shipped code changes); paint is the
        // next-frame (single-rAF) timestamp after the new row's
        // DOM mutation, the standard next-paint proxy.
        await page.evaluate((slug) => {
          window.__sseArm = null;
          if (!window.__fetchWrapped) {
            window.__fetchWrapped = true;
            const orig = window.fetch.bind(window);
            window.fetch = (...args) => {
              const first = args[0];
              const url = String((first && first.url) || first || "");
              const method = String((first && first.method) || (args[1] && args[1].method) || "GET").toUpperCase();
              if (window.__sseArm && window.__sseArm.receipt === null && method === "GET" &&
                  url.includes(`/projects/${slug}`) && !url.includes(`/projects/${slug}/`)) {
                window.__sseArm.receipt = performance.timeOrigin + performance.now();
              }
              return orig(...args);
            };
          }
        }, slug);
        {
          const cliOpts = { slug, specKey: seeded.specKey, acKey: seeded.acKey, baseUrlForCli: externalBase };
          for (let i = 0; i < PROFILE.runs; i += 1) {
            const title = `Perf sse row ${i + 1}`;
            await page.evaluate((marker) => {
              window.__sseArm = { receipt: null, painted: null };
              const obs = new MutationObserver(() => {
                if (document.body?.textContent?.includes(marker)) {
                  obs.disconnect();
                  requestAnimationFrame(() => {
                    if (window.__sseArm) window.__sseArm.painted = performance.timeOrigin + performance.now();
                  });
                }
              });
              obs.observe(document.body, { childList: true, subtree: true, characterData: true });
              window.__sseObs = obs;
            }, title);
            const key = createTask(binary, externalBase ? null : dbPathForCli, cliOpts, title);
            const arm = await pollFor(page, () => {
              const a = window.__sseArm;
              return a && a.receipt !== null && a.painted !== null ? a : null;
            }, 20_000, `paint of ${title}`);
            const delta = arm.painted - arm.receipt;
            runs.sseToRowPaintMs.push(delta);
            console.log(`sse run ${i + 1}/${PROFILE.runs}: ${Math.round(delta)}ms (${key})`);
          }

          // INP: toggle the first seeded task's select checkbox;
          // time from click to the dispatch-button label change
          // plus the next animation frame (next paint), in-page.
          for (let i = 0; i < PROFILE.runs; i += 1) {
            const value = await page.evaluate(async () => {
              const buttons = [...document.querySelectorAll("#tasks-view button")];
              const dispatch = buttons.find((b) => /Start selected/.test(b.textContent ?? ""));
              const box = document.querySelector('input[aria-label^="Select TASK-"]');
              if (!dispatch || !box) return null;
              const before = dispatch.textContent;
              const done = new Promise((res) => {
                const obs = new MutationObserver(() => {
                  const now = [...document.querySelectorAll("#tasks-view button")].find((b) => /Start selected/.test(b.textContent ?? ""));
                  if (now && now.textContent !== before) {
                    obs.disconnect();
                    requestAnimationFrame(() => res(performance.now()));
                  }
                });
                obs.observe(document.querySelector("#tasks-view") ?? document.body, { childList: true, subtree: true, characterData: true });
                setTimeout(() => res(null), 10_000);
              });
              const t0 = performance.now();
              box.click();
              const paintedAt = await done;
              return paintedAt === null ? null : paintedAt - t0;
            });
            if (value === null) throw new Error("INP interaction produced no paint");
            runs.inpMs.push(value);
            console.log(`inp run ${i + 1}/${PROFILE.runs}: ${Math.round(value)}ms`);
          }
        }
      } finally {
        await warm.context.close().catch(() => {});
      }
    } finally {
      await browser.close().catch(() => {});
    }

    const rows = evaluateRuns(runs);
    console.log(formatSummary(rows));
    const report = buildReport({
      generatedAt: new Date().toISOString(),
      baseUrl: base,
      spawnedServer: serverProc !== null,
      binaryName: binary.split("/").pop(),
      slug,
      runs, rows, traces,
      warmup: warmupResult ? { fcpMs: warmupResult.fcpMs, lcpMs: warmupResult.lcpMs, cls: warmupResult.cls } : null,
    });
    writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`);
    console.log(`report: ${reportPath}`);
    return rows.every((r) => r.pass) ? 0 : 1;
  } finally {
    if (serverProc) {
      serverProc.kill("SIGTERM");
      await sleep(500);
      if (!serverProc.killed) serverProc.kill("SIGKILL");
    }
  }
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (isMain) {
  main()
    .then((code) => { process.exitCode = code; })
    .catch((error) => {
      if (error instanceof UsageError) {
        console.error(`error: ${error.message}`);
        process.exitCode = 2;
      } else {
        console.error(`error: ${error.message}`);
        process.exitCode = 1;
      }
    });
}
