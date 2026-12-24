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
const SERVED = /\.(html|js|css|webmanifest|png|svg|ico)$/;
/** Only a name that changes with the content may be kept for ever. */
const FOREVER = /^assets\/[^/]+-[A-Z2-7]{8}\.(js|css)$|^icons\/[^/]+\.v\d+\.png$/;

export const cacheOf = (path) => (FOREVER.test(path) ? 'immutable' : 'revalidate');
const describe = (bytes) => ({ sha256: createHash('sha256').update(bytes).digest('hex'), size: bytes.length });

/** Writes the files, both packed forms of each, and the manifest last. Returns its rows. */
export async function writeBuild(dir, files) {
  const rows = await Promise.all(Object.entries(files).map(async ([path, content]) => {
    if (!SERVED.test(path)) throw new Error(`The server cannot serve ${path}`);
    const bytes = Buffer.from(content);
    const [br, gzip] = [brotliCompressSync(bytes), gzipSync(bytes, { level: 9 })];
    const target = join(dir, path);
    await mkdir(dirname(target), { recursive: true });
    await Promise.all([writeFile(target, bytes), writeFile(`${target}.br`, br), writeFile(`${target}.gz`, gzip)]);
    return { path, ...describe(bytes), cache: cacheOf(path), br: describe(br), gzip: describe(gzip) };
  }));
  rows.sort((a, b) => (a.path < b.path ? -1 : 1));
  await writeFile(join(dir, MANIFEST), `${JSON.stringify({ csp: 'strict', files: rows }, null, 2)}\n`);
  return rows;
}
