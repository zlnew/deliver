// REST §6.9: verify the committed build independently of the generator.
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { relative, join, sep } from "node:path";
import { createHash } from "node:crypto";
import { brotliDecompressSync, gunzipSync } from "node:zlib";

const dir = "ui/dist/";
const read = path => readFileSync(dir + path);
const { files, csp } = JSON.parse(read("manifest.json"));
// Legacy blob-worker build omits csp. Require "strict" at UI cut-over.
if (csp !== undefined) assert.equal(csp, "strict");
const expected = new Set(["manifest.json"]);
function check(path, meta) {
  assert(!expected.has(path), path);
  expected.add(path);
  const bytes = read(path);
  assert.equal(bytes.length, meta.size, path);
  assert.equal(createHash("sha256").update(bytes).digest("hex"), meta.sha256, path);
  return bytes;
}

const urls = [];
for (const row of files) {
  const { path, cache } = row;
  assert(!/^(\/|[a-z]:|api\/)|\.\.|\\|[?#{}]/i.test(path), path);
  assert.match(path, /\.(html|js|css|webmanifest|png|svg|ico)$/);
  const bytes = check(path, row);
  const policy = cache ?? (/^assets\/|^icons\/[^/]+\.v\d+\.png$/.test(path) ? "immutable" : "revalidate");
  assert(["immutable", "revalidate"].includes(policy));
  if (policy === "immutable") {
    if (path.startsWith("assets/")) {
      const stem = path.slice(path.lastIndexOf("/") + 1, path.lastIndexOf("."));
      // Legacy full SHA-256, or a delimited esbuild 8-char base32 / hex hash.
      if (stem !== row.sha256) assert.match(stem, /[.-](?:[A-Z2-7]{8}|[a-fA-F0-9]{8,64})$/);
    } else {
      assert.match(path, /^icons\/[^/]+\.v\d+\.png$/);
    }
  }
  if (path !== "sw.js") urls.push(path === "index.html" ? "/" : "/" + path);
  for (const [key, suffix, decode] of [["br", ".br", brotliDecompressSync], ["gzip", ".gz", gunzipSync]]) {
    if (row[key] === undefined) continue;
    const encoded = check(path + suffix, row[key]);
    assert(decode(encoded).equals(bytes), path + suffix);
  }
}
for (const path of ["index.html", "sw.js", "manifest.webmanifest"]) assert(expected.has(path), path);
for (const { src } of JSON.parse(read("manifest.webmanifest")).icons) {
  assert(urls.includes("/" + src.replace(/^\//, "")), src);
}
const precache = read("sw.js").toString().match(/const PRECACHE = (\[[^\]]+\]);/);
assert.deepEqual(JSON.parse(precache[1]).sort(), urls.sort());
const actual = readdirSync(dir, { recursive: true, withFileTypes: true })
  .filter(entry => !entry.isDirectory())
  .map(entry => relative(dir, join(entry.parentPath, entry.name)).split(sep).join("/"));
assert.deepEqual(actual.sort(), [...expected].sort());
assert(files.some(row => row.br && row.gzip), "build emits both encodings");
