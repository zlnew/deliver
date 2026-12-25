import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkSize } from './ui-policy.mjs';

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
