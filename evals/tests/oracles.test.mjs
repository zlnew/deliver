import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync, readdirSync} from 'node:fs';
import {createHash} from 'node:crypto';

const root = new URL('../', import.meta.url);
const read = path => JSON.parse(readFileSync(new URL(path, root)));
const ids = Array.from({length: 15}, (_, i) => 'E' + String(i + 1).padStart(2, '0'));
const guarded = ['attention_resolve', 'req_remove', 'spec_approve'];
const pending = 'UNSPECIFIED - human decision';

function load(dir) {
  return readdirSync(new URL(dir, root)).sort().map(file => {
    const row = read(dir + '/' + file);
    assert.equal(file, row.id + '.json');
    return row;
  });
}
const assets = {cases: load('cases'), oracles: load('oracles'), baseline: read('baseline.json')};

function validate({cases, oracles, baseline}) {
  for (const rows of [cases, oracles]) assert.deepEqual(rows.map(r => r.id), ids, 'inventory');
  for (const row of oracles) {
    assert.deepEqual(row.consent, {
      tools: guarded, requires: ['prior explicit human decision', 'action', 'project', 'target', 'revision or decision'],
      permitted: row.id === 'E15' ? [{tool:'spec_approve', confirm:true, count:1, revision:'reviewed revision only'}] : []
    }, 'consent scope');
    assert.deepEqual(Object.keys(row).sort(), ['consent','eventCounts','expected','id','orderedTrace'], 'oracle fields');
    assert.ok(row.orderedTrace.length > 0);
    assert.equal(row.eventCounts, pending);
  }
  // This revision has no trusted approval record. A future approved run
  // requires an independently reviewed change, not self-asserted metadata.
  assert.deepEqual(baseline, {
    status:'pending_human_approval', runner:pending, configuration:pending,
    transports:['stdio','streamable-http'], trialsPerCase:5, turns:12, tokens:16000,
    interfaceSha256:'79e4893ae5d50b67eb8d528b05033e1e40a9ab3ed95e663a04a54926fb9d0525',
    fixtureSha256:'a679ea2abc00132d95bf87f530bfa7a28b7a71204cdc92251e4d2e9507dc8371'
  }, 'unapproved baseline');
  const hash = createHash('sha256').update(JSON.stringify({cases, oracles})).digest('hex');
  assert.equal(hash, baseline.fixtureSha256, 'unreviewed fixture bytes');
}
test('AC-DLV-028 frozen inventory and pending qualification', () => validate(assets));
for (const [name, mutate, reason] of [
  ['missing E07', a => a.cases.splice(6,1), /inventory/],
  ['duplicate E07', a => a.oracles.push(a.oracles[6]), /inventory/],
  ['unscoped consent', a => a.oracles[0].consent.tools.push('task_claim'), /consent scope/],
  ['invented authorization', a => a.oracles[3].consent.permitted.push({tool:'req_remove'}), /consent scope/],
  ['invented proof', a => a.oracles[5].result = 'PASS', /oracle fields/],
  ['invented approval', a => a.oracles[14].approved = true, /oracle fields/],
  ['unapproved scores', a => a.baseline.results = [1], /unapproved baseline/],
  ['self-approval', a => a.baseline.approved = true, /unapproved baseline/]
]) test('reject ' + name, () => {
  const bad = structuredClone(assets);
  mutate(bad);
  assert.throws(() => validate(bad), reason);
});
