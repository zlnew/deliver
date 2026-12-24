import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { brotliDecompressSync, gunzipSync } from 'node:zlib';

/** Reads a finished build from the disk, for tests that are about the files themselves. */
export function readBuild(name) {
  const dir = join(dirname(fileURLToPath(import.meta.url)), '..', name);
  const describe = (path) => {
    if (!existsSync(join(dir, path))) return null;
    const bytes = readFileSync(join(dir, path));
    return { sha256: createHash('sha256').update(bytes).digest('hex'), size: bytes.length };
  };
  const text = (path) => readFileSync(join(dir, path), 'latin1');
  return {
    names: readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => !e.isDirectory()).map((e) => join(e.parentPath, e.name).slice(dir.length + 1)).sort(),
    manifest: JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8')),
    text,
    describe,
    same: (path) => {
      const plain = readFileSync(join(dir, path));
      return brotliDecompressSync(readFileSync(join(dir, `${path}.br`))).equals(plain) && gunzipSync(readFileSync(join(dir, `${path}.gz`))).equals(plain);
    },
  };
}
