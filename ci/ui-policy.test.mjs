import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { checkSize, checkDiscovery } from './ui-policy.mjs';

test('§12 shell: exactly 15% passes, growth needs a reviewed baseline and reason', () => {
  const base = { gzip: 120, br: 100 };
  const grown = { gzip: 145, br: 116 };
  checkSize({ gzip: 150, br: 115 }, base, base);
  assert.throws(() => checkSize(grown, base, base), /15%/);
  assert.throws(() => checkSize(grown, grown, base), /note/);
  const updated = { ...grown, note: 'New file viewer' };
  assert.throws(() => checkSize(grown, updated, base, ''), /PR/);
  checkSize(grown, updated, base, 'Shell size: New file viewer');
  assert.throws(() => checkSize(grown, { ...updated, br: 150 }, base), /measured/);
});

test('MCP §7 renewal keeps dated history, updates every pin and explains fixture changes', () => {
  const read = path => readFileSync(path, 'utf8');
  const baseline = JSON.parse(read('evals/baseline.json'));
  const plan = read('docs/eval-plan.md');
  const previous = { ...baseline, interfaceSha256: 'a'.repeat(64) };
  const history = '## Frozen interface — 2026-01-01\n' + previous.interfaceSha256;
  const updated = history + '\n## Frozen interface — 2026-02-01\nTool changed for review: '
    + previous.interfaceSha256 + ' to ' + baseline.interfaceSha256;
  checkDiscovery(read, baseline, updated, previous, history);
  assert.throws(() => checkDiscovery(read, baseline, plan, previous, history), /history/);
  assert.throws(() => checkDiscovery(read, baseline, history, previous, history), /dated/);
  assert.throws(() => checkDiscovery(() => previous.interfaceSha256, baseline, updated, previous, history), /pin/);
  assert.throws(() => checkDiscovery(path => path === 'evals/grading.mjs' ? read(path) + '\n' + previous.interfaceSha256 : read(path),
    baseline, updated, previous, history), /stale discovery pin/);
  assert.throws(() => checkDiscovery(read, { ...baseline, status: 'approved' }, updated, previous, history), /pending_human_approval/);
  assert.throws(() => checkDiscovery(read, baseline, updated, { ...previous, fixtureSha256: 'b'.repeat(64) }, history), /fixture/);
});
