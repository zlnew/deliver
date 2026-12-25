import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

export function checkSize(actual, recorded, base, prBody) {
  assert(Number.isSafeInteger(recorded.br) && recorded.br > 0, 'invalid Brotli baseline');
  if (recorded.br !== base.br || recorded.gzip !== base.gzip) {
    assert(recorded.br === actual.br && recorded.gzip === actual.gzip, 'record measured shell bytes');
  }
  if (actual.br * 100 <= base.br * 115) return;
  assert.equal(recorded.br, actual.br, 'shell grew >15%: update baseline with a note');
  assert(recorded.note?.trim() && recorded.note !== base.note, 'shell growth needs a new note');
  if (prBody !== undefined) assert(/^Shell size:[ \t]+\S.+/im.test(prBody), 'explain Shell size: in PR');
}

if (import.meta.main) {
  const read = path => readFileSync(path, 'utf8');
  const base = process.env.UI_BASE_SHA || execFileSync('git', ['merge-base', 'origin/main', 'HEAD'], {encoding:'utf8'}).trim();
  assert.match(base, /^[a-f0-9]{40}$/);
  const before = path => execFileSync('git', ['show', base + ':' + path], {encoding:'utf8'});
  assert.equal(process.argv[2], 'size');
  const { files } = JSON.parse(read('ui/dist/manifest.json'));
  const shell = files.filter(f => /\.(html|js|css)$/.test(f.path) && f.path !== 'sw.js');
  const bytes = key => shell.reduce((sum, f) => sum + f[key].size, 0);
  const actual = { gzip: bytes('gzip'), br: bytes('br') };
  console.log('shell bytes', actual);
  const path = 'ci/ui-shell.json';
  // First introduction only: the base tree predates the recorded sizes.
  const exists = execFileSync('git', ['ls-tree', base, '--', path]).length;
  const recorded = JSON.parse(read(path));
  const body = process.env.GITHUB_EVENT_NAME === 'pull_request'
    ? JSON.parse(read(process.env.GITHUB_EVENT_PATH)).pull_request.body ?? '' : undefined;
  checkSize(actual, recorded, exists ? JSON.parse(before(path)) : recorded, body);
}
