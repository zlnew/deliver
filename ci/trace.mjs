// node ci/trace.mjs [--release] [--file <ledger.json>]
// Invalid traces always fail. Planned proofs only fail the release gate.
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';

function check(condition, message) {
  if (!condition) throw new Error(message);
}

function present(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function validateContract(contract) {
  check(present(contract.name) && present(contract.revision), 'missing contract revision');
  check(Array.isArray(contract.files) && contract.files.length === 2, 'missing pin');
  const names = new Set();
  for (const { name, sha256 } of contract.files) {
    check(present(name) && !names.has(name) && present(sha256), 'missing pin: ' + name);
    check(/^[a-f0-9]{64}$/i.test(sha256), 'invalid pin: ' + name);
    names.add(name);
  }
}

function dependencies(tasks) {
  const visiting = new Set();
  const done = new Set();
  let edges = 0;
  function visit(key) {
    if (done.has(key)) return;
    check(tasks.has(key), 'unknown dependency: ' + key);
    check(!visiting.has(key), 'dependency cycle: ' + key);
    visiting.add(key);
    const deps = tasks.get(key).depends_on;
    check(Array.isArray(deps) && new Set(deps).size === deps.length, key + ': invalid dependencies');
    edges += deps.length;
    for (const dep of deps) visit(dep);
    visiting.delete(key);
    done.add(key);
  }
  for (const key of tasks.keys()) visit(key);
  return edges;
}

function validate({ contract, requirements, tasks, exceptions }) {
  validateContract(contract);
  const pairs = new Map();
  check(Array.isArray(requirements), 'missing requirements');
  for (const { req, ac, kind, intent } of requirements) {
    check(!pairs.has(req), 'duplicate requirement: ' + req);
    check(present(req) && /^REQ-DLV-\d{3}$/.test(req) && +req.slice(-3) >= 1 && +req.slice(-3) <= 28,
      'invalid requirement: ' + req);
    check(ac === req.replace('REQ', 'AC'), 'mismatched AC: ' + req);
    check(['SPEC', 'DETERMINISTIC', 'EVAL', 'HUMAN'].includes(kind) && present(intent), 'invalid criterion: ' + ac);
    pairs.set(req, ac);
  }
  check(pairs.size === 28, 'expected 28 pairs');

  const byKey = new Map();
  check(Array.isArray(tasks), 'missing tasks');
  for (const task of tasks) {
    const { key } = task;
    check(present(key) && /^TASK-\d{3}$/.test(key) && +key.slice(-3) >= 1 && +key.slice(-3) <= 41,
      'invalid task: ' + key);
    check(!byKey.has(key), 'duplicate task: ' + key);
    byKey.set(key, task);
  }
  check(byKey.size === 41, 'expected 41 tasks');
  const edges = dependencies(byKey);

  const reviewed = new Set();
  check(Array.isArray(exceptions), 'missing exceptions list');
  for (const { task, rationale, reviewed_by } of exceptions) {
    check(byKey.has(task) && !reviewed.has(task), 'invalid exception: ' + task);
    check(present(rationale) && present(reviewed_by) && reviewed_by.trim().toLowerCase() !== 'pending',
      'unreviewed exception: ' + task);
    reviewed.add(task);
  }

  let planned = 0;
  const covered = new Set();
  for (const { key, phase, title, risk, delivery, links, proofs } of tasks) {
    check(present(phase) && present(title), key + ': missing scope');
    check(['low', 'medium', 'high'].includes(risk), key + ': invalid risk');
    check(['AUTO', 'NEEDS_ATTENTION'].includes(delivery), key + ': invalid delivery');
    check(delivery !== 'AUTO' || risk === 'low', key + ': AUTO requires low risk');
    check(Array.isArray(links) && (links.length || reviewed.has(key)), key + ': missing links');
    const seen = new Set();
    for (const { req, ac } of links) {
      check(pairs.has(req), key + ': unknown REQ ' + req);
      check(pairs.get(req) === ac, key + ': mismatched AC for ' + req);
      check(!seen.has(req), key + ': duplicate link ' + req);
      seen.add(req);
      covered.add(req);
    }
    check(Array.isArray(proofs) && proofs.length, key + ': missing proof');
    for (const { kind, name, status } of proofs) {
      check(present(kind) && present(name), key + ': unnamed proof');
      check(['planned', 'available'].includes(status), key + ': invalid proof status');
      if (status === 'planned') planned++;
    }
  }
  for (const req of pairs.keys()) check(covered.has(req), 'uncovered requirement: ' + req);
  console.log(`${pairs.size} pairs, ${tasks.length} tasks, ${edges} edges, coverage ${covered.size}/${pairs.size} (100%)`);
  return planned;
}

try {
  const { values } = parseArgs({ options: { file: { type: 'string' }, release: { type: 'boolean' } } });
  const file = values.file ?? new URL('./trace.json', import.meta.url);
  const planned = validate(JSON.parse(readFileSync(file, 'utf8')));
  console.log(planned ? `RELEASE: BLOCKED (${planned} planned proofs not yet available)` : 'RELEASE: all proofs available');
  if (planned && values.release) process.exitCode = 1;
} catch (error) {
  console.error('trace: ' + error.message);
  process.exitCode = 1;
}
