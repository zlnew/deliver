// REQ-DLV-025 / AC-DLV-025: served shell budget gate (TASK-031).
// Every expected byte count below is computed here with node:zlib as an
// independent oracle from the fixture bodies the test itself constructs;
// nothing is copied from the checker under test. Boundary payloads are
// searched (binary search over a deterministic incompressible pool) so
// their gzip-9 / raw sizes land exactly on, or one byte over, each limit.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createServer } from "node:http";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import {
  GZIP_LEVEL,
  LIMITS,
  UsageError,
  checkBudgets,
  extractHtmlLinks,
  extractSwPrecache,
  parseBaseUrl,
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
    res.writeHead(route.status ?? 200, {
      "content-type": route.contentType,
      ...(route.location ? { location: route.location } : {}),
    });
    res.end(route.status && route.status >= 300 ? "" : route.body);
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

test("AC-DLV-025 identical bodies at two precache routes counted once by digest (REQ-DLV-025)", async () => {
  const bodies = defaultBodies();
  const icon = Buffer.from("one-icon-body-served-at-both-routes");
  const jsAt = (k) => Buffer.from(`console.log(1);\n/*${"a".repeat(k)}*/\n`);
  const others =
    bodies.html.length +
    bodies.css.length +
    bodies.manifest.length +
    bodies.sw.length +
    icon.length; // counted once by digest, although served at two routes
  const k = PRECACHE_LIMIT - others - jsAt(0).length;
  assert.ok(k > 0);
  bodies.js = jsAt(k);
  const routes = makeRoutes(bodies);
  routes.set("/icons/192.v2.png", { body: icon, contentType: "image/png" });
  routes.set("/icons/512.v2.png", { body: icon, contentType: "image/png" });
  await withServer(routes, async (baseUrl) => {
    const result = await checkBudgets({ baseUrl, expectedRoutes: EXPECTED });
    assert.equal(result.ok, true, result.failures.join("; "));
    assert.equal(byName(result).precache.measured, PRECACHE_LIMIT);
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
