import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { brotliCompressSync, gzipSync } from 'node:zlib';

/**
 * The one place that knows how a build is handed to the server (REST §6.9). The server embeds
 * exactly what `manifest.json` lists and picks headers from it.
 *
 *   { "csp": "strict", "files": [{ "path", "sha256", "size", "cache", "br": { "sha256", "size" }, "gzip": { "sha256", "size" } }] }
 *
 * `path`, `sha256` and `size` are about the plain file; `br` and `gzip` are about `<path>.br` and
 * `<path>.gz` beside it. `csp` asks the server for the strict policy.
 */
export const MANIFEST = 'manifest.json';
/** What the server has a content type for. Anything else must not be in a build. */
const SERVED = /\.(html|js|css|webmanifest|png|svg|ico|woff2)$/;
/** Only a name that changes with the content may be kept for ever. */
const FOREVER = /^assets\/[^/]+-[A-Z2-7]{8}\.(js|css|woff2)$|^icons\/[^/]+\.v\d+\.png$/;

export const cacheOf = (path) => (FOREVER.test(path) ? 'immutable' : 'revalidate');
const describe = (bytes) => ({ sha256: createHash('sha256').update(bytes).digest('hex'), size: bytes.length });

const publicUrl = (path) => (path === 'index.html' ? '/' : `/${path}`);

/** Writes three things into the service worker: which files to keep, which of them to ask the server
 *  for first, and a name for this set of files. Any change to any file changes the name. */
export function fillWorker(source, rows) {
  const urls = rows.map(({ path, sha256, cache }) => ({ url: publicUrl(path), sha256, cache })).sort((a, b) => (a.url < b.url ? -1 : 1));
  const { sha256 } = describe(Buffer.from(urls.map((f) => `${f.url}\n${f.sha256}\n`).join('')));
  const list = (files) => JSON.stringify(files.map((f) => f.url));
  const values = { __CACHE__: `novalit-shell-${sha256.slice(0, 16)}`, __PRECACHE__: list(urls), __NETWORK_FIRST__: list(urls.filter((f) => f.cache === 'revalidate')) };
  return Object.entries(values).reduce((text, [name, value]) => {
    if (text.split(name).length !== 2) throw new Error(`The worker must have ${name} once`);
    return text.replace(name, () => value);
  }, source);
}

/** Writes the files, the worker if there is one, both packed forms of each, and the manifest last.
 *  Returns its rows. */
export async function writeBuild(dir, files, worker = null) {
  const row = ([path, content]) => {
    if (!SERVED.test(path)) throw new Error(`The server cannot serve ${path}`);
    const bytes = Buffer.from(content);
    return { path, bytes, ...describe(bytes), cache: cacheOf(path) };
  };
  const plain = Object.entries(files).map(row);
  if (worker !== null) plain.push(row(['sw.js', fillWorker(worker, plain)]));
  const rows = await Promise.all(plain.map(async ({ bytes, ...about }) => {
    const [br, gzip] = [brotliCompressSync(bytes), gzipSync(bytes, { level: 9 })];
    const target = join(dir, about.path);
    await mkdir(dirname(target), { recursive: true });
    await Promise.all([writeFile(target, bytes), writeFile(`${target}.br`, br), writeFile(`${target}.gz`, gzip)]);
    return { ...about, br: describe(br), gzip: describe(gzip) };
  }));
  rows.sort((a, b) => (a.path < b.path ? -1 : 1));
  await writeFile(join(dir, MANIFEST), `${JSON.stringify({ csp: 'strict', files: rows }, null, 2)}\n`);
  return rows;
}
