// TASK-034 pure-logic tests for ui/scripts/perf.mjs (REQ-DLV-025):
// §4 profile/threshold constants, nearest-rank p75, evaluation,
// summary/report shapes, and CLI exit codes via --fixture
// subprocesses. No browser or server is started here.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  CLS_MAX,
  COLD_FCP_MAX_MS,
  COLD_LCP_MAX_MS,
  INP_MAX_MS,
  METRICS,
  PROFILE,
  SSE_TO_ROW_PAINT_MAX_MS,
  UsageError,
  WARM_OFFLINE_SHELL_MAX_MS,
  buildCdpCalls,
  buildReport,
  evaluateRuns,
  formatSummary,
  parseArgs,
  percentile75,
} from "../scripts/perf.mjs";

const scriptPath = join(dirname(fileURLToPath(import.meta.url)), "../scripts/perf.mjs");

test("profile encodes the design section 4 phone profile exactly", () => {
  assert.deepEqual(PROFILE.viewport, { width: 390, height: 844 });
  assert.equal(PROFILE.cpuThrottlingRate, 4);
  assert.equal(PROFILE.downloadThroughputMbps, 10);
  assert.equal(PROFILE.uploadThroughputMbps, 10);
  assert.equal(PROFILE.rttMs, 50);
  assert.equal(PROFILE.runs, 20);
  assert.equal(PROFILE.seededRows, 50);
  assert.match(PROFILE.reference, /08-tech-stack/);
});

test("threshold constants match 08 section 3 item 6 / 04 section 5 ceilings", () => {
  assert.equal(COLD_FCP_MAX_MS, 1000);
  assert.equal(COLD_LCP_MAX_MS, 1800);
  assert.equal(WARM_OFFLINE_SHELL_MAX_MS, 500);
  assert.equal(SSE_TO_ROW_PAINT_MAX_MS, 100);
  assert.equal(INP_MAX_MS, 200);
  assert.equal(CLS_MAX, 0.1);
  const byId = Object.fromEntries(METRICS.map((m) => [m.id, m.max]));
  assert.deepEqual(byId, {
    coldFcpMs: 1000, coldLcpMs: 1800, warmOfflineMs: 500,
    sseToRowPaintMs: 100, inpMs: 200, cls: 0.1,
  });
});

test("percentile75 is nearest-rank, not the mean", () => {
  assert.equal(percentile75([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20]), 15);
  assert.equal(percentile75([20, 1, 19, 2, 18, 3, 17, 4, 16, 5, 15, 6, 14, 7, 13, 8, 12, 9, 11, 10]), 15);
  assert.equal(percentile75([42]), 42);
  assert.equal(percentile75([10, 20, 30, 40]), 30);
  assert.equal(percentile75([]), null);
  // A mean here would be 60.5; p75 of this set is 100 (19 of 20 low, 1 high).
  const skewed = [...Array(19).fill(10), 1000];
  assert.equal(percentile75(skewed), 10);
});

test("evaluateRuns passes at the ceiling and fails above it, with margins", () => {
  const atCeiling = evaluateRuns({
    coldFcpMs: Array(20).fill(1000), coldLcpMs: Array(20).fill(1800),
    warmOfflineMs: Array(20).fill(500), sseToRowPaintMs: Array(20).fill(100),
    inpMs: Array(20).fill(200), cls: Array(20).fill(0.1),
  });
  assert.equal(atCeiling.every((r) => r.pass), true);
  assert.equal(atCeiling.every((r) => r.margin === 0), true);

  const over = evaluateRuns({
    coldFcpMs: Array(20).fill(1001), coldLcpMs: Array(20).fill(1), warmOfflineMs: Array(20).fill(1),
    sseToRowPaintMs: Array(20).fill(1), inpMs: Array(20).fill(1), cls: Array(20).fill(1),
  });
  const fcp = over.find((r) => r.id === "coldFcpMs");
  assert.equal(fcp.pass, false);
  assert.equal(fcp.p75, 1001);
  assert.equal(fcp.margin, -1);
  assert.equal(fcp.ceiling, 1000);
});

test("evaluateRuns fails closed on missing, empty, or invalid values", () => {
  for (const bad of [undefined, [], [Number.NaN], [-1], ["12"], [Infinity],
    Array(19).fill(1), Array(21).fill(1), Array(20).fill(Number.NaN)]) {
    const rows = evaluateRuns({ coldFcpMs: bad });
    assert.equal(rows.find((r) => r.id === "coldFcpMs").pass, false, String(bad));
    assert.equal(rows.find((r) => r.id === "coldLcpMs").pass, false);
  }
  const rows = evaluateRuns({});
  assert.equal(rows.length, METRICS.length);
  assert.equal(rows.every((r) => !r.pass), true);
});

test("formatSummary prints a PASS/FAIL table with p75 and ceilings", () => {
  const rows = evaluateRuns({
    coldFcpMs: Array(20).fill(250), coldLcpMs: Array(20).fill(300),
    warmOfflineMs: Array(20).fill(60), sseToRowPaintMs: Array(20).fill(150),
    inpMs: Array(20).fill(40), cls: Array(20).fill(0),
  });
  const text = formatSummary(rows);
  assert.match(text, /Cold FCP/);
  assert.match(text, /250ms/);
  assert.match(text, /1000ms/);
  assert.match(text, /FAIL/);
  assert.match(text, /PASS/);
});

test("buildReport shape carries runs, summary, profile and pass flag", () => {
  const runs = {
    coldFcpMs: Array(20).fill(100.1234), coldLcpMs: Array(20).fill(200), warmOfflineMs: Array(20).fill(50),
    sseToRowPaintMs: Array(20).fill(80), inpMs: Array(20).fill(30), cls: Array(20).fill(0),
  };
  const rows = evaluateRuns(runs);
  const report = buildReport({
    generatedAt: "2026-01-01T00:00:00.000Z", baseUrl: "http://127.0.0.1:7420",
    spawnedServer: true, binaryName: "deliver", slug: "perfproj",
    runs, rows, traces: [{ run: 1, kind: "cold" }], warmup: null,
  });
  assert.equal(report.pass, true);
  assert.equal(report.contract.includes("REQ-DLV-025"), true);
  assert.equal(report.runs.coldFcpMs[0], 100.123);
  assert.equal(report.runs.coldFcpMs.length, 20);
  assert.equal(report.summary.length, 6);
  assert.equal(report.profile.runs, 20);
  assert.deepEqual(report.traces, [{ run: 1, kind: "cold" }]);
  assert.equal(JSON.stringify(report).includes(process.cwd()), false);
});

test("parseArgs handles flags and env, rejects unknown arguments as usage errors", () => {
  const parsed = parseArgs(["--fixture", "r.json", "--report", "out.json"], { PERF_PROJECT_SLUG: "x" });
  assert.equal(parsed.fixture, "r.json");
  assert.equal(parsed.report, "out.json");
  assert.equal(parsed.slug, "x");
  const fromEnv = parseArgs([], { PERF_REPORT_PATH: "env.json", BASE_URL: "http://127.0.0.1:9" });
  assert.equal(fromEnv.report, "env.json");
  assert.equal(fromEnv.baseUrl, "http://127.0.0.1:9");
  assert.throws(
    () => parseArgs(["--bogus"], {}),
    (error) => error instanceof UsageError && error.exitCode === 2,
  );
  assert.throws(() => parseArgs(["--fixture"], {}), UsageError);
});

function runFixture(fixture, extraArgs = [], env = {}) {
  const dir = mkdtempSync(join(tmpdir(), "deliver-perf-test-"));
  const fixturePath = join(dir, "runs.json");
  writeFileSync(fixturePath, JSON.stringify(fixture));
  return spawnSync(process.execPath, [scriptPath, "--fixture", fixturePath, ...extraArgs], {
    encoding: "utf8", timeout: 30_000, env: { ...process.env, ...env },
  });
}

test("CLI fixture mode exits 0 when every p75 is within ceiling", () => {
  const res = runFixture({
    coldFcpMs: Array(20).fill(900), coldLcpMs: Array(20).fill(1700),
    warmOfflineMs: Array(20).fill(400), sseToRowPaintMs: Array(20).fill(90),
    inpMs: Array(20).fill(190), cls: Array(20).fill(0.09),
  });
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /PASS/);
});

test("CLI fixture mode exits 1 on any threshold miss (nested runs shape)", () => {
  const res = runFixture({
    runs: {
      coldFcpMs: Array(20).fill(900), coldLcpMs: Array(20).fill(1700),
      warmOfflineMs: Array(20).fill(400), sseToRowPaintMs: Array(20).fill(101),
      inpMs: Array(20).fill(190), cls: Array(20).fill(0.09),
    },
  });
  assert.equal(res.status, 1, res.stdout);
  assert.match(res.stdout, /FAIL/);
});

test("CLI exits 2 on usage errors (unknown arg, non-loopback BASE_URL)", () => {
  const unknown = spawnSync(process.execPath, [scriptPath, "--bogus"], { encoding: "utf8", timeout: 30_000 });
  assert.equal(unknown.status, 2);
  const badBase = spawnSync(process.execPath, [scriptPath], {
    encoding: "utf8", timeout: 30_000,
    env: { ...process.env, BASE_URL: "http://192.0.2.10:7420" },
  });
  assert.equal(badBase.status, 2, badBase.stdout + badBase.stderr);
});

test("evaluateRuns requires exactly 20 measured runs per metric", () => {
  const ok = Object.fromEntries(METRICS.map((m) => [m.id, Array(20).fill(0)]));
  assert.equal(evaluateRuns(ok).every((r) => r.pass), true);
  for (const n of [0, 1, 19, 21]) {
    const runs = { ...ok, coldFcpMs: Array(n).fill(1) };
    const row = evaluateRuns(runs).find((r) => r.id === "coldFcpMs");
    assert.equal(row.pass, false, `n=${n} must fail`);
    assert.equal(row.n, n);
  }
});

test("buildCdpCalls issues the exact design profile (4x CPU, 10 Mbps, 50 ms RTT)", () => {
  const calls = buildCdpCalls();
  assert.deepEqual(calls.map((c) => c.method), [
    "Network.enable",
    "Network.emulateNetworkConditions",
    "Emulation.setCPUThrottlingRate",
  ]);
  assert.deepEqual(calls[1].params, {
    offline: false,
    latency: 50,
    downloadThroughput: (10 * 1024 * 1024) / 8,
    uploadThroughput: (10 * 1024 * 1024) / 8,
  });
  assert.deepEqual(calls[2].params, { rate: 4 });
  // And they track PROFILE, so a profile mutant breaks both.
  assert.equal(calls[2].params.rate, PROFILE.cpuThrottlingRate);
  assert.equal(calls[1].params.latency, PROFILE.rttMs);
  assert.equal(buildCdpCalls({ offline: true })[1].params.offline, true);
});
