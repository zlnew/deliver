// Shape only. Whether a model loads the skill for a request is judged outside CI.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { read, skill } from './lib.mjs';

test('the trigger list can judge a change of the description', () => {
  const rows = JSON.parse(read(skill + '/tests/triggers.json'));
  assert.ok(Array.isArray(rows));
  for (const row of rows) {
    assert.deepEqual(Object.keys(row), ['query', 'should_trigger', 'why']);
    assert.equal(typeof row.should_trigger, 'boolean');
    for (const text of [row.query, row.why]) assert.ok(typeof text === 'string' && text.trim() === text && text.length >= 15, text);
  }
  assert.equal(new Set(rows.map(row => row.query.toLowerCase())).size, rows.length, 'duplicate request');
  const [yes, no] = [true, false].map(want => rows.filter(row => row.should_trigger === want).map(row => row.query));
  assert.ok(yes.length >= 12, 'should trigger: ' + yes.length);
  assert.ok(no.length >= 12, 'should not trigger: ' + no.length);
  // Easy lists prove nothing: some requests never say the name, some others use the word for another thing.
  assert.ok(yes.filter(query => !/deliver/i.test(query)).length >= 3);
  assert.ok(no.filter(query => /deliver/i.test(query)).length >= 5);
});
