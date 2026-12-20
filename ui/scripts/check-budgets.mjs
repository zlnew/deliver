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
// included, de-duplicated by route so a duplicate entry for the same
// route counts once while distinct routes each count their own decoded
// length — the same sum the Rust oracle takes over dist manifest rows;
// no gzip discount) <= 184,320 B.
//
// Responses are measured DECODED: any Content-Encoding (gzip/deflate/br,
// stacked lists decoded in reverse) is removed with node:zlib before
// measuring, unknown encodings are a contract failure, and decoding is
// capped at 8 MiB per body so a decompression bomb fails fast. Each
// request has a hard 15 s deadline and the whole run a 120 s deadline
// (options.requestTimeoutMs / options.overallTimeoutMs override both).
// Only same-origin routes are ever fetched: off-origin precache or
// allowlist entries fail the run and are never requested. Set
// CHECK_BUDGETS_NO_DIST_MANIFEST=1 to force fallback mode (no dist
// manifest comparison), as the subprocess tests do. The switch is
// honoured only for the exact value "1" ("0", "" or anything else
// keeps the default cross-check). CHECK_BUDGETS_MANIFEST=<path>
// overrides the manifest location (used by tests with fixtures);
// the fallback switch wins when both are set. The override value is
// trimmed; empty after trimming means unset (default manifest).
//
// Manifest loading FAILS CLOSED: whenever a manifest path is in force
// (explicit override or the default), a missing, unreadable, invalid-
// JSON or row-less manifest fails the run with exit 1 and a
// `FAIL manifest:<missing|unreadable|invalid-json|invalid-rows>` line
// — it never degrades to the fallback contract. Fallback mode is
// reachable only via CHECK_BUDGETS_NO_DIST_MANIFEST=1 (exact "1") or,
// in the library API, an explicit manifestPath: null. In the library,
// manifestPath undefined means the default path (which must load), a
// non-empty string is trimmed and must load, and null alone opts out.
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
import { existsSync, readFileSync } from "node:fs";
import { get as httpGet } from "node:http";
import { get as httpsGet } from "node:https";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  brotliDecompressSync,
  gunzipSync,
  gzipSync,
  inflateRawSync,
  inflateSync,
} from "node:zlib";

export const LIMITS = {
  shellGzipBytes: 61440,
  inlineCssGzipBytes: 5120,
  precacheRawBytes: 184320,
};
export const GZIP_LEVEL = 9;
export const MAX_DECODED_BYTES = 8 * 1024 * 1024;
export const REQUEST_TIMEOUT_MS = 15000;
export const OVERALL_TIMEOUT_MS = 120000;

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

// Decode stacked Content-Encodings (listed in application order, so
// remove them in reverse). Throws an Error carrying `.encodingFailure`
// of "encoding" (unknown/corrupt) or "encoding-too-large" (over cap).
function decodeBody(body, header) {
  const tokens = (header ?? "")
    .split(",")
    .map((token) => token.trim().toLowerCase())
    .filter((token) => token !== "" && token !== "identity");
  let out = body;
  for (const enc of [...tokens].reverse()) {
    try {
      if (enc === "gzip" || enc === "x-gzip") {
        out = gunzipSync(out, { maxOutputLength: MAX_DECODED_BYTES + 1 });
      } else if (enc === "deflate") {
        try {
          out = inflateSync(out, { maxOutputLength: MAX_DECODED_BYTES + 1 });
        } catch (error) {
          if (error.code === "ERR_OUT_OF_RANGE" || error.code === "ERR_BUFFER_TOO_LARGE") throw error;
          out = inflateRawSync(out, { maxOutputLength: MAX_DECODED_BYTES + 1 });
        }
      } else if (enc === "br") {
        out = brotliDecompressSync(out, { maxOutputLength: MAX_DECODED_BYTES + 1 });
      } else {
        const error = new Error("unknown content-encoding");
        error.encodingFailure = "encoding";
        throw error;
      }
    } catch (error) {
      if (error.encodingFailure) throw error;
      const wrapped = new Error("content-encoding decode failed");
      wrapped.encodingFailure =
        error.code === "ERR_OUT_OF_RANGE" || error.code === "ERR_BUFFER_TOO_LARGE"
          ? "encoding-too-large"
          : "encoding";
      throw wrapped;
    }
    if (out.length > MAX_DECODED_BYTES) {
      const error = new Error("decoded body too large");
      error.encodingFailure = "encoding-too-large";
      throw error;
    }
  }
  if (out.length > MAX_DECODED_BYTES) {
    const error = new Error("decoded body too large");
    error.encodingFailure = "encoding-too-large";
    throw error;
  }
  return out;
}

// A route is fetched only when it is a same-origin path: exactly one
// leading slash, no backslash, no dot-dot segments. Returns the clean
// pathname or null for anything off-origin / malformed.
function sameOriginPathname(raw, origin) {
  if (typeof raw !== "string") return null;
  const value = raw.trim();
  if (!value.startsWith("/") || value.startsWith("//") || value.includes("\\")) return null;
  for (const segment of value.split("/")) {
    let decoded = segment;
    try { decoded = decodeURIComponent(segment); } catch { return null; }
    if (decoded === "..") return null;
  }
  try {
    const url = new URL(value, `${origin}/`);
    return url.origin === origin ? url.pathname : null;
  } catch {
    return null;
  }
}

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

function fetchOnce(url, timeoutMs) {
  return new Promise((resolvePromise, reject) => {
    const get = url.protocol === "https:" ? httpsGet : httpGet;
    let settled = false;
    let status = 0;
    let contentType = "";
    let contentEncoding = "";
    const finishEntry = (body, decodeError) =>
      resolvePromise({ status, contentType, contentEncoding, body, decodeError });
    const req = get(url, { agent: false, headers: { accept: "*/*" } }, (res) => {
      status = res.statusCode ?? 0;
      contentType = res.headers["content-type"] ?? "";
      contentEncoding = res.headers["content-encoding"] ?? "";
      const chunks = [];
      let wireBytes = 0;
      res.on("data", (chunk) => {
        wireBytes += chunk.length;
        if (wireBytes > MAX_DECODED_BYTES) {
          const error = new Error("response too large");
          error.tooLarge = true;
          req.destroy(error);
          return;
        }
        chunks.push(chunk);
      });
      res.on("end", () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (status !== 200) {
          finishEntry(Buffer.concat(chunks), null);
          return;
        }
        try {
          finishEntry(decodeBody(Buffer.concat(chunks), contentEncoding), null);
        } catch (error) {
          finishEntry(Buffer.alloc(0), error.encodingFailure ?? "encoding");
        }
      });
    });
    const timer = setTimeout(() => {
      const error = new Error("timeout");
      error.gateTimeout = true;
      req.destroy(error);
    }, timeoutMs);
    req.on("error", (error) => {
      clearTimeout(timer);
      if (settled) return;
      settled = true;
      if (error.tooLarge) {
        finishEntry(Buffer.alloc(0), "encoding-too-large");
      } else {
        reject(error);
      }
    });
  });
}

export function routesFromDistManifest(distManifest) {
  // Shape validated explicitly, never by falsiness: JSON null/false/0
  // manifests are unusable rows, not "no manifest".
  if (
    distManifest === null ||
    typeof distManifest !== "object" ||
    Array.isArray(distManifest) ||
    !Array.isArray(distManifest.files)
  ) return null;
  const routes = [];
  for (const file of distManifest.files) {
    const path = file?.path;
    if (typeof path !== "string" || path === "") return null;
    if (path === "manifest.json") continue;
    routes.push(path === "index.html" ? "/" : `/${path}`);
  }
  return routes;
}

export function defaultDistManifestPath() {
  return fileURLToPath(new URL("../dist/manifest.json", import.meta.url));
}

// Resolve the CLI manifest override from the environment:
// exactly "1" for CHECK_BUDGETS_NO_DIST_MANIFEST forces fallback
// (null); otherwise a non-empty (after trimming) CHECK_BUDGETS_MANIFEST
// path wins; otherwise undefined, meaning the default
// ui/dist/manifest.json. An empty/whitespace-only override is unset.
export function manifestPathFromEnv(env = process.env) {
  if (env.CHECK_BUDGETS_NO_DIST_MANIFEST === "1") return null;
  const path = env.CHECK_BUDGETS_MANIFEST?.trim();
  return path ? path : undefined;
}

// options: { baseUrl, expectedRoutes?, distManifest?, manifestPath?,
//   limits?, requestTimeoutMs?, overallTimeoutMs? } — manifestPath
// defaults to the built dist manifest when neither expectedRoutes nor
// distManifest is given; pass null to force fallback mode. A manifest
// path in force (default or explicit) that is missing, unreadable,
// invalid JSON or row-less fails closed with `manifest:<reason>`;
// it never falls back. Timeouts default to REQUEST_TIMEOUT_MS /
// OVERALL_TIMEOUT_MS and must be positive finite numbers (tests
// inject short deadlines). Returns { ok, failures, budgets, routes }
// without ever exposing response bodies. UsageError (exit 2) is
// thrown for bad BASE_URL values only.
export async function checkBudgets(options = {}) {
  const base = parseBaseUrl(options.baseUrl);
  const origin = base.origin;
  const requestTimeoutMs = options.requestTimeoutMs ?? REQUEST_TIMEOUT_MS;
  const overallTimeoutMs = options.overallTimeoutMs ?? OVERALL_TIMEOUT_MS;
  for (const value of [requestTimeoutMs, overallTimeoutMs]) {
    if (!Number.isFinite(value) || value <= 0) {
      throw new UsageError("timeout options must be positive numbers");
    }
  }
  const deadline = Date.now() + overallTimeoutMs;
  const limits = { ...LIMITS, ...(options.limits ?? {}) };
  const failures = [];
  const fail = (line) => {
    if (!failures.includes(line)) failures.push(line);
  };

  let expected = null;
  let manifestFailed = false;
  const failManifest = (reason) => {
    manifestFailed = true;
    fail(`manifest:${reason}`);
  };
  if (Object.hasOwn(options, "expectedRoutes")) {
    if (Array.isArray(options.expectedRoutes)) {
      expected = [...options.expectedRoutes];
    } else {
      failManifest("invalid-rows");
    }
  } else if (Object.hasOwn(options, "distManifest")) {
    // Presence, not truthiness: an explicit distManifest of null (or
    // any non-object) is an invalid manifest, never a fall-through
    // to the default path or the fallback contract.
    expected = routesFromDistManifest(options.distManifest);
    if (!expected || expected.length === 0) {
      failManifest("invalid-rows");
      expected = null;
    }
  } else {
    // undefined (or a whitespace-only string) means the default path,
    // which is in force and must load; null alone means fallback.
    let manifestPath;
    if (options.manifestPath === undefined) {
      manifestPath = defaultDistManifestPath();
    } else if (options.manifestPath === null) {
      manifestPath = null;
    } else if (typeof options.manifestPath === "string") {
      manifestPath = options.manifestPath.trim() || defaultDistManifestPath();
    } else {
      failManifest("invalid-rows");
      manifestPath = null;
    }
    if (manifestPath !== null && !manifestFailed) {
      if (!existsSync(manifestPath)) {
        failManifest("missing");
      } else {
        let text = "";
        let readOk = false;
        try {
          text = readFileSync(manifestPath, "utf8");
          readOk = true;
        } catch {
          failManifest("unreadable");
        }
        if (readOk) {
          // Parse success is tracked by flag, never by the parsed
          // value: a file containing JSON `null` parsed successfully
          // and must fail shape validation below as invalid-rows.
          let parsed;
          let parseOk = false;
          try {
            parsed = JSON.parse(text);
            parseOk = true;
          } catch {
            failManifest("invalid-json");
          }
          if (parseOk) {
            expected = routesFromDistManifest(parsed);
            if (!expected || expected.length === 0) {
              failManifest("invalid-rows");
              expected = null;
            }
          }
        }
      }
    }
  }

  if (expected) {
    const sanitized = [];
    for (const route of expected) {
      const path = sameOriginPathname(route, origin);
      if (path) { if (!sanitized.includes(path)) sanitized.push(path); }
      else fail("off-origin:expected");
    }
    expected = sanitized;
  }

  const cache = new Map();
  const get = async (route) => {
    if (!cache.has(route)) {
      const empty = (extra = {}) => ({ route, status: 0, contentType: "", body: Buffer.alloc(0), decodeError: null, ...extra });
      const path = sameOriginPathname(route, origin);
      if (!path) {
        fail("off-origin:fetch");
        cache.set(route, empty());
        return cache.get(route);
      }
      const remainingMs = deadline - Date.now();
      if (remainingMs <= 0) {
        fail("timeout:overall");
        cache.set(route, empty());
        return cache.get(route);
      }
      try {
        const entry = await fetchOnce(
          new URL(path, `${origin}/`),
          Math.min(requestTimeoutMs, remainingMs),
        );
        cache.set(route, { route, ...entry });
        if (entry.decodeError) fail(`${entry.decodeError}:${route}`);
      } catch (error) {
        if (error.gateTimeout) fail(`timeout:${route}`);
        cache.set(route, empty());
      }
    }
    return cache.get(route);
  };
  const fetchedOk = (route) => {
    const entry = cache.get(route);
    return entry && entry.status === 200 && !entry.decodeError ? entry : null;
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
  const precacheRawList =
    swEntry.status === 200 && !swEntry.decodeError ? extractSwPrecache(swEntry.body.toString("utf8")) : null;
  if (swEntry.status === 200 && !swEntry.decodeError && !precacheRawList) fail("contract:sw-precache");
  const precache = [];
  for (const entry of precacheRawList ?? []) {
    const path = sameOriginPathname(entry, origin);
    if (path) precache.push(path);
    else fail("off-origin:precache");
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
      if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
        throw new Error("web manifest is not an object");
      }
      if (parsed.icons !== undefined && !Array.isArray(parsed.icons)) {
        throw new Error("web manifest icons is not an array");
      }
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
  } else if (!manifestFailed) {
    // Fallback contract applies only when fallback was explicitly
    // chosen (manifestPath null / NO_DIST exactly "1"); a failed
    // manifest load never degrades into it.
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
    return found && found.status === 200 && !found.decodeError ? found : null;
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
  // is known, otherwise precache ∪ linked ∪ fonts, plus /sw.js itself.
  // De-duplicated by route: each distinct precached route counts its own
  // decoded length (matching the Rust oracle's per-manifest-row sum),
  // while duplicate entries for the same route count once.
  const precacheRoutes = new Set(
    expected ??
      ["/sw.js", ...precache, ...(links?.all ?? []), ...cssFonts],
  );
  let precacheRaw = 0;
  for (const route of precacheRoutes) {
    const found = ok200(route);
    if (found) precacheRaw += found.body.length;
  }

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
    result = await checkBudgets({
      baseUrl: process.env.BASE_URL,
      manifestPath: manifestPathFromEnv(process.env),
    });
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
