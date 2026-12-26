import assert from 'node:assert/strict';
import {execFileSync, spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {existsSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {test} from 'node:test';

const target = resolve(process.env.CARGO_TARGET_DIR || 'target');
execFileSync('cargo', ['build', '--locked', '-p', 'novalit-cli', '--target-dir', target]);
const bin = join(target, 'debug/novalit');

function fixture(t) {
  const home = mkdtempSync(join(tmpdir(), 'move-'));
  t.after(() => rmSync(home, {recursive: true, force: true}));
  const env = {HOME: home, PATH: home + ':' + process.env.PATH, XDG_DATA_HOME: home + '/data'};
  const old = home + '/data/deliver/deliver.db';
  const db = home + '/data/novalit/novalit.db';
  const run = (...args) => execFileSync(bin, args, {env, encoding: 'utf8'});
  function refuse(...args) {
    const r = spawnSync(bin, args, {env, encoding: 'utf8', timeout: 5000});
    assert.equal(r.status, 2, r.stderr);
    return r.stdout + r.stderr;
  }
  return {home, env, old, db, run, refuse};
}

test('AC-050 old settings stop local and remote work without leaking values', t => {
  const {env, db, run, refuse} = fixture(t);
  for (const key of ['DB','SERVER','TOKEN','PROJECT','ACTOR','JSON','PUBLIC_HOST']) {
    const old = 'DELIVER_' + key, next = 'NOVALIT_' + key;
    env[old] = env.HOME + '/canary';
    run('--help');
    run('--version');
    const error = refuse('init');
    assert.ok(error.includes(old) && error.includes(next));
    assert.ok(!error.includes('canary'));
    env[next] = key === 'JSON' ? 'false' : 'local';
    if (key === 'SERVER') assert.match(refuse('init'), /--server/); else run('--db', env.HOME + '/explicit', 'init');
    delete env[next];
    delete env[old];
  }
  assert.ok(!existsSync(db));
});

test('AC-050 only the old default exists', t => {
  const {old, db, run, refuse, env} = fixture(t);
  run('--db', old, 'init');
  for (const args of [['init'], ['doctor'], ['serve'], ['mcp','stdio'], ['mcp','http'], ['project','list']]) {
    const message = refuse(...args);
    assert.ok(message.includes('Deliver') && message.includes('novalit init --from ' + old) && message.includes('--db'), message);
    assert.ok(!existsSync(db));
  }
  env.NOVALIT_DB = env.HOME + '/other';
  run('init');
  assert.ok(existsSync(env.NOVALIT_DB));
});

test('AC-049 copy refuses an existing destination, even an empty file', t => {
  const {old, db, run, refuse} = fixture(t);
  run('--db', old, 'init');
  mkdirSync(dirname(db), {recursive: true});
  writeFileSync(db, '');
  assert.match(refuse('init', '--from', old), /exists/);
  assert.equal(statSync(db).size, 0);
});

test('AC-049 failed copy leaves no new database or missing source behind', t => {
  const {old, db, run} = fixture(t);
  assert.throws(() => run('init', '--from', old), /cannot copy/);
  assert.ok(!existsSync(old));
  mkdirSync(dirname(old), {recursive: true});
  writeFileSync(old, 'invalid database');
  assert.throws(() => run('init', '--from', old), /cannot copy/);
  assert.ok(!existsSync(db));
});

function rows(path) {
  const db = new DatabaseSync(path, {readOnly: true});
  try {
    return Object.fromEntries(db.prepare("SELECT name FROM sqlite_schema WHERE type='table'").all()
      .map(({name}) => [name, db.prepare('SELECT * FROM "' + name + '"').all().sort((a,b) => JSON.stringify(a).localeCompare(JSON.stringify(b)))]));
  } finally { db.close(); }
}

test('AC-049 install preserves every row, the chain, the token and the original bytes', t => {
  const {home, env, old, db, run} = fixture(t);
  const seed = (...args) => run('--db', old, '--project', 'shop', ...args);
  seed('project','create','shop','--name','Shop');
  seed('spec','create','--title','Checkout','--content','Show the total');
  seed('req','add','SPEC-001','--rev','1','--title','Total','--body','Add prices');
  seed('ac','add','REQ-001','--description','2 + 3 shows 5');
  seed('spec','approve','SPEC-001','--rev','1','--confirm');
  for (const title of ['Total','Open']) seed('task','create','--spec','SPEC-001','--rev','1','--title',title,'--criteria','AC-001');
  seed('task','submit','TASK-001','--artifact-uri','urn:shop','--artifact-hash','a'.repeat(64));
  writeFileSync(join(home,'check.log'),'2 + 3 = 5');
  seed('attest','TASK-001','--criterion','AC-001','--artifact-hash','a'.repeat(64),'--status','PASS','--light',join(home,'check.log'));
  const chain = seed('grant','verify');
  const before = rows(old);
  assert.ok(before.events.length && before.attestations.length && before.delivery_grants.length && before.tasks.some(r => r.title === 'Open' && r.state !== 'DELIVERED'));
  const bytes = readFileSync(old);
  const token = home + '/.config/deliver/env';
  mkdirSync(dirname(token), {recursive: true});
  writeFileSync(token, 'DELIVER_TOKEN=canary\n');
  writeFileSync(home + '/systemctl', '#!/bin/sh\nexit 3\n', {mode: 0o755});
  const cpu = process.arch === 'arm64' ? 'aarch64' : 'x86_64';
  const name = 'novalit-v1.0.0-' + cpu + (process.platform === 'darwin' ? '-apple-darwin' : '-unknown-linux-musl');
  copyFileSync(bin, home + '/' + name);
  writeFileSync(home + '/SHA256SUMS.txt', createHash('sha256').update(readFileSync(bin)).digest('hex') + '  ' + name + '\n');
  const out = execFileSync('bash', ['install.sh','--archive',home + '/' + name], {env, encoding:'utf8'});
  assert.ok(!out.includes('canary') && out.includes(old) && out.includes(token));
  assert.equal(readFileSync(token,'utf8'), 'DELIVER_TOKEN=canary\n');
  assert.equal(readFileSync(home + '/.config/novalit/env','utf8'), 'NOVALIT_TOKEN=canary\n');
  for (const path of [db, home + '/.config/novalit/env']) assert.equal(statSync(path).mode & 0o777, 0o600);
  assert.deepEqual(rows(db), before);
  assert.equal(run('--project','shop','grant','verify'), chain);
  assert.deepEqual(readFileSync(old), bytes);
});
