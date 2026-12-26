import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';

const scan = line => spawnSync(process.execPath, ['ci/scan-history.mjs'], { input: `${line}\n` }).status;
// Put together here, so that this file is no finding itself.
const random = ['q7Zp2', 'Lx9Vt4', 'Rb8Nw3', 'Ks6Yd1'].join('');

test('a web address with the key of a spec is no secret', () => {
  assert.equal(scan("expect(path).toBe('/tasks?state=OPEN&spec_key=SPEC-001&limit=200&cursor=c%2F1');"), 0);
});
test('the address of a page is no secret, and nothing else gets through with it', () => {
  assert.equal(scan("const key = 'expenses/plan/SPEC-002';"), 0);
  assert.equal(scan(["const key = 'expenses/plan/SPEC-002", random, "';"].join('')), 1);
  assert.equal(scan(["const key = '", random, "/plan/SPEC-002';"].join('')), 1);
  assert.equal(scan(['const api_' + "key = 'expenses/plan/SPEC-002", random, "';"].join('')), 1);
});
test('AC-067: only key with a whole page address gets the exception', () => {
  const address = 'expenses/plan/SPEC-002';
  assert.equal(scan("key = 'expenses/task/TASK-002'"), 0);
  assert.equal(scan("api_" + "key = '" + address + "'"), 1);
  assert.equal(scan("key = '" + address.replace('/plan/', '/other/') + "'"), 1);
  assert.equal(scan("key = 'prefix/" + address + "'"), 1);
});
test('a secret is found, also behind the key of a spec', () => {
  assert.equal(scan('api_' + 'key = "' + random + '"'), 1);
  assert.equal(scan(["'/tasks?spec_key", '=', 'SPEC-001&limit=200&token', '=', random, "'"].join('')), 1);
});
