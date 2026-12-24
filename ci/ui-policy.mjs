import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { repository } from './fingerprint.mjs';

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

const notes = text => text.match(/^## Frozen interface — \d{4}-\d\d-\d\d\n(?:(?!^## )[\s\S])*/gm) ?? [];

export function checkDiscovery(read, current, plan, previous, oldPlan) {
  const hash = current.interfaceSha256;
  const entries = notes(plan);
  for (const entry of notes(oldPlan)) assert(plan.includes(entry.trim()), 'keep discovery history');
  const latest = entries.at(-1);
  assert(latest?.includes(hash), 'missing dated discovery note');
  if (previous.interfaceSha256 !== hash) {
    assert(entries.length > notes(oldPlan).length && oldPlan.includes(previous.interfaceSha256),
      'keep previous hash and append a dated discovery note');
    assert(latest.includes(previous.interfaceSha256) || latest.includes(notes(oldPlan).at(-1).split('\n')[0].slice(-10)),
      'reference previous discovery hash or its date');
    assert(/[a-z]{3,} [a-z]{3,}/i.test(latest), 'describe discovery change and reason');
    assert.equal(current.status, 'pending_human_approval');
    if (current.fixtureSha256 !== previous.fixtureSha256) {
      assert(/^Fixture change: .+/m.test(latest), 'explain fixture change');
    }
  }
  for (const file of ['crates/deliver-server/tests/fixtures/mcp/discovery.rs',
    'evals/rubric.md', 'evals/grading.mjs', 'evals/tests/grading.test.mjs', 'evals/tests/oracles.test.mjs']) {
    const source = read(file);
    assert(source.includes(hash), 'discovery pin: ' + file);
    for (const note of entries.slice(0, -1)) {
      for (const old of note.match(/[a-f0-9]{64}/g) ?? []) {
        if (old !== hash) assert(!source.includes(old), 'stale discovery pin: ' + file);
      }
    }
  }
}

if (import.meta.main) {
  const read = path => readFileSync(path, 'utf8');
  const base = process.env.UI_BASE_SHA || execFileSync('git', ['merge-base', 'origin/main', 'HEAD'], {encoding:'utf8'}).trim();
  assert.match(base, /^[a-f0-9]{40}$/);
  const before = path => execFileSync('git', ['show', base + ':' + path], {encoding:'utf8'});
  if (process.argv[2] === 'discovery') {
    const raw = read('evals/baseline.json');
    checkDiscovery(read, JSON.parse(raw), read('docs/eval-plan.md'),
      JSON.parse(before('evals/baseline.json')), before('docs/eval-plan.md'));
    console.log('baseline', createHash('sha256').update(raw).digest('hex'), 'fingerprint', repository());
  } else {
    assert.equal(process.argv[2], 'size');
    const { files } = JSON.parse(read('ui-next/dist/manifest.json'));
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
}
