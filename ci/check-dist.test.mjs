import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { brotliCompressSync, gzipSync } from 'node:zlib';

const describe = bytes => ({
  size: Buffer.byteLength(bytes), sha256: createHash('sha256').update(bytes).digest('hex')
});

function check(t, { csp = 'strict', name = 'app-ABCDEFG2.js', maskable = true,
  badEncoding, noVariant, missingWorker, cache = 'revalidate', script = 'app()', drop } = {}) {
  const dir = mkdtempSync(join(process.cwd(), 'dist-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const sub of ['assets', 'icons']) mkdirSync(join(dir, sub));
  const icons = [192, 512].map(n => ({ src: '/icons/' + n + '.png', sizes: n + 'x' + n, purpose: 'any' }));
  if (maskable) icons.push({ src: '/icons/mask.png', sizes: '512x512', purpose: 'maskable' });
  const entries = {
    'index.html': 'page', 'manifest.webmanifest': JSON.stringify({ icons }),
    ['assets/' + name]: script, ...Object.fromEntries(icons.map(i => [i.src.slice(1), 'png']))
  };
  if (drop) delete entries[drop];
  const urls = Object.keys(entries).map(p => p === 'index.html' ? '/' : '/' + p);
  if (!missingWorker) entries['sw.js'] = 'const PRECACHE = ' + JSON.stringify(urls) + ';';
  const files = Object.entries(entries).map(([path, bytes]) => {
    const row = { path, ...describe(bytes), cache: path.startsWith('assets/') ? 'immutable' : cache };
    writeFileSync(join(dir, path), bytes);
    for (const [key, suffix, compress] of [['br', '.br', brotliCompressSync], ['gzip', '.gz', gzipSync]]) {
      if (key === noVariant) continue;
      const encoded = compress(key === badEncoding ? 'wrong' : bytes);
      writeFileSync(join(dir, path + suffix), encoded);
      row[key] = describe(encoded);
    }
    return row;
  });
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ files, csp: csp || undefined }));
  return spawnSync(process.execPath, ['ci/check-dist.mjs', dir], { encoding: 'utf8' });
}

test('REST §6.9 strict build passes', t => {
  const result = check(t);
  assert.equal(result.status, 0, result.stderr);
});
for (const [name, change, message] of [
  ['missing CSP', { csp: '' }, /strict CSP/],
  ['loose CSP', { csp: 'loose' }, /strict CSP/],
  ['unhashed immutable', { name: 'app.js' }, /immutable/],
  ['a bare hash as immutable name', { name: 'a'.repeat(64) + '.js' }, /immutable/],
  ['missing Brotli variant', { noVariant: 'br' }, /missing compressed variant/],
  ['missing gzip variant', { noVariant: 'gzip' }, /missing compressed variant/],
  ['missing maskable', { maskable: false }, /maskable/],
  ['missing 192 icon', { drop: 'icons/192.png' }, /icons\/192\.png/],
  ['missing manifest.webmanifest', { drop: 'manifest.webmanifest' }, /manifest\.webmanifest/],
  ['missing worker', { missingWorker: true }, /sw.js/],
  ['wrong cache', { cache: 'immutable' }, /index.html/],
  ['wrong Brotli identity', { badEncoding: 'br' }, /index.html.br/],
  ['wrong gzip identity', { badEncoding: 'gzip' }, /index.html.gz/],
  ['practice data', { script: 'Demo' }, /practice/]
]) test('REST §6.9 rejects ' + name, t => {
  const result = check(t, change);
  assert.equal(result.status, 1);
  assert.match(result.stderr, message);
});
