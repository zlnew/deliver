import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync } from 'node:fs';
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

export const sha256 = (text) => createHash('sha256').update(text).digest('hex');

/** Runs the check of the repository, which looks at `ui/dist`, on a build of this folder. Returns
 *  what it complains about. */
export function releaseCheck(name) {
  const root = join(dirname(fileURLToPath(import.meta.url)), '..');
  mkdirSync(join(root, 'test-results'), { recursive: true });
  const dir = mkdtempSync(join(root, 'test-results', 'check-'));
  try {
    mkdirSync(join(dir, 'ui'));
    symlinkSync(join(root, name), join(dir, 'ui', 'dist'));
    const { status, stderr } = spawnSync(process.execPath, [join(root, '..', 'ci', 'check-dist.mjs')], { cwd: dir, encoding: 'utf8' });
    return status === 0 ? '' : stderr || `ended with ${status}`;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
