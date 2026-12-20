// Served shell budget gate (REQ-DLV-025 / AC-DLV-025, TASK-031).
//
// Fetches the ACTUAL embedded routes of a running `deliver serve` over
// loopback and checks the codec budgets against the SERVED bytes (the
// Rust suite in crates/deliver-server/tests/assets.rs checks the same
// ceilings against the embedded dist on disk; this gate checks what a
// client really receives). Shell routes are public (REST §3.11), so no
// bearer is ever sent. Response bodies are never printed.
//
// Usage (integration check against a real server, not part of node --test):
//   cargo build                       # in the repo root
//   target/debug/deliver serve --db <tmp.db> --bind 127.0.0.1:<port>
//   BASE_URL=http://127.0.0.1:<port> node ui/scripts/check-budgets.mjs
// BASE_URL is required, must be an http(s) loopback origin (localhost,
// 127.0.0.0/8 or ::1) and is refused otherwise with exit code 2.
// Exit 0 = all budgets and the asset contract hold; 1 = a budget or
// contract failure; 2 = usage error. On completion three lines are
// printed, one per budget: name, measured, limit, margin (limit -
// measured, negative when over).
//
// Budgets (08-tech-stack-and-rdd-tdd-edd.md §3 item 6, 04-web-ui-mockups
// §5): per-response gzip at fixed level 9 of the initial HTML+CSS+JS
// (fonts embedded via HTML links or CSS url() count too; prototype
// fixtures are never shipped routes and never fetched) <= 61,440 B;
// gzip-9 of the combined inline <style> critical CSS <= 5,120 B (those
// bytes are already inside the HTML counted above, never added twice);
// sum of unique decoded precache bodies (icons and the web manifest
// included, de-duplicated by body digest so duplicate precache entries
// or identical bodies count once, no gzip discount) <= 184,320 B.
//
// Asset contract, both directions:
//  * Referenced set R = routes linked from `/` (stylesheet, script,
//    manifest, icon and font <link>s), routes in the `/sw.js` PRECACHE
//    list, icon srcs in the web manifest, and font url()s in served CSS.
//  * Expected set E: when a dist manifest is available (default:
//    ui/dist/manifest.json next to this script; tests may pass an
//    explicit distManifest object or expectedRoutes instead), E is its
//    file list mapped to routes (index.html -> /, manifest.json itself
//    is build metadata and never served, so it is excluded). Every
//    route in R must be in E (else `extra:`) and every route in E
//    except /sw.js itself must be referenced by the shell (else
//    `missing-reference:`); /sw.js is fetched directly as a fixed route.
//  * Fallback when no dist manifest exists: HTML-linked CSS/JS/manifest/
//    font routes must appear in the precache list and every precached
//    route must be linked from the HTML, named by the web manifest, or
//    be `/` (else `extra:`). This cannot detect a route added
//    consistently to both HTML and precache; the dist manifest can.
//  * Every fetched route (R ∪ E ∪ {/, /sw.js}) must answer 200 — a
//    redirect or any other status is `missing:` — with the content type
//    its extension implies (else `content-type:`).
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { get as httpGet } from "node:http";
import { get as httpsGet } from "node:https";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { gzipSync } from "node:zlib";

export const LIMITS = {
  shellGzipBytes: 61440,
  inlineCssGzipBytes: 5120,
  precacheRawBytes: 184320,
};
export const GZIP_LEVEL = 9;

export class UsageError extends Error {
  constructor(message) {
    super(message);
    this.name = "UsageError";
    this.exitCode = 2;
  }
}

export function parseBaseUrl(value) {
  if (typeof value !== "string" || value.trim() === "") {
    throw new UsageError("BASE_URL is required (loopback http URL of a running deliver serve)");
  }
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new UsageError("BASE_URL is not a valid URL");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new UsageError("BASE_URL must use http or https");
  }
  if (url.username || url.password) {
    throw new UsageError("BASE_URL must not carry credentials");
  }
  if (!isLoopbackHostname(url.hostname)) {
    throw new UsageError("BASE_URL must be a loopback host (localhost, 127.0.0.0/8 or ::1)");
  }
  if (url.pathname !== "/" && url.pathname !== "") {
    throw new UsageError("BASE_URL must be an origin (no path)");
  }
  return url;
}

function isLoopbackHostname(hostname) {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (host === "localhost" || host === "::1") return true;
  const parts = host.split(".");
  return parts.length === 4 && parts[0] === "127" && parts.every((p) => /^\d{1,3}$/.test(p) && Number(p) <= 255);
}

const gzLen = (bytes) => gzipSync(bytes, { level: GZIP_LEVEL }).length;
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

function attribute(tag, name) {
  const match = new RegExp(
    `\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`,
    "i",
  ).exec(tag);
  return match ? (match[1] ?? match[2] ?? match[3] ?? "") : null;
}

const FONT_EXT = /\.(woff2?|ttf|otf|eot)$/i;

// Resolve an href/src against the loopback origin. Returns a pathname
// for same-origin routes, or null for fragments, data:/blob: URLs and
// external URLs (callers record external asset links as failures).
function resolveRoute(raw, origin) {
  if (raw == null) return null;
  const value = raw.trim();
  if (value === "" || value.startsWith("#")) return null;
  if (/^(data|blob|javascript):/i.test(value)) return null;
  try {
    const url = new URL(value, `${origin}/`);
    if (url.origin !== origin) return "external";
    return url.pathname;
  } catch {
    return null;
  }
}

export function extractHtmlLinks(html, origin = "http://127.0.0.1") {
  const links = {
    stylesheets: [],
    scripts: [],
    manifest: [],
    icons: [],
    fonts: [],
    all: [],
    inlineCss: [],
    external: false,
  };
  const add = (bucket, raw) => {
    const route = resolveRoute(raw, origin);
    if (route === "external") links.external = true;
    if (route && route !== "external") {
      bucket.push(route);
      if (!links.all.includes(route)) links.all.push(route);
    }
  };
  for (const match of html.matchAll(/<link\b[^>]*>/gi)) {
    const tag = match[0];
    const href = attribute(tag, "href");
    if (href == null) continue;
    const rel = (attribute(tag, "rel") ?? "").toLowerCase().split(/\s+/);
    const as = (attribute(tag, "as") ?? "").toLowerCase();
    if (rel.includes("stylesheet")) add(links.stylesheets, href);
    if (rel.includes("manifest")) add(links.manifest, href);
    if (rel.includes("icon") || rel.includes("apple-touch-icon")) add(links.icons, href);
    if (as === "font" || FONT_EXT.test(href.split(/[?#]/)[0])) add(links.fonts, href);
    add(links.all, href);
  }
  for (const match of html.matchAll(/<script\b[^>]*>/gi)) {
    const src = attribute(match[0], "src");
    if (src != null) add(links.scripts, src);
  }
  for (const match of html.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)) {
    links.inlineCss.push(match[1]);
  }
  return links;
}

export function extractSwPrecache(swText) {
  const match = /PRECACHE\s*=\s*\[([^\]]*)\]/.exec(swText);
  if (!match) return null;
  return [...match[1].matchAll(/"([^"]*)"|'([^']*)'/g)].map((m) => m[1] ?? m[2]);
}

function extractCssFontUrls(cssText, origin) {
  const fonts = [];
  for (const match of cssText.matchAll(/url\(\s*(?:"([^"]*)"|'([^']*)'|([^)]*))\)/gi)) {
    const raw = (match[1] ?? match[2] ?? match[3] ?? "").trim();
    if (!FONT_EXT.test(raw.split(/[?#]/)[0])) continue;
    const route = resolveRoute(raw, origin);
    if (route && route !== "external" && !fonts.includes(route)) fonts.push(route);
  }
  return fonts;
}

const CONTENT_TYPES = [
  [/\.css$/i, ["text/css"]],
  [/\.m?js$/i, ["text/javascript", "application/javascript"]],
  [/\.webmanifest$/i, ["application/manifest+json", "application/json"]],
  [/\.png$/i, ["image/png"]],
  [/\.jpe?g$/i, ["image/jpeg"]],
  [/\.svg$/i, ["image/svg+xml"]],
  [/\.ico$/i, ["image/x-icon", "image/vnd.microsoft.icon"]],
  [/\.woff2$/i, ["font/woff2", "application/font-woff2"]],
  [/\.woff$/i, ["font/woff", "application/font-woff"]],
  [/\.ttf$/i, ["font/ttf", "application/x-font-ttf", "font/sfnt"]],
  [/\.otf$/i, ["font/otf", "application/x-font-otf", "font/sfnt"]],
];

function expectedContentType(route) {
  if (route === "/") return ["text/html"];
  for (const [pattern, types] of CONTENT_TYPES) {
    if (pattern.test(route)) return types;
  }
  return null;
}

function fetchOnce(url) {
  return new Promise((resolvePromise, reject) => {
    const get = url.protocol === "https:" ? httpsGet : httpGet;
    const req = get(url, { agent: false, headers: { accept: "*/*" } }, (res) => {
      const chunks = [];
      res.on("data", (chunk) => chunks.push(chunk));
      res.on("end", () =>
        resolvePromise({
          status: res.statusCode ?? 0,
          contentType: res.headers["content-type"] ?? "",
          body: Buffer.concat(chunks),
        }),
      );
    });
    req.setTimeout(10000, () => req.destroy(new Error("timeout")));
    req.on("error", reject);
  });
}

export function routesFromDistManifest(distManifest) {
  if (!distManifest || !Array.isArray(distManifest.files)) return null;
  const routes = [];
  for (const file of distManifest.files) {
    const path = file?.path;
    if (typeof path !== "string") return null;
    if (path === "manifest.json") continue;
    routes.push(path === "index.html" ? "/" : `/${path}`);
  }
  return routes;
}

function defaultDistManifestPath() {
  return fileURLToPath(new URL("../dist/manifest.json", import.meta.url));
}

// options: { baseUrl, expectedRoutes?, distManifest?, manifestPath?,
//   limits? } — manifestPath defaults to the built dist manifest when
// neither expectedRoutes nor distManifest is given; pass null to force
// fallback mode. Returns { ok, failures, budgets, routes } without ever
// exposing response bodies. UsageError (exit 2) is thrown for bad
// BASE_URL values only.
export async function checkBudgets(options = {}) {
  const base = parseBaseUrl(options.baseUrl);
  const origin = base.origin;
  const limits = { ...LIMITS, ...(options.limits ?? {}) };
  const failures = [];
  const fail = (line) => {
    if (!failures.includes(line)) failures.push(line);
  };

  let expected = null;
  if (options.expectedRoutes) {
    expected = [...options.expectedRoutes];
  } else if (options.distManifest) {
    expected = routesFromDistManifest(options.distManifest);
    if (!expected) fail("contract:dist-manifest");
  } else {
    const manifestPath =
      options.manifestPath === undefined
        ? defaultDistManifestPath()
        : options.manifestPath;
    if (manifestPath && existsSync(manifestPath)) {
      try {
        expected = routesFromDistManifest(
          JSON.parse(readFileSync(manifestPath, "utf8")),
        );
        if (!expected) fail("contract:dist-manifest");
      } catch {
        fail("contract:dist-manifest");
      }
    }
  }

  const cache = new Map();
  const get = async (route) => {
    if (!cache.has(route)) {
      try {
        cache.set(route, { route, ...(await fetchOnce(new URL(route, `${origin}/`))) });
      } catch {
        cache.set(route, { route, status: 0, contentType: "", body: Buffer.alloc(0) });
      }
    }
    return cache.get(route);
  };
  const fetchedOk = (route) => {
    const entry = cache.get(route);
    return entry && entry.status === 200 ? entry : null;
  };
  const checkContentType = (entry) => {
    const want = expectedContentType(entry.route);
    const got = (entry.contentType || "").split(";")[0].trim().toLowerCase();
    if (!want || !want.includes(got)) fail(`content-type:${entry.route}`);
  };

  // Shell first: everything else is discovered from it.
  const root = await get("/");
  if (root.status !== 200) {
    fail(`missing:/ status=${root.status}`);
    return finish({ failures, limits, html: null, links: null });
  }
  checkContentType(root);
  const html = root.body.toString("utf8");
  const links = extractHtmlLinks(html, origin);
  if (links.external) fail("extra:external-link");

  const swEntry = await get("/sw.js");
  if (swEntry.status !== 200) fail(`missing:/sw.js status=${swEntry.status}`);
  else checkContentType(swEntry);
  const precacheRaw =
    swEntry.status === 200 ? extractSwPrecache(swEntry.body.toString("utf8")) : null;
  if (swEntry.status === 200 && !precacheRaw) fail("contract:sw-precache");
  const precache = precacheRaw ?? [];
  for (const entry of precache) {
    if (!entry.startsWith("/") || entry.startsWith("//")) fail(`contract:sw-precache-entry`);
  }

  const manifestRoutes = [
    ...new Set([...links.manifest, "/manifest.webmanifest"]),
  ];
  const manifestIcons = [];
  for (const route of manifestRoutes) {
    const entry = await get(route);
    if (entry.status !== 200) {
      if (links.manifest.includes(route) || route === "/manifest.webmanifest") {
        // Recorded below as missing when the route is fetched for real;
        // here it only means icon discovery is unavailable.
      }
      continue;
    }
    checkContentType(entry);
    try {
      const parsed = JSON.parse(entry.body.toString("utf8"));
      for (const icon of parsed.icons ?? []) {
        const resolved = resolveRoute(icon?.src, origin);
        if (resolved && resolved !== "external" && !manifestIcons.includes(resolved)) {
          manifestIcons.push(resolved);
        }
      }
    } catch {
      fail(`contract:invalid-manifest:${route}`);
    }
  }

  // Fetch every referenced / expected route once (redirects are not
  // followed, so any non-200 is a missing asset).
  const wanted = new Set([
    "/",
    "/sw.js",
    ...links.all,
    ...precache,
    ...manifestIcons,
    ...(expected ?? []),
  ]);
  for (const route of [...wanted]) {
    const entry = await get(route);
    if (entry.status === 200) checkContentType(entry);
  }

  // Fonts embedded via CSS url() join the initial set (and the
  // referenced set), then get fetched like every other route.
  const cssFonts = [];
  for (const route of links.stylesheets) {
    const entry = fetchedOk(route);
    if (!entry) continue;
    for (const font of extractCssFontUrls(entry.body.toString("utf8"), origin)) {
      if (!cssFonts.includes(font)) cssFonts.push(font);
    }
  }
  for (const route of cssFonts) {
    if (!wanted.has(route)) {
      wanted.add(route);
      const entry = await get(route);
      if (entry.status === 200) checkContentType(entry);
    }
  }

  const referenced = new Set([
    ...links.all,
    ...precache,
    ...manifestIcons,
    ...cssFonts,
  ]);

  if (expected) {
    const expectedSet = new Set(expected);
    for (const route of referenced) {
      if (!expectedSet.has(route)) fail(`extra:${route}`);
    }
    for (const route of expectedSet) {
      if (route !== "/sw.js" && !referenced.has(route)) {
        fail(`missing-reference:${route}`);
      }
    }
  } else {
    const precacheSet = new Set(precache);
    const mustBePrecached = new Set([
      ...links.stylesheets,
      ...links.scripts,
      ...links.manifest,
      ...links.icons,
      ...links.fonts,
      ...cssFonts,
      ...manifestIcons,
    ]);
    for (const route of mustBePrecached) {
      if (!precacheSet.has(route)) fail(`extra:${route}`);
    }
    for (const route of precacheSet) {
      if (
        route !== "/" &&
        !links.all.includes(route) &&
        !manifestIcons.includes(route)
      ) {
        fail(`extra:${route}`);
      }
    }
  }

  const mustFetch = new Set(wanted);
  for (const route of mustFetch) {
    const entry = cache.get(route);
    if (!entry || entry.status !== 200) {
      fail(`missing:${route} status=${entry?.status ?? 0}`);
    }
  }

  return finish({ failures, limits, html, links, cache, precache, expected, cssFonts });
}

function finish({ failures, limits, html, links, cache, precache = [], expected = null, cssFonts = [] }) {
  const entry = (route) => cache?.get(route);
  const ok200 = (route) => {
    const found = entry(route);
    return found && found.status === 200 ? found : null;
  };

  // (2) Initial shell: HTML + linked CSS + linked JS + embedded fonts,
  // each gzipped per response at level 9, each route counted once.
  const initial = new Set(["/"]);
  if (links) {
    for (const route of [...links.stylesheets, ...links.scripts, ...links.fonts, ...cssFonts]) {
      initial.add(route);
    }
  }
  let shell = 0;
  for (const route of initial) {
    const found = ok200(route);
    if (found) shell += gzLen(found.body);
  }

  // (3) Combined inline critical CSS, gzipped once. Already inside the
  // HTML sum above. No <style> blocks measure 0, matching build.mjs.
  let inline = 0;
  if (links && links.inlineCss.length > 0) {
    const combined = Buffer.from(links.inlineCss.join(""), "utf8");
    inline = combined.length > 0 ? gzLen(combined) : 0;
  }

  // (4) Unique decoded precache bodies: the expected allowlist when one
  // is known, otherwise precache ∪ linked ∪ manifest icons ∪ fonts,
  // plus /sw.js itself. De-duplicated by body digest.
  const precacheRoutes = new Set(
    expected ??
      ["/sw.js", ...precache, ...(links?.all ?? []), ...cssFonts],
  );
  if (!expected && links) {
    // manifest icon routes were added to `wanted` but are in links.all
    // only when also precached/linked; include them via precache above.
  }
  const byDigest = new Map();
  for (const route of precacheRoutes) {
    const found = ok200(route);
    if (!found) continue;
    const digest = sha256(found.body);
    if (!byDigest.has(digest)) byDigest.set(digest, found.body.length);
  }
  let precacheRaw = 0;
  for (const size of byDigest.values()) precacheRaw += size;

  const budgets = [
    { name: "shell", measured: shell, limit: limits.shellGzipBytes },
    { name: "inline", measured: inline, limit: limits.inlineCssGzipBytes },
    { name: "precache", measured: precacheRaw, limit: limits.precacheRawBytes },
  ];
  for (const budget of budgets) {
    budget.margin = budget.limit - budget.measured;
    if (budget.measured > budget.limit) failures.push(`budget:${budget.name}`);
  }

  return {
    ok: failures.length === 0,
    failures,
    budgets,
    routes: {
      precache: [...new Set(precache)],
      expected: expected ? [...expected] : null,
    },
  };
}

export function formatBudgets(result) {
  return result.budgets.map(
    (b) => `${b.name}: measured=${b.measured} limit=${b.limit} margin=${b.margin}`,
  );
}

async function main() {
  let result;
  try {
    result = await checkBudgets({ baseUrl: process.env.BASE_URL });
  } catch (error) {
    if (error instanceof UsageError) {
      console.error(`error: ${error.message}`);
      process.exitCode = 2;
      return;
    }
    throw error;
  }
  for (const line of formatBudgets(result)) console.log(line);
  for (const failure of result.failures) console.error(`FAIL ${failure}`);
  process.exitCode = result.ok ? 0 : 1;
}

const isMain =
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (isMain) {
  main().catch((error) => {
    console.error(`error: ${error.message}`);
    process.exitCode = 1;
  });
}
