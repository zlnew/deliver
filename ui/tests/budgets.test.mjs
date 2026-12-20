// REQ-DLV-025 / AC-DLV-025: served shell budget gate (TASK-031).
// Every expected byte count below is computed here with node:zlib as an
// independent oracle from the fixture bodies the test itself constructs;
// nothing is copied from the checker under test. Boundary payloads are
// searched (binary search over a deterministic incompressible pool) so
// their gzip-9 / raw sizes land exactly on, or one byte over, each limit.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { brotliCompressSync, deflateSync, gzipSync } from "node:zlib";
import {
  GZIP_LEVEL,
  LIMITS,
  UsageError,
  checkBudgets,
  defaultDistManifestPath,
  extractHtmlLinks,
  extractSwPrecache,
  manifestPathFromEnv,
  parseBaseUrl,
  routesFromDistManifest,
} from "../scripts/check-budgets.mjs";

const gz9 = (bytes) => gzipSync(bytes, { level: 9 }).length;
// Spec ceilings (04-web-ui-mockups §5), written literally here so the
// boundaries are independent oracles, not the checker's own constants.
const SHELL_LIMIT = 61440;
const INLINE_LIMIT = 5120;
const PRECACHE_LIMIT = 184320;
const ALPHABET =
  "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789";

function randomPool(seed, length = 300000) {
  let s = seed >>> 0;
  let out = "";
  for (let i = 0; i < length; i += 1) {
    s ^= s << 13;
    s >>>= 0;
    s ^= s >>> 17;
    s ^= s << 5;
    s >>>= 0;
    out += ALPHABET[s % ALPHABET.length];
  }
  return out;
}

// Build makeMeasured(pad) bodies whose gzip-9 size is exactly `target`.
// makeMeasured must be monotone in pad length (pool prefixes are).
function exactGzipBody(makeMeasured, target, seed) {
  const pool = randomPool(seed);
  const sizeAt = (n) =>
    gz9(Buffer.from(makeMeasured(pool.slice(0, n)), "utf8"));
  let lo = 0;
  let hi = pool.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (sizeAt(mid) < target) lo = mid + 1;
    else hi = mid;
  }
  for (let d = -12; d <= 12; d += 1) {
    const n = lo + d;
    if (n >= 0 && sizeAt(n) === target) return makeMeasured(pool.slice(0, n));
  }
  for (const baseN of [lo - 2, lo - 1, lo, lo + 1, lo + 2]) {
    if (baseN < 1) continue;
    const prefix = pool.slice(0, baseN - 1);
    for (const c of ALPHABET) {
      const body = makeMeasured(prefix + c);
      if (gz9(Buffer.from(body, "utf8")) === target) return body;
    }
    const whole = pool.slice(0, baseN);
    for (const a of "Az29") {
      for (const b of "Az29") {
        const body = makeMeasured(whole + a + b);
        if (gz9(Buffer.from(body, "utf8")) === target) return body;
      }
    }
  }
  assert.fail(`no padding found with gzip-9 size exactly ${target}`);
}

const ICON192 = Buffer.from("fixture-icon-192-bytes");
const ICON512 = Buffer.from("fixture-icon-512-bytes-longer");

function defaultBodies() {
  const css = Buffer.from("body{color:red}\n", "utf8");
  const js = Buffer.from("console.log(1);\n", "utf8");
  const manifest = Buffer.from(
    JSON.stringify({
      icons: [
        { src: "/icons/192.v2.png" },
        { src: "/icons/512.v2.png" },
      ],
    }),
    "utf8",
  );
  const sw = Buffer.from(
    'const PRECACHE = ["/", "/manifest.webmanifest", "/assets/app.js", "/assets/app.css", "/icons/192.v2.png", "/icons/512.v2.png"];\n',
    "utf8",
  );
  const html = Buffer.from(
    '<link rel="manifest" href="/manifest.webmanifest">' +
      '<link rel="stylesheet" href="/assets/app.css">' +
      '<script type="module" src="/assets/app.js"></script><main>shell</main>',
    "utf8",
  );
  return { css, js, manifest, sw, html };
}

const EXPECTED = [
  "/",
  "/manifest.webmanifest",
  "/sw.js",
  "/assets/app.js",
  "/assets/app.css",
  "/icons/192.v2.png",
  "/icons/512.v2.png",
];

// routes: Map path -> {body, contentType, status?, location?}
function makeRoutes(bodies) {
  return new Map([
    ["/", { body: bodies.html, contentType: "text/html; charset=utf-8" }],
    [
      "/manifest.webmanifest",
      { body: bodies.manifest, contentType: "application/manifest+json" },
    ],
    ["/sw.js", { body: bodies.sw, contentType: "text/javascript" }],
    [
      "/assets/app.js",
      { body: bodies.js, contentType: "text/javascript" },
    ],
    [
      "/assets/app.css",
      { body: bodies.css, contentType: "text/css; charset=utf-8" },
    ],
    ["/icons/192.v2.png", { body: ICON192, contentType: "image/png" }],
    ["/icons/512.v2.png", { body: ICON512, contentType: "image/png" }],
  ]);
}

async function withServer(routes, fn) {
  const seen = { authorization: false, paths: [] };
  const server = createServer((req, res) => {
    seen.paths.push(req.url);
    if (req.headers.authorization) seen.authorization = true;
    const route = routes.get(req.url);
    if (!route) {
      res.writeHead(404, { "content-type": "text/plain" });
      res.end("no");
      return;
    }
    if (route.drip) {
      res.writeHead(200, { "content-type": route.contentType });
      const dripTimer = setInterval(() => res.write("x"), 25);
      const endTimer = setTimeout(() => {
        clearInterval(dripTimer);
        res.end();
      }, route.dripMs ?? 2500);
      res.on("close", () => {
        clearInterval(dripTimer);
        clearTimeout(endTimer);
      });
      return;
    }
    const headers = { "content-type": route.contentType };
    let body = route.body;
    if (route.encode) {
      body = applyEncoding(body, route.encode);
      headers["content-encoding"] = route.encode.join(", ");
    } else if (route.contentEncoding) {
      headers["content-encoding"] = route.contentEncoding;
    }
    res.writeHead(route.status ?? 200, {
      ...headers,
      ...(route.location ? { location: route.location } : {}),
    });
    res.end(route.status && route.status >= 300 ? "" : body);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  try {
    return await fn(baseUrl, seen);
  } finally {
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
  }
}

const byName = (result) =>
  Object.fromEntries(result.budgets.map((b) => [b.name, b]));

const SCRIPT = join(
  dirname(fileURLToPath(import.meta.url)),
  "../scripts/check-budgets.mjs",
);

// Async spawn so this process keeps serving fixtures while the CLI child runs.
// Env entries with value undefined are deleted from the child environment.
function runCli(env) {
  return new Promise((resolvePromise, reject) => {
    const childEnv = { ...process.env };
    for (const [key, value] of Object.entries(env)) {
      if (value === undefined) delete childEnv[key];
      else childEnv[key] = value;
    }
    const child = spawn(process.execPath, [SCRIPT], { env: childEnv });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.stderr.on("data", (chunk) => (stderr += chunk));
    child.on("error", reject);
    child.on("close", (status) => resolvePromise({ status, stdout, stderr }));
  });
}

function applyEncoding(body, encodings) {
  let out = Buffer.from(body);
  for (const enc of encodings) {
    if (enc === "gzip") out = gzipSync(out);
    else if (enc === "br") out = brotliCompressSync(out);
    else if (enc === "deflate") out = deflateSync(out);
    else throw new Error(`test bug: ${enc}`);
  }
  return out;
}

test("AC-DLV-025 budget limits and gzip level are pinned (REQ-DLV-025)", () => {
  assert.deepEqual(LIMITS, {
    shellGzipBytes: 61440,
    inlineCssGzipBytes: 5120,
    precacheRawBytes: 184320,
  });
  assert.equal(GZIP_LEVEL, 9);
});

test("AC-DLV-025 html/sw extraction finds links and precache (REQ-DLV-025)", () => {
  const links = extractHtmlLinks(
    '<link rel="stylesheet" href="/a.css"><script src="/b.js"></script>' +
      '<link rel="manifest" href="/m.webmanifest"><style>.x{}</style>',
  );
  assert.deepEqual(links.stylesheets, ["/a.css"]);
  assert.deepEqual(links.scripts, ["/b.js"]);
  assert.deepEqual(links.manifest, ["/m.webmanifest"]);
  assert.deepEqual(links.inlineCss, [".x{}"]);
  assert.deepEqual(
    extractSwPrecache('const PRECACHE = ["/", "/a.js", "/a.js"];'),
    ["/", "/a.js", "/a.js"],
    "duplicates preserved at extraction; dedupe happens at measuring",
  );
});

test("AC-DLV-025 pass at exactly the shell gzip limit, no bearer sent (REQ-DLV-025)", async () => {
  const bodies = defaultBodies();
  const targetHtml = SHELL_LIMIT - gz9(bodies.css) - gz9(bodies.js);
  const htmlText = exactGzipBody(
    (pad) =>
      '<link rel="manifest" href="/manifest.webmanifest">' +
      '<link rel="stylesheet" href="/assets/app.css">' +
      '<script type="module" src="/assets/app.js"></script>' +
      `<main><!--${pad}--></main>`,
    targetHtml,
    999,
  );
  bodies.html = Buffer.from(htmlText, "utf8");
  // Independent oracle: the sum really is the limit.
  assert.equal(
    gz9(bodies.html) + gz9(bodies.css) + gz9(bodies.js),
    SHELL_LIMIT,
  );
  await withServer(makeRoutes(bodies), async (baseUrl, seen) => {
    const result = await checkBudgets({ baseUrl, expectedRoutes: EXPECTED });
    assert.equal(result.ok, true, result.failures.join("; "));
    assert.equal(byName(result).shell.measured, SHELL_LIMIT);
    assert.equal(seen.authorization, false, "shell routes are public; no bearer");
  });
});

test("AC-DLV-025 fail one byte over the shell gzip limit (REQ-DLV-025)", async () => {
  const bodies = defaultBodies();
  const targetHtml =
    SHELL_LIMIT + 1 - gz9(bodies.css) - gz9(bodies.js);
  bodies.html = Buffer.from(
    exactGzipBody(
      (pad) =>
        '<link rel="manifest" href="/manifest.webmanifest">' +
        '<link rel="stylesheet" href="/assets/app.css">' +
        '<script type="module" src="/assets/app.js"></script>' +
        `<main><!--${pad}--></main>`,
      targetHtml,
      1234,
    ),
    "utf8",
  );
  assert.equal(
    gz9(bodies.html) + gz9(bodies.css) + gz9(bodies.js),
    SHELL_LIMIT + 1,
  );
  await withServer(makeRoutes(bodies), async (baseUrl) => {
    const result = await checkBudgets({ baseUrl, expectedRoutes: EXPECTED });
    assert.equal(result.ok, false);
    assert.equal(byName(result).shell.measured, SHELL_LIMIT + 1);
    assert.ok(result.failures.some((f) => f.startsWith("budget:shell")));
    assert.ok(
      !result.failures.some((f) => f.startsWith("budget:inline")),
      "only the shell budget fails",
    );
  });
});

function inlineCssBody(target, seed) {
  return exactGzipBody((pad) => `/*${pad}*/.x{color:red}`, target, seed);
}

test("AC-DLV-025 pass at exactly the inline critical CSS limit (REQ-DLV-025)", async () => {
  const bodies = defaultBodies();
  const css = inlineCssBody(INLINE_LIMIT, 777);
  bodies.html = Buffer.from(
    '<link rel="manifest" href="/manifest.webmanifest">' +
      '<link rel="stylesheet" href="/assets/app.css">' +
      '<script type="module" src="/assets/app.js"></script>' +
      `<style>${css}</style><main>shell</main>`,
    "utf8",
  );
  assert.equal(gz9(Buffer.from(css, "utf8")), INLINE_LIMIT);
  await withServer(makeRoutes(bodies), async (baseUrl) => {
    const result = await checkBudgets({ baseUrl, expectedRoutes: EXPECTED });
    assert.equal(result.ok, true, result.failures.join("; "));
    assert.equal(byName(result).inline.measured, INLINE_LIMIT);
  });
});

test("AC-DLV-025 fail one byte over inline CSS; counted in HTML, not double counted (REQ-DLV-025)", async () => {
  const bodies = defaultBodies();
  const css = inlineCssBody(INLINE_LIMIT + 1, 778);
  bodies.html = Buffer.from(
    '<link rel="manifest" href="/manifest.webmanifest">' +
      '<link rel="stylesheet" href="/assets/app.css">' +
      '<script type="module" src="/assets/app.js"></script>' +
      `<style>${css}</style><main>shell</main>`,
    "utf8",
  );
  const oracleShell = gz9(bodies.html) + gz9(bodies.css) + gz9(bodies.js);
  await withServer(makeRoutes(bodies), async (baseUrl) => {
    const result = await checkBudgets({ baseUrl, expectedRoutes: EXPECTED });
    assert.equal(result.ok, false);
    assert.equal(
      byName(result).inline.measured,
      INLINE_LIMIT + 1,
    );
    // Shell measured is the HTML+CSS+JS oracle sum alone: the inline CSS
    // is already inside the HTML bytes and must not be added a second time.
    assert.equal(byName(result).shell.measured, oracleShell);
    assert.ok(
      !result.failures.some((f) => f.startsWith("budget:shell")),
      "shell still passes; only inline fails",
    );
    assert.ok(result.failures.some((f) => f.startsWith("budget:inline")));
  });
});

function precacheExactBodies(target, { duplicateJs = false } = {}) {
  const bodies = defaultBodies();
  bodies.sw = Buffer.from(
    'const PRECACHE = ["/", "/manifest.webmanifest", "/assets/app.js", "/assets/app.css", "/icons/192.v2.png", "/icons/512.v2.png"' +
      (duplicateJs ? ', "/assets/app.js"' : "") +
      "];\n",
    "utf8",
  );
  const jsAt = (k) => Buffer.from(`console.log(1);\n/*${"a".repeat(k)}*/\n`);
  const others =
    bodies.html.length +
    bodies.css.length +
    bodies.manifest.length +
    bodies.sw.length +
    ICON192.length +
    ICON512.length;
  const k = target - others - jsAt(0).length;
  assert.ok(k > 0, "fixture needs positive padding");
  bodies.js = jsAt(k);
  const uniqueRaw =
    bodies.html.length +
    bodies.js.length +
    bodies.css.length +
    bodies.manifest.length +
    bodies.sw.length +
    ICON192.length +
    ICON512.length;
  assert.equal(uniqueRaw, target, "independent raw oracle");
  return bodies;
}

test("AC-DLV-025 pass at exactly the unique precache raw limit (REQ-DLV-025)", async () => {
  const bodies = precacheExactBodies(PRECACHE_LIMIT);
  await withServer(makeRoutes(bodies), async (baseUrl) => {
    const result = await checkBudgets({ baseUrl, expectedRoutes: EXPECTED });
    assert.equal(result.ok, true, result.failures.join("; "));
    assert.equal(byName(result).precache.measured, PRECACHE_LIMIT);
  });
});

test("AC-DLV-025 fail one byte over the precache raw limit (REQ-DLV-025)", async () => {
  const bodies = precacheExactBodies(PRECACHE_LIMIT + 1);
  await withServer(makeRoutes(bodies), async (baseUrl) => {
    const result = await checkBudgets({ baseUrl, expectedRoutes: EXPECTED });
    assert.equal(result.ok, false);
    assert.equal(
      byName(result).precache.measured,
      PRECACHE_LIMIT + 1,
    );
    assert.ok(result.failures.some((f) => f.startsWith("budget:precache")));
  });
});

test("AC-DLV-025 duplicate precache entries are counted once (REQ-DLV-025)", async () => {
  const bodies = precacheExactBodies(PRECACHE_LIMIT, {
    duplicateJs: true,
  });
  await withServer(makeRoutes(bodies), async (baseUrl) => {
    const result = await checkBudgets({ baseUrl, expectedRoutes: EXPECTED });
    assert.equal(result.ok, true, result.failures.join("; "));
    assert.equal(byName(result).precache.measured, PRECACHE_LIMIT);
  });
});

test("AC-DLV-025 identical bodies at two precache routes are each counted (REQ-DLV-025)", async () => {
  // REWORK RULING: dedupe is by route only (the Rust oracle sums every
  // manifest row). Two distinct routes serve identical 100 KiB bodies;
  // both count, so measured precache exceeds the 180 KiB ceiling.
  const bodies = defaultBodies();
  const icon = Buffer.alloc(100 * 1024, 0x61);
  const routes = makeRoutes(bodies);
  routes.set("/icons/192.v2.png", { body: icon, contentType: "image/png" });
  routes.set("/icons/512.v2.png", { body: icon, contentType: "image/png" });
  const oracle =
    bodies.html.length +
    bodies.js.length +
    bodies.css.length +
    bodies.manifest.length +
    bodies.sw.length +
    icon.length * 2;
  await withServer(routes, async (baseUrl) => {
    const result = await checkBudgets({ baseUrl, expectedRoutes: EXPECTED });
    assert.equal(result.ok, false);
    assert.equal(byName(result).precache.measured, oracle);
    assert.ok(result.failures.some((f) => f.startsWith("budget:precache")));
  });
});

test("AC-DLV-025 missing asset (404) fails (REQ-DLV-025)", async () => {
  const routes = makeRoutes(defaultBodies());
  routes.delete("/assets/app.js");
  await withServer(routes, async (baseUrl) => {
    const result = await checkBudgets({ baseUrl, expectedRoutes: EXPECTED });
    assert.equal(result.ok, false);
    assert.ok(
      result.failures.some((f) => f.startsWith("missing:/assets/app.js")),
      result.failures.join("; "),
    );
  });
});

test("AC-DLV-025 extra linked asset not in the allowlist fails (REQ-DLV-025)", async () => {
  const bodies = defaultBodies();
  bodies.html = Buffer.from(
    '<link rel="manifest" href="/manifest.webmanifest">' +
      '<link rel="stylesheet" href="/assets/app.css">' +
      '<link rel="stylesheet" href="/assets/extra.css">' +
      '<script type="module" src="/assets/app.js"></script><main>shell</main>',
    "utf8",
  );
  const routes = makeRoutes(bodies);
  routes.set("/assets/extra.css", {
    body: Buffer.from("p{}"),
    contentType: "text/css",
  });
  await withServer(routes, async (baseUrl) => {
    const result = await checkBudgets({ baseUrl, expectedRoutes: EXPECTED });
    assert.equal(result.ok, false);
    assert.ok(
      result.failures.some((f) => f.startsWith("extra:/assets/extra.css")),
      result.failures.join("; "),
    );
  });
});

test("AC-DLV-025 extra precached asset not in the allowlist fails (REQ-DLV-025)", async () => {
  const bodies = defaultBodies();
  bodies.sw = Buffer.from(
    'const PRECACHE = ["/", "/manifest.webmanifest", "/assets/app.js", "/assets/app.css", "/icons/192.v2.png", "/icons/512.v2.png", "/assets/ghost.js"];\n',
    "utf8",
  );
  const routes = makeRoutes(bodies);
  routes.set("/assets/ghost.js", {
    body: Buffer.from("ghost();"),
    contentType: "text/javascript",
  });
  await withServer(routes, async (baseUrl) => {
    const result = await checkBudgets({ baseUrl, expectedRoutes: EXPECTED });
    assert.equal(result.ok, false);
    assert.ok(
      result.failures.some((f) => f.startsWith("extra:/assets/ghost.js")),
      result.failures.join("; "),
    );
  });
});

test("AC-DLV-025 allowlist entry never referenced fails (REQ-DLV-025)", async () => {
  const bodies = defaultBodies();
  // 512 icon: served and allowlisted, but neither precached nor in the
  // web manifest, so nothing references it.
  bodies.sw = Buffer.from(
    'const PRECACHE = ["/", "/manifest.webmanifest", "/assets/app.js", "/assets/app.css", "/icons/192.v2.png"];\n',
    "utf8",
  );
  bodies.manifest = Buffer.from(
    JSON.stringify({ icons: [{ src: "/icons/192.v2.png" }] }),
    "utf8",
  );
  await withServer(makeRoutes(bodies), async (baseUrl) => {
    const result = await checkBudgets({ baseUrl, expectedRoutes: EXPECTED });
    assert.equal(result.ok, false);
    assert.ok(
      result.failures.some((f) =>
        f.startsWith("missing-reference:/icons/512.v2.png"),
      ),
      result.failures.join("; "),
    );
  });
});

test("AC-DLV-025 dist manifest mode maps index.html to / and checks both directions (REQ-DLV-025)", async () => {
  const distManifest = {
    files: [
      { path: "index.html" },
      { path: "manifest.webmanifest" },
      { path: "sw.js" },
      { path: "assets/app.js" },
      { path: "assets/app.css" },
      { path: "icons/192.v2.png" },
      { path: "icons/512.v2.png" },
      { path: "manifest.json" },
    ],
  };
  await withServer(makeRoutes(defaultBodies()), async (baseUrl) => {
    const pass = await checkBudgets({ baseUrl, distManifest });
    assert.equal(pass.ok, true, pass.failures.join("; "));
  });
  const bloated = {
    files: [...distManifest.files, { path: "icons/999.v2.png" }],
  };
  const routes = makeRoutes(defaultBodies());
  routes.set("/icons/999.v2.png", {
    body: ICON192,
    contentType: "image/png",
  });
  await withServer(routes, async (baseUrl) => {
    const result = await checkBudgets({ baseUrl, distManifest: bloated });
    assert.equal(result.ok, false);
    assert.ok(
      result.failures.some((f) =>
        f.startsWith("missing-reference:/icons/999.v2.png"),
      ),
      result.failures.join("; "),
    );
  });
});

test("AC-DLV-025 fallback mode without a dist manifest cross-checks HTML links against precache (REQ-DLV-025)", async () => {
  await withServer(makeRoutes(defaultBodies()), async (baseUrl) => {
    const pass = await checkBudgets({ baseUrl, manifestPath: null });
    assert.equal(pass.ok, true, pass.failures.join("; "));
  });
  const bodies = defaultBodies();
  bodies.html = Buffer.from(
    '<link rel="manifest" href="/manifest.webmanifest">' +
      '<link rel="stylesheet" href="/assets/app.css">' +
      '<link rel="stylesheet" href="/assets/extra.css">' +
      '<script type="module" src="/assets/app.js"></script><main>shell</main>',
    "utf8",
  );
  const routes = makeRoutes(bodies);
  routes.set("/assets/extra.css", {
    body: Buffer.from("p{}"),
    contentType: "text/css",
  });
  await withServer(routes, async (baseUrl) => {
    const result = await checkBudgets({ baseUrl, manifestPath: null });
    assert.equal(result.ok, false);
    assert.ok(
      result.failures.some((f) => f.startsWith("extra:/assets/extra.css")),
      result.failures.join("; "),
    );
  });
});

test("AC-DLV-025 redirect instead of 200 fails as missing (REQ-DLV-025)", async () => {
  const routes = makeRoutes(defaultBodies());
  routes.set("/assets/app.js", {
    body: Buffer.from(""),
    contentType: "text/javascript",
    status: 302,
    location: "/assets/app.css",
  });
  await withServer(routes, async (baseUrl) => {
    const result = await checkBudgets({ baseUrl, expectedRoutes: EXPECTED });
    assert.equal(result.ok, false);
    assert.ok(
      result.failures.some((f) => f.startsWith("missing:/assets/app.js")),
      result.failures.join("; "),
    );
  });
});

test("AC-DLV-025 unexpected content type fails (REQ-DLV-025)", async () => {
  const routes = makeRoutes(defaultBodies());
  routes.set("/assets/app.css", {
    body: defaultBodies().css,
    contentType: "text/html; charset=utf-8",
  });
  await withServer(routes, async (baseUrl) => {
    const result = await checkBudgets({ baseUrl, expectedRoutes: EXPECTED });
    assert.equal(result.ok, false);
    assert.ok(
      result.failures.some((f) =>
        f.startsWith("content-type:/assets/app.css"),
      ),
      result.failures.join("; "),
    );
  });
});

test("AC-DLV-025 gzip level is pinned to 9, not 6 (REQ-DLV-025)", async () => {
  // Semi-compressible word pool: gzip-9 reaches exactly 5,120 B while
  // gzip-6 is strictly larger, so a level-6 checker would fail this.
  const words =
    "the quick brown fox jumps over lazy dog deliver shell budget precache level nine ".split(
      " ",
    );
  let state = 42;
  let pool = "";
  while (pool.length < 300000) {
    state = (state * 1103515245 + 12345) >>> 0;
    pool += words[state % words.length] + " ";
  }
  const makeCss = (pad) => `/*${pad}*/.x{color:red}`;
  let lo = 0;
  let hi = pool.length;
  const size9 = (n) => gz9(Buffer.from(makeCss(pool.slice(0, n)), "utf8"));
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (size9(mid) < INLINE_LIMIT) lo = mid + 1;
    else hi = mid;
  }
  let css = null;
  for (let d = -20; d <= 20 && !css; d += 1) {
    const candidate = makeCss(pool.slice(0, lo + d));
    if (gz9(Buffer.from(candidate, "utf8")) === INLINE_LIMIT) {
      css = candidate;
    }
  }
  assert.ok(css, "word-pool padding at exactly the inline limit");
  assert.ok(
    gzipSync(Buffer.from(css, "utf8"), { level: 6 }).length >
      INLINE_LIMIT,
    "oracle: level 6 would exceed the limit for this payload",
  );
  const bodies = defaultBodies();
  bodies.html = Buffer.from(
    '<link rel="manifest" href="/manifest.webmanifest">' +
      '<link rel="stylesheet" href="/assets/app.css">' +
      '<script type="module" src="/assets/app.js"></script>' +
      `<style>${css}</style><main>shell</main>`,
    "utf8",
  );
  await withServer(makeRoutes(bodies), async (baseUrl) => {
    const result = await checkBudgets({ baseUrl, expectedRoutes: EXPECTED });
    assert.equal(result.ok, true, result.failures.join("; "));
    assert.equal(byName(result).inline.measured, INLINE_LIMIT);
  });
});

test("AC-DLV-025 embedded font bytes are counted in shell and precache (REQ-DLV-025)", async () => {
  const bodies = defaultBodies();
  const font = Buffer.from(randomPool(31, 4000), "utf8");
  bodies.css = Buffer.from(
    "body{color:red}@font-face{font-family:f;src:url(/assets/font.woff2)}\n",
    "utf8",
  );
  bodies.sw = Buffer.from(
    'const PRECACHE = ["/", "/manifest.webmanifest", "/assets/app.js", "/assets/app.css", "/assets/font.woff2", "/icons/192.v2.png", "/icons/512.v2.png"];\n',
    "utf8",
  );
  const routes = makeRoutes(bodies);
  routes.set("/assets/font.woff2", {
    body: font,
    contentType: "font/woff2",
  });
  const expected = [...EXPECTED, "/assets/font.woff2"];
  const oracleShell =
    gz9(bodies.html) + gz9(bodies.css) + gz9(bodies.js) + gz9(font);
  const oraclePrecache =
    bodies.html.length +
    bodies.js.length +
    bodies.css.length +
    bodies.manifest.length +
    bodies.sw.length +
    ICON192.length +
    ICON512.length +
    font.length;
  await withServer(routes, async (baseUrl) => {
    const result = await checkBudgets({ baseUrl, expectedRoutes: expected });
    assert.equal(result.ok, true, result.failures.join("; "));
    assert.equal(byName(result).shell.measured, oracleShell);
    assert.equal(byName(result).precache.measured, oraclePrecache);
  });
});

test("AC-DLV-025 non-loopback and non-http BASE_URL refused as usage error (REQ-DLV-025)", () => {
  for (const bad of [
    "https://example.com",
    "http://192.168.1.5:8080",
    "http://10.0.0.1",
    "http://8.8.8.8",
    "ftp://127.0.0.1:21",
    "ws://localhost:9000",
    "not-a-url",
    "",
    undefined,
  ]) {
    assert.throws(
      () => parseBaseUrl(bad),
      (error) => error instanceof UsageError && error.exitCode === 2,
      String(bad),
    );
  }
  for (const good of [
    "http://127.0.0.1:8080",
    "http://127.5.0.9:8080",
    "http://localhost:3000",
    "https://127.0.0.1:8443",
    "http://[::1]:8080",
  ]) {
    assert.equal(parseBaseUrl(good).href, new URL(good).href);
  }
});

test("AC-DLV-025 gzip-encoded JS is measured decoded at exactly the precache limit (REQ-DLV-025)", async () => {
  const bodies = precacheExactBodies(PRECACHE_LIMIT);
  const routes = makeRoutes(bodies);
  routes.set("/assets/app.js", {
    body: bodies.js,
    contentType: "text/javascript",
    encode: ["gzip"],
  });
  const oracleShell = gz9(bodies.html) + gz9(bodies.css) + gz9(bodies.js);
  await withServer(routes, async (baseUrl) => {
    const result = await checkBudgets({ baseUrl, expectedRoutes: EXPECTED });
    assert.equal(result.ok, true, result.failures.join("; "));
    assert.equal(byName(result).precache.measured, PRECACHE_LIMIT);
    assert.equal(byName(result).shell.measured, oracleShell);
  });
});

test("AC-DLV-025 gzip-encoded JS one byte over the decoded precache limit fails (REQ-DLV-025)", async () => {
  const bodies = precacheExactBodies(PRECACHE_LIMIT + 1);
  const routes = makeRoutes(bodies);
  routes.set("/assets/app.js", {
    body: bodies.js,
    contentType: "text/javascript",
    encode: ["gzip"],
  });
  await withServer(routes, async (baseUrl) => {
    const result = await checkBudgets({ baseUrl, expectedRoutes: EXPECTED });
    assert.equal(result.ok, false);
    assert.equal(byName(result).precache.measured, PRECACHE_LIMIT + 1);
    assert.ok(result.failures.some((f) => f.startsWith("budget:precache")));
  });
});

test("AC-DLV-025 encoded HTML/SW/manifest parse and measure identically to unencoded (REQ-DLV-025)", async () => {
  const bodies = defaultBodies();
  let plain;
  await withServer(makeRoutes(bodies), async (baseUrl) => {
    plain = await checkBudgets({ baseUrl, expectedRoutes: EXPECTED });
  });
  assert.equal(plain.ok, true, plain.failures.join("; "));
  const routes = makeRoutes(bodies);
  routes.set("/", {
    body: bodies.html,
    contentType: "text/html; charset=utf-8",
    encode: ["gzip"],
  });
  routes.set("/sw.js", {
    body: bodies.sw,
    contentType: "text/javascript",
    encode: ["br"],
  });
  routes.set("/manifest.webmanifest", {
    body: bodies.manifest,
    contentType: "application/manifest+json",
    encode: ["deflate"],
  });
  routes.set("/assets/app.css", {
    body: bodies.css,
    contentType: "text/css; charset=utf-8",
    encode: ["gzip", "br"],
  });
  await withServer(routes, async (baseUrl) => {
    const encoded = await checkBudgets({ baseUrl, expectedRoutes: EXPECTED });
    assert.equal(encoded.ok, true, encoded.failures.join("; "));
    assert.deepEqual(encoded.budgets, plain.budgets);
  });
});

test("AC-DLV-025 unknown content-encoding is a contract failure (REQ-DLV-025)", async () => {
  const routes = makeRoutes(defaultBodies());
  routes.set("/assets/app.js", {
    body: defaultBodies().js,
    contentType: "text/javascript",
    contentEncoding: "compress",
  });
  await withServer(routes, async (baseUrl) => {
    const result = await checkBudgets({ baseUrl, expectedRoutes: EXPECTED });
    assert.equal(result.ok, false);
    assert.ok(
      result.failures.some((f) => f.startsWith("encoding:/assets/app.js")),
      result.failures.join("; "),
    );
  });
});

test("AC-DLV-025 decompression bomb fails fast instead of hanging (REQ-DLV-025)", async () => {
  const routes = makeRoutes(defaultBodies());
  routes.set("/assets/app.js", {
    body: gzipSync(Buffer.alloc(16 * 1024 * 1024, 0x61)),
    contentType: "text/javascript",
    contentEncoding: "gzip",
  });
  await withServer(routes, async (baseUrl) => {
    const started = Date.now();
    const result = await checkBudgets({ baseUrl, expectedRoutes: EXPECTED });
    assert.ok(Date.now() - started < 10000, "bomb must fail fast");
    assert.equal(result.ok, false);
    assert.ok(
      result.failures.some((f) => f.startsWith("encoding-too-large:/assets/app.js")),
      result.failures.join("; "),
    );
  });
});

test("AC-DLV-025 CLI subprocess exit 0 with three budget lines and empty stderr (REQ-DLV-025)", async () => {
  await withServer(makeRoutes(defaultBodies()), async (baseUrl) => {
    const run = await runCli({
      BASE_URL: baseUrl,
      CHECK_BUDGETS_NO_DIST_MANIFEST: "1",
    });
    assert.equal(run.status, 0, run.stderr);
    assert.equal(run.stderr, "");
    const lines = run.stdout.trim().split("\n");
    assert.equal(lines.length, 3, run.stdout);
    assert.match(lines[0], /^shell: measured=\d+ limit=61440 margin=-?\d+$/);
    assert.match(lines[1], /^inline: measured=\d+ limit=5120 margin=-?\d+$/);
    assert.match(lines[2], /^precache: measured=\d+ limit=184320 margin=-?\d+$/);
  });
});

test("AC-DLV-025 CLI subprocess exit 1 on budget failure without printing bodies (REQ-DLV-025)", async () => {
  const bodies = precacheExactBodies(PRECACHE_LIMIT);
  bodies.js = Buffer.concat([
    bodies.js,
    Buffer.from("\n//DO_NOT_PRINT_BODY_MARKER\n"),
  ]);
  await withServer(makeRoutes(bodies), async (baseUrl) => {
    const run = await runCli({
      BASE_URL: baseUrl,
      CHECK_BUDGETS_NO_DIST_MANIFEST: "1",
    });
    assert.equal(run.status, 1, run.stdout + run.stderr);
    assert.match(run.stderr, /FAIL budget:precache/);
    assert.match(run.stdout, /^precache: measured=/m);
    assert.ok(!run.stdout.includes("DO_NOT_PRINT_BODY_MARKER"));
    assert.ok(!run.stderr.includes("DO_NOT_PRINT_BODY_MARKER"));
  });
});

test("AC-DLV-025 CLI subprocess exit 1 on missing and extra assets (REQ-DLV-025)", async () => {
  const missingRoutes = makeRoutes(defaultBodies());
  missingRoutes.delete("/assets/app.js");
  await withServer(missingRoutes, async (baseUrl) => {
    const run = await runCli({
      BASE_URL: baseUrl,
      CHECK_BUDGETS_NO_DIST_MANIFEST: "1",
    });
    assert.equal(run.status, 1, run.stdout + run.stderr);
    assert.match(run.stderr, /FAIL missing:\/assets\/app\.js/);
  });
  const bodies = defaultBodies();
  bodies.html = Buffer.from(
    '<link rel="manifest" href="/manifest.webmanifest">' +
      '<link rel="stylesheet" href="/assets/app.css">' +
      '<link rel="stylesheet" href="/assets/extra.css">' +
      '<script type="module" src="/assets/app.js"></script><main>shell</main>',
    "utf8",
  );
  const extraRoutes = makeRoutes(bodies);
  extraRoutes.set("/assets/extra.css", {
    body: Buffer.from("p{}"),
    contentType: "text/css",
  });
  await withServer(extraRoutes, async (baseUrl) => {
    const run = await runCli({
      BASE_URL: baseUrl,
      CHECK_BUDGETS_NO_DIST_MANIFEST: "1",
    });
    assert.equal(run.status, 1, run.stdout + run.stderr);
    assert.match(run.stderr, /FAIL extra:\/assets\/extra\.css/);
  });
});

test("AC-DLV-025 trickling response hits the hard per-request deadline (REQ-DLV-025)", async () => {
  const routes = makeRoutes(defaultBodies());
  routes.set("/assets/app.js", {
    body: Buffer.from(""),
    contentType: "text/javascript",
    drip: true,
    dripMs: 2500,
  });
  await withServer(routes, async (baseUrl) => {
    const started = Date.now();
    const result = await checkBudgets({
      baseUrl,
      expectedRoutes: EXPECTED,
      requestTimeoutMs: 200,
      overallTimeoutMs: 10000,
    });
    assert.ok(Date.now() - started < 2000, "deadline must cut the trickle");
    assert.equal(result.ok, false);
    assert.ok(
      result.failures.some((f) => f.startsWith("timeout:/assets/app.js")),
      result.failures.join("; "),
    );
  });
});

test("AC-DLV-025 overall deadline bounds the whole run (REQ-DLV-025)", async () => {
  const routes = makeRoutes(defaultBodies());
  routes.set("/assets/app.js", {
    body: Buffer.from(""),
    contentType: "text/javascript",
    drip: true,
    dripMs: 2500,
  });
  await withServer(routes, async (baseUrl) => {
    const started = Date.now();
    const result = await checkBudgets({
      baseUrl,
      expectedRoutes: EXPECTED,
      requestTimeoutMs: 10000,
      overallTimeoutMs: 250,
    });
    assert.ok(Date.now() - started < 2000, "overall deadline must bound the run");
    assert.equal(result.ok, false);
    assert.ok(
      result.failures.some((f) => f.startsWith("timeout:")),
      result.failures.join("; "),
    );
  });
});

test("AC-DLV-025 off-origin precache and expected entries are never fetched (REQ-DLV-025)", async () => {
  const otherRoutes = new Map([
    ["/x.js", { body: Buffer.from("x();"), contentType: "text/javascript" }],
    ["/y.js", { body: Buffer.from("y();"), contentType: "text/javascript" }],
  ]);
  await withServer(otherRoutes, async (otherBase, otherSeen) => {
    const otherPort = new URL(otherBase).port;
    const bodies = defaultBodies();
    bodies.sw = Buffer.from(
      `const PRECACHE = ["/", "/manifest.webmanifest", "/assets/app.js", "/assets/app.css", "/icons/192.v2.png", "/icons/512.v2.png", "//127.0.0.1:${otherPort}/x.js", "http://127.0.0.1:${otherPort}/y.js"];\n`,
      "utf8",
    );
    await withServer(makeRoutes(bodies), async (baseUrl) => {
      const result = await checkBudgets({ baseUrl, manifestPath: null });
      assert.equal(result.ok, false);
      assert.ok(
        result.failures.some((f) => f.startsWith("off-origin:")),
        result.failures.join("; "),
      );
    });
    assert.equal(otherSeen.paths.length, 0, "off-origin precache must never be requested");
    await withServer(makeRoutes(defaultBodies()), async (baseUrl) => {
      const result = await checkBudgets({
        baseUrl,
        expectedRoutes: [...EXPECTED, `//127.0.0.1:${otherPort}/x.js`],
      });
      assert.equal(result.ok, false);
      assert.ok(
        result.failures.some((f) => f.startsWith("off-origin:")),
        result.failures.join("; "),
      );
    });
    assert.equal(otherSeen.paths.length, 0, "off-origin expected route must never be requested");
  });
});

test("AC-DLV-025 prototype fixtures are never fetched nor counted (REQ-DLV-025)", async () => {
  const bodies = defaultBodies();
  bodies.html = Buffer.from(
    '<link rel="manifest" href="/manifest.webmanifest">' +
      '<link rel="stylesheet" href="/assets/app.css">' +
      '<script type="module" src="/assets/app.js"></script>' +
      '<main><a href="/prototype/page.html">preview</a>' +
      '<p>only mentioned in prose: /prototype/only-text.html</p>' +
      '<!-- /prototype/page.html --></main>',
    "utf8",
  );
  const routes = makeRoutes(bodies);
  routes.set("/prototype/page.html", {
    body: Buffer.from("<p>prototype fixture DO_NOT_COUNT</p>"),
    contentType: "text/html",
  });
  routes.set("/prototype/only-text.html", {
    body: Buffer.from("<p>prototype fixture DO_NOT_COUNT</p>"),
    contentType: "text/html",
  });
  const oraclePrecache =
    bodies.html.length +
    bodies.js.length +
    bodies.css.length +
    bodies.manifest.length +
    bodies.sw.length +
    ICON192.length +
    ICON512.length;
  await withServer(routes, async (baseUrl, seen) => {
    const result = await checkBudgets({ baseUrl, expectedRoutes: EXPECTED });
    assert.equal(result.ok, true, result.failures.join("; "));
    assert.equal(byName(result).precache.measured, oraclePrecache);
    assert.ok(!seen.paths.includes("/prototype/page.html"), seen.paths.join(","));
    assert.ok(!seen.paths.includes("/prototype/only-text.html"), seen.paths.join(","));
  });
});

// A synthetic dist manifest matching the default fixture routes
// (manifest.json itself included: it is build metadata, never served).
function writeFixtureManifest(extraFiles = []) {
  const dir = mkdtempSync(join(tmpdir(), "deliver-budgets-"));
  const files = [
    "index.html",
    "manifest.webmanifest",
    "sw.js",
    "assets/app.js",
    "assets/app.css",
    "icons/192.v2.png",
    "icons/512.v2.png",
    "manifest.json",
    ...extraFiles,
  ].map((path) => ({ path }));
  const manifestPath = join(dir, "manifest.json");
  writeFileSync(manifestPath, JSON.stringify({ files }));
  return { dir, manifestPath };
}

function extraAssetBodies() {
  const bodies = defaultBodies();
  bodies.html = Buffer.from(
    '<link rel="manifest" href="/manifest.webmanifest">' +
      '<link rel="stylesheet" href="/assets/app.css">' +
      '<link rel="stylesheet" href="/assets/extra.css">' +
      '<script type="module" src="/assets/app.js"></script><main>shell</main>',
    "utf8",
  );
  bodies.sw = Buffer.from(
    'const PRECACHE = ["/", "/manifest.webmanifest", "/assets/app.js", "/assets/app.css", "/assets/extra.css", "/icons/192.v2.png", "/icons/512.v2.png"];\n',
    "utf8",
  );
  const routes = makeRoutes(bodies);
  routes.set("/assets/extra.css", {
    body: Buffer.from("p{}"),
    contentType: "text/css",
  });
  return routes;
}

test("AC-DLV-025 default manifestPath resolves to the repo ui/dist/manifest.json (REQ-DLV-025)", () => {
  const path = defaultDistManifestPath();
  assert.ok(
    path.replaceAll("\\", "/").endsWith("ui/dist/manifest.json"),
    path,
  );
  assert.ok(existsSync(path), `default dist manifest must exist: ${path}`);
  const parsed = JSON.parse(readFileSync(path, "utf8"));
  const routes = routesFromDistManifest(parsed);
  assert.ok(routes.includes("/"), "index.html maps to /");
  assert.ok(routes.includes("/sw.js"));
  assert.ok(routes.some((r) => /\.js$/.test(r)), routes.join(","));
  assert.ok(routes.some((r) => /\.css$/.test(r)), routes.join(","));
  assert.ok(!routes.includes("/manifest.json"), "manifest.json is never served");
  assert.equal(
    routes.length,
    parsed.files.filter((f) => f.path !== "manifest.json").length,
  );
});

test("AC-DLV-025 CHECK_BUDGETS_NO_DIST_MANIFEST only exactly '1' enables fallback (REQ-DLV-025)", async () => {
  assert.equal(manifestPathFromEnv({}), undefined, "unset keeps the default");
  assert.equal(
    manifestPathFromEnv({ CHECK_BUDGETS_NO_DIST_MANIFEST: "0" }),
    undefined,
  );
  assert.equal(
    manifestPathFromEnv({ CHECK_BUDGETS_NO_DIST_MANIFEST: "" }),
    undefined,
  );
  assert.equal(
    manifestPathFromEnv({ CHECK_BUDGETS_NO_DIST_MANIFEST: "true" }),
    undefined,
  );
  assert.equal(
    manifestPathFromEnv({ CHECK_BUDGETS_NO_DIST_MANIFEST: "1" }),
    null,
    "exactly '1' forces fallback",
  );
  assert.equal(
    manifestPathFromEnv({ CHECK_BUDGETS_MANIFEST: "/some/manifest.json" }),
    "/some/manifest.json",
  );
  assert.equal(
    manifestPathFromEnv({
      CHECK_BUDGETS_NO_DIST_MANIFEST: "1",
      CHECK_BUDGETS_MANIFEST: "/some/manifest.json",
    }),
    null,
    "explicit fallback wins over CHECK_BUDGETS_MANIFEST",
  );
  // Subprocess: "0" and "" must NOT disable the cross-check, so the
  // extra-precached-asset fixture still fails against the manifest.
  const { dir, manifestPath } = writeFixtureManifest();
  try {
    for (const value of ["0", ""]) {
      await withServer(extraAssetBodies(), async (baseUrl) => {
        const run = await runCli({
          BASE_URL: baseUrl,
          CHECK_BUDGETS_MANIFEST: manifestPath,
          CHECK_BUDGETS_NO_DIST_MANIFEST: value,
        });
        assert.equal(run.status, 1, `value=${JSON.stringify(value)}: ${run.stdout}${run.stderr}`);
        assert.match(run.stderr, /FAIL extra:\/assets\/extra\.css/);
      });
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("AC-DLV-025 CLI default dist manifest: matching fixture exits 0 (REQ-DLV-025)", async () => {
  const { dir, manifestPath } = writeFixtureManifest();
  try {
    await withServer(makeRoutes(defaultBodies()), async (baseUrl) => {
      const run = await runCli({
        BASE_URL: baseUrl,
        CHECK_BUDGETS_MANIFEST: manifestPath,
        CHECK_BUDGETS_NO_DIST_MANIFEST: undefined,
      });
      assert.equal(run.status, 0, run.stderr);
      assert.equal(run.stderr, "");
      assert.equal(run.stdout.trim().split("\n").length, 3, run.stdout);
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("AC-DLV-025 CLI default dist manifest: extra precached asset not in manifest exits 1, fallback passes (REQ-DLV-025)", async () => {
  const { dir, manifestPath } = writeFixtureManifest();
  try {
    await withServer(extraAssetBodies(), async (baseUrl) => {
      const run = await runCli({
        BASE_URL: baseUrl,
        CHECK_BUDGETS_MANIFEST: manifestPath,
        CHECK_BUDGETS_NO_DIST_MANIFEST: undefined,
      });
      assert.equal(run.status, 1, run.stdout + run.stderr);
      assert.match(run.stderr, /FAIL extra:\/assets\/extra\.css/);
      // Same fixture under fallback mode passes: this is what separates
      // the default manifest cross-check from fallback.
      const fallback = await runCli({
        BASE_URL: baseUrl,
        CHECK_BUDGETS_MANIFEST: undefined,
        CHECK_BUDGETS_NO_DIST_MANIFEST: "1",
      });
      assert.equal(fallback.status, 0, fallback.stderr);
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("AC-DLV-025 CLI default dist manifest: missing manifest route exits 1 (REQ-DLV-025)", async () => {
  const { dir, manifestPath } = writeFixtureManifest(["assets/missing.js"]);
  try {
    await withServer(makeRoutes(defaultBodies()), async (baseUrl) => {
      const run = await runCli({
        BASE_URL: baseUrl,
        CHECK_BUDGETS_MANIFEST: manifestPath,
        CHECK_BUDGETS_NO_DIST_MANIFEST: undefined,
      });
      assert.equal(run.status, 1, run.stdout + run.stderr);
      assert.match(run.stderr, /FAIL missing:\/assets\/missing\.js/);
      assert.match(run.stderr, /FAIL missing-reference:\/assets\/missing\.js/);
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

function writeManifestText(text) {
  const dir = mkdtempSync(join(tmpdir(), "deliver-budgets-"));
  const manifestPath = join(dir, "manifest.json");
  writeFileSync(manifestPath, text);
  return { dir, manifestPath };
}

test("AC-DLV-025 CLI invalid CHECK_BUDGETS_MANIFEST override fails closed (REQ-DLV-025)", async () => {
  const cases = [
    ["nonexistent override", (dir) => join(dir, "does-not-exist.json"), /FAIL manifest:missing/],
    ["directory override", (dir) => dir, /FAIL manifest:unreadable/],
  ];
  for (const [label, pick, pattern] of cases) {
    const { dir } = writeManifestText("{}");
    try {
      await withServer(extraAssetBodies(), async (baseUrl) => {
        const run = await runCli({
          BASE_URL: baseUrl,
          CHECK_BUDGETS_MANIFEST: pick(dir),
          CHECK_BUDGETS_NO_DIST_MANIFEST: undefined,
        });
        assert.equal(run.status, 1, `${label}: ${run.stdout}${run.stderr}`);
        assert.match(run.stderr, pattern, label);
        assert.match(run.stdout, /^shell: measured=/m, label);
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
  const textCases = [
    ["invalid JSON", "not json{", /FAIL manifest:invalid-json/],
    ["zero file rows", JSON.stringify({ files: [] }), /FAIL manifest:invalid-rows/],
    ["no files array", JSON.stringify({}), /FAIL manifest:invalid-rows/],
  ];
  for (const [label, text, pattern] of textCases) {
    const { dir, manifestPath } = writeManifestText(text);
    try {
      await withServer(extraAssetBodies(), async (baseUrl) => {
        const run = await runCli({
          BASE_URL: baseUrl,
          CHECK_BUDGETS_MANIFEST: manifestPath,
          CHECK_BUDGETS_NO_DIST_MANIFEST: undefined,
        });
        assert.equal(run.status, 1, `${label}: ${run.stdout}${run.stderr}`);
        assert.match(run.stderr, pattern, label);
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

test("AC-DLV-025 library manifest path pointing nowhere fails, never fallback (REQ-DLV-025)", async () => {
  await withServer(makeRoutes(defaultBodies()), async (baseUrl) => {
    const missing = await checkBudgets({
      baseUrl,
      manifestPath: join(tmpdir(), "deliver-budgets-no-such-manifest.json"),
    });
    assert.equal(missing.ok, false);
    assert.ok(
      missing.failures.some((f) => f === "manifest:missing"),
      missing.failures.join("; "),
    );
    const empty = await checkBudgets({ baseUrl, distManifest: { files: [] } });
    assert.equal(empty.ok, false);
    assert.ok(
      empty.failures.some((f) => f === "manifest:invalid-rows"),
      empty.failures.join("; "),
    );
    // Explicit null remains the only library route to fallback mode.
    const fallback = await checkBudgets({ baseUrl, manifestPath: null });
    assert.equal(fallback.ok, true, fallback.failures.join("; "));
  });
});

test("AC-DLV-025 empty CHECK_BUDGETS_MANIFEST keeps the default cross-check (REQ-DLV-025)", async () => {
  assert.equal(manifestPathFromEnv({ CHECK_BUDGETS_MANIFEST: "" }), undefined);
  assert.equal(manifestPathFromEnv({ CHECK_BUDGETS_MANIFEST: "   " }), undefined);
  assert.equal(
    manifestPathFromEnv({ CHECK_BUDGETS_MANIFEST: "  /some/manifest.json  " }),
    "/some/manifest.json",
  );
  for (const value of ["", "   "]) {
    await withServer(extraAssetBodies(), async (baseUrl) => {
      // Default (real committed) manifest in force: its hashed routes
      // are not served by this fixture, so the run must fail.
      const run = await runCli({
        BASE_URL: baseUrl,
        CHECK_BUDGETS_MANIFEST: value,
        CHECK_BUDGETS_NO_DIST_MANIFEST: undefined,
      });
      assert.equal(run.status, 1, `value=${JSON.stringify(value)}: ${run.stdout}${run.stderr}`);
      assert.match(run.stderr, /FAIL (missing|extra):/, `value=${JSON.stringify(value)}`);
      const fallback = await runCli({
        BASE_URL: baseUrl,
        CHECK_BUDGETS_MANIFEST: value,
        CHECK_BUDGETS_NO_DIST_MANIFEST: "1",
      });
      assert.equal(fallback.status, 0, `value=${JSON.stringify(value)} fallback: ${fallback.stderr}`);
    });
  }
});

test("AC-DLV-025 CLI manifest override with non-object JSON fails closed (REQ-DLV-025)", async () => {
  // Every valid-JSON but unusable manifest shape must fail as
  // invalid-rows (exit 1), never slip into the fallback contract.
  // `null` in particular must not be usable as a not-parsed sentinel.
  for (const text of ["null", "false", "0", "[]", '"x"', "{}", '{"files":null}']) {
    const { dir, manifestPath } = writeManifestText(text);
    try {
      await withServer(extraAssetBodies(), async (baseUrl) => {
        const run = await runCli({
          BASE_URL: baseUrl,
          CHECK_BUDGETS_MANIFEST: manifestPath,
          CHECK_BUDGETS_NO_DIST_MANIFEST: undefined,
        });
        assert.equal(run.status, 1, `${text}: ${run.stdout}${run.stderr}`);
        assert.match(run.stderr, /FAIL manifest:invalid-rows/, text);
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

test("AC-DLV-025 library distManifest non-object values fail closed (REQ-DLV-025)", async () => {
  await withServer(makeRoutes(defaultBodies()), async (baseUrl) => {
    for (const value of [null, false, 0, "x", [], {}, { files: null }]) {
      const result = await checkBudgets({ baseUrl, distManifest: value });
      assert.equal(result.ok, false, JSON.stringify(value));
      assert.ok(
        result.failures.some((f) => f === "manifest:invalid-rows"),
        `${JSON.stringify(value)}: ${result.failures.join("; ")}`,
      );
    }
    for (const value of [null, "x", {}]) {
      const result = await checkBudgets({ baseUrl, expectedRoutes: value });
      assert.equal(result.ok, false, `expectedRoutes=${JSON.stringify(value)}`);
      assert.ok(
        result.failures.some((f) => f === "manifest:invalid-rows"),
        `expectedRoutes=${JSON.stringify(value)}: ${result.failures.join("; ")}`,
      );
    }
  });
});

test("AC-DLV-025 library whitespace manifestPath uses the default manifest (REQ-DLV-025)", async () => {
  await withServer(makeRoutes(defaultBodies()), async (baseUrl) => {
    for (const manifestPath of ["   ", ""]) {
      const result = await checkBudgets({ baseUrl, manifestPath });
      // Default (real committed) manifest in force: the fixture routes
      // do not match it, so this fails with manifest-derived lines.
      assert.equal(result.ok, false, JSON.stringify(manifestPath));
      assert.ok(
        !result.failures.some((f) => f.startsWith("manifest:")),
        `${JSON.stringify(manifestPath)}: default manifest must load: ${result.failures.join("; ")}`,
      );
      assert.ok(
        result.failures.some((f) => f.startsWith("missing:") || f.startsWith("extra:")),
        `${JSON.stringify(manifestPath)}: ${result.failures.join("; ")}`,
      );
    }
    const fallback = await checkBudgets({ baseUrl, manifestPath: null });
    assert.equal(fallback.ok, true, fallback.failures.join("; "));
  });
});

test("AC-DLV-025 CLI manifest override with invalid file rows fails closed (REQ-DLV-025)", async () => {
  for (const text of [
    '{"files":[null]}',
    '{"files":[{}]}',
    '{"files":[{"path":""}]}',
    '{"files":[{"path":5}]}',
  ]) {
    const { dir, manifestPath } = writeManifestText(text);
    try {
      await withServer(extraAssetBodies(), async (baseUrl) => {
        const run = await runCli({
          BASE_URL: baseUrl,
          CHECK_BUDGETS_MANIFEST: manifestPath,
          CHECK_BUDGETS_NO_DIST_MANIFEST: undefined,
        });
        assert.equal(run.status, 1, `${text}: ${run.stdout}${run.stderr}`);
        assert.match(run.stderr, /FAIL manifest:invalid-rows/, text);
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

test("AC-DLV-025 library distManifest with invalid file rows fails closed (REQ-DLV-025)", async () => {
  await withServer(makeRoutes(defaultBodies()), async (baseUrl) => {
    for (const value of [
      { files: [null] },
      { files: [{}] },
      { files: [{ path: "" }] },
      { files: [{ path: 5 }] },
    ]) {
      const result = await checkBudgets({ baseUrl, distManifest: value });
      assert.equal(result.ok, false, JSON.stringify(value));
      assert.ok(
        result.failures.some((f) => f === "manifest:invalid-rows"),
        `${JSON.stringify(value)}: ${result.failures.join("; ")}`,
      );
    }
  });
});

test("AC-DLV-025 served web manifest with invalid shape fails closed (REQ-DLV-025)", async () => {
  for (const body of ["null", '"x"', "[]", '{"icons":"x"}', '{"icons":null}']) {
    const bodies = defaultBodies();
    bodies.manifest = Buffer.from(body, "utf8");
    await withServer(makeRoutes(bodies), async (baseUrl) => {
      const result = await checkBudgets({ baseUrl, expectedRoutes: EXPECTED });
      assert.equal(result.ok, false, body);
      assert.ok(
        result.failures.some(
          (f) => f === "contract:invalid-manifest:/manifest.webmanifest",
        ),
        `${body}: ${result.failures.join("; ")}`,
      );
    });
  }
  for (const body of ["{}", '{"icons":[]}']) {
    const bodies = defaultBodies();
    bodies.manifest = Buffer.from(body, "utf8");
    await withServer(makeRoutes(bodies), async (baseUrl) => {
      const result = await checkBudgets({ baseUrl, expectedRoutes: EXPECTED });
      assert.equal(result.ok, true, `${body}: ${result.failures.join("; ")}`);
      assert.ok(
        !result.failures.some((f) => f.startsWith("contract:invalid-manifest")),
        body,
      );
    });
  }
});

test("AC-DLV-025 CLI refuses non-loopback BASE_URL with exit 2 (REQ-DLV-025)", () => {
  const script = join(dirname(fileURLToPath(import.meta.url)), "../scripts/check-budgets.mjs");
  for (const env of [
    { BASE_URL: "https://example.com" },
    { BASE_URL: "http://192.168.1.5:8080" },
    {},
  ]) {
    const childEnv = { ...process.env };
    if (env.BASE_URL) childEnv.BASE_URL = env.BASE_URL;
    else delete childEnv.BASE_URL;
    const run = spawnSync(process.execPath, [script], {
      encoding: "utf8",
      env: childEnv,
      timeout: 30000,
    });
    assert.equal(run.status, 2, `${JSON.stringify(env)} -> ${run.stderr}`);
    assert.match(run.stderr, /BASE_URL/);
    assert.equal(run.stdout, "", "no budget report on usage error");
  }
});
