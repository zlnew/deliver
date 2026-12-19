// TASK-003: REQ-DLV-007 / AC-DLV-007 and REQ-DLV-027 / AC-DLV-027.
// Run node --test ci/trace.test.mjs from the repository root.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

const ledger = JSON.parse(readFileSync('ci/trace.json', 'utf8'));
function run(...args) {
  return spawnSync(process.execPath, ['ci/trace.mjs', ...args], { encoding: 'utf8' });
}

function fixture(t, mutate) {
  const dir = mkdtempSync(join(tmpdir(), 'trace-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'trace.json');
  const data = structuredClone(ledger);
  mutate(data);
  writeFileSync(file, JSON.stringify(data));
  return (...args) => run('--file', file, ...args);
}

function rejects(reason, mutate) {
  test('rejects ' + reason, t => {
    const result = fixture(t, mutate)();
    assert.equal(result.status, 1);
    assert.match(result.stderr, new RegExp(reason, 'i'));
  });
}

rejects('unknown REQ', d => d.tasks[0].links[0].req = 'REQ-DLV-999');
rejects('duplicate requirement', d => d.requirements[1] = d.requirements[0]);
rejects('duplicate task', d => d.tasks[1].key = d.tasks[0].key);
rejects('duplicate link', d => d.tasks[0].links.push(d.tasks[0].links[0]));
rejects('mismatched AC', d => d.tasks[0].links[0].ac = 'AC-DLV-001');
rejects('unknown dependency', d => d.tasks[0].depends_on.push('TASK-999'));
rejects('dependency cycle', d => d.tasks[0].depends_on.push('TASK-003'));
rejects('missing pin', d => delete d.contract.files[0].sha256);
rejects('invalid pin', d => d.contract.files[0].sha256 = 'abc');
rejects('AUTO requires low risk', d => d.tasks[0].delivery = 'AUTO');
rejects('invalid risk', d => d.tasks[0].risk = 'unknown');
rejects('invalid delivery', d => d.tasks[0].delivery = 'manual');
rejects('missing proof', d => d.tasks[0].proofs = []);
rejects('invalid proof status', d => d.tasks[0].proofs[0].status = 'passed');
rejects('uncovered requirement', d => {
  for (const task of d.tasks) task.links = task.links.filter(link => link.req !== 'REQ-DLV-001');
});
for (const reviewer of [undefined, '', '   ', 'pending']) {
  test('rejects unreviewed exception: ' + JSON.stringify(reviewer), t => {
    const result = fixture(t, d => {
      d.exceptions.push({ task: 'TASK-001', rationale: 'Foundation only', reviewed_by: reviewer });
    })();
    assert.equal(result.status, 1);
    assert.match(result.stderr, /unreviewed exception/);
  });
}

test('real ledger covers all design pairs but blocks release', () => {
  const result = run();
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /28 pairs.*41 tasks.*\d+ edges.*28\/28.*100%/);
  assert.match(result.stdout, /RELEASE: BLOCKED/);
  assert.equal(run('--release').status, 1);
});

test('failing PR fixture: one planned proof passes trace but stops release', t => {
  const check = fixture(t, d => {
    for (const task of d.tasks) for (const proof of task.proofs) proof.status = 'available';
    d.tasks[0].proofs[0].status = 'planned';
  });
  assert.equal(check().status, 0);
  const result = check('--release');
  assert.equal(result.status, 1);
  assert.match(result.stdout, /RELEASE: BLOCKED \(1 planned proofs not yet available\)/);
});

test('all proofs available clears the availability gate', t => {
  const check = fixture(t, d => {
    for (const task of d.tasks) for (const proof of task.proofs) proof.status = 'available';
  });
  assert.equal(check('--release').status, 0);
});

function yaml(path) {
  const source = existsSync(path) ? readFileSync(path, 'utf8') : '';
  assert.doesNotMatch(source, /\t/);
  return source;
}

test('CI declares read-only PR checks and script-free UI install', () => {
  const source = yaml('.github/workflows/ci.yml');
  for (const key of ['on', 'permissions', 'concurrency', 'jobs']) assert.match(source, new RegExp('^' + key + ':', 'm'));
  for (const job of ['format', 'lint', 'build-test', 'boundaries', 'trace', 'advisory', 'history-scan', 'ui', 'release-readiness']) {
    assert.ok(source.includes('\n  ' + job + ':\n'), job);
  }
  assert.match(source, /contents: read/);
  assert.match(source, /npm ci --ignore-scripts/);
});

test('history filter scans additions only, including content resembling a diff header', () => {
  const source = yaml('.github/workflows/ci.yml');
  const filter = source.split(' --text |\n')[1].split('\n\n')[0];
  const scan = input => spawnSync('bash', ['-c', filter], { input, encoding: 'utf8' });
  const path = ['', 'home', 'example', 'private'].join('/');
  const patch = 'diff --git a/file b/file\n+++ b/file\n@@ -1 +1 @@\n-' + path + '\n';
  assert.equal(scan(patch + '+safe').status, 0);
  for (const hit of [path, '++ b/' + path, 'ghp_' + 'x'.repeat(30),
    'AKIA' + 'X'.repeat(16), '-----BEGIN ' + 'PRIVATE KEY-----']) {
    const result = scan(patch + '+' + hit);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /Sensitive content/);
    assert.ok(!(result.stdout + result.stderr).includes(hit));
  }
});

test('Dependabot covers all three ecosystems weekly', () => {
  const source = yaml('.github/dependabot.yml');
  assert.match(source, /^version: 2$/m);
  assert.match(source, /^updates:$/m);
  for (const ecosystem of ['cargo', 'npm', 'github-actions']) assert.ok(source.includes('package-ecosystem: ' + ecosystem));
  assert.equal(source.match(/interval: weekly/g)?.length, 3);
});
