import test from 'node:test';
import assert from 'node:assert/strict';
import {binaryName, targets} from './package.mjs';

test('AC-024 release files accept stable versions and reject malformed tags', () => {
  assert.equal(binaryName('v0.2.0', targets[0]), 'novalit-v0.2.0-' + targets[0]);
  assert.throws(() => binaryName('v0.2.0-beta.01', targets[0]), /malformed/);
});
