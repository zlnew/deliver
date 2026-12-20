import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('./public-audit.mjs', import.meta.url));
const privacy = 'REQ-DLV-018 AC-DLV-018';
const proof = 'REQ-DLV-027 AC-DLV-027';
const beta = '0.1.0-beta.1';
const email = ['person', 'example.org'].join('@');
const settings = {
  visibility: 'private', defaultBranch: 'main', branchProtected: true, requiredReviews: 1,
  requiredChecks: ['release-readiness'], codeowners: ['.github/workflows/**', 'ci/**'],
  protectedTags: 'v*', releaseProtected: true, releaseReviewers: 1, dependabot: true,
  secretScanning: true, pushProtection: true, actionsDefault: 'read', prSecretsDisabled: true,
};
function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'audit-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const cwd = join(root, 'repo');
  mkdirSync(cwd);
  const put = (file, data) => writeFileSync(join(cwd, file), data);
  const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 'Author', GIT_COMMITTER_NAME: 'Writer',
    GIT_AUTHOR_EMAIL: '123+tester@users.noreply.github.com', GIT_COMMITTER_EMAIL: 'noreply@github.com' };
  const git = (...args) => execFileSync('git', args, { cwd, env, encoding: 'utf8' }).trim();
  const commit = (body = 'safe') => {
    git('add', '.');
    git('commit', '--allow-empty', '-qm', 'fixture', '-m', body);
    return git('rev-parse', 'HEAD').slice(0, 12);
  };
  const run = (...args) => spawnSync(process.execPath, [script, '--json', ...args], { cwd, env, encoding: 'utf8' });
  function audit(status, ...args) {
    const result = run('--history', '--settings', '../settings.json', ...args);
    assert.equal(result.status, status, result.stderr + result.stdout);
    assert.ok(!result.stdout.includes(email));
    return JSON.parse(result.stdout);
  }
  const exportSettings = value => put('../settings.json', JSON.stringify(value));
  exportSettings(settings);
  git('init', '-qb', 'main');
  put('Cargo.toml', `[workspace.package]\nversion = "${beta}"`);
  put('Cargo.lock', `[[package]]\nname = "deliver-cli"\nversion = "${beta}"`);
  put('CHANGELOG.md', `## [${beta}]`);
  mkdirSync(join(cwd, 'ci'));
  put('ci/trace.json', JSON.stringify({ key: 'TASK-039' }));
  put('normal.rs', 'let spec_key = query.opt("spec_key")?.map(str::to_owned);');
  commit('noreply@anthropic.com');
  return { git, put, commit, env, audit, run, exportSettings, cwd };
}

test(`${proof} clean freeze, immutable refs and status, offline only`, t => {
  const { git, audit, put } = fixture(t);
  const state = () => [git('status', '--porcelain'), git('show-ref')];
  const before = state();
  assert.deepEqual(audit(0, '--freeze').findings, []);
  assert.deepEqual(state(), before);
  put('package.json', JSON.stringify({ email: 'noreply@github.com' }));
  put('metadata', "'noreply@anthropic.com'");
  audit(0);
  put('metadata', email);
  assert.ok(audit(1).findings.some(f => f.location === 'working:metadata:1'));
  put('metadata', 'safe');
  put('dirty', 'change');
  assert.equal(audit(1, '--freeze').findings[0].class, 'dirty');
  assert.doesNotMatch(readFileSync(script, 'utf8'), /\bfetch\b|['"](?:node:)?(?:https?|net|tls|dgram)['"]/);
  const result = spawnSync(process.execPath, [script], { cwd: tmpdir() });
  assert.notEqual(result.status, 0);
});

test(`${privacy} old identities, message, deleted blob and annotated tag`, t => {
  const { env, put, git, commit, audit } = fixture(t);
  const saved = { ...env };
  env.GIT_AUTHOR_EMAIL = env.GIT_COMMITTER_EMAIL = email;
  put('removed', email);
  const old = commit(email);
  Object.assign(env, saved);
  git('tag', '-a', 'review', '-m', email);
  git('rm', 'removed');
  commit();
  const { findings } = audit(1);
  assert.equal(findings.length, 5);
  for (const source of ['author', 'committer', 'message', 'removed']) {
    assert.ok(findings.some(f => f.class === 'email' && f.location.startsWith(`${old}:${source}:`)), source);
  }
  assert.ok(findings.some(f => f.location.startsWith('refs/tags/review:')));
  audit(0, '--allow-email', email);
});

test(`${privacy} other ref only and unsafe ref name`, t => {
  const { git, put, commit, audit } = fixture(t);
  git('switch', '-qc', 'side');
  put('only', email);
  const tip = commit();
  git('switch', '-q', 'main');
  git('branch', email);
  git('update-ref', 'refs/archive/blob', git('rev-parse', 'side:only'));
  const { findings, byRef } = audit(1);
  assert.ok(findings.some(f => f.location === `${tip}:only:1`));
  assert.equal(byRef['refs/heads/side'], 1);
  assert.equal(byRef['refs/archive/blob'], 1);
  assert.equal(findings.length, 3);
});

test(`${privacy} secret shapes in deleted file, deterministic redaction`, t => {
  const { put, commit, git, audit, run } = fixture(t);
  const values = ['-----BEGIN ' + 'RSA PRIVATE KEY-----', 'AKIA' + 'X'.repeat(16),
    'password = ' + 'a0!B2#c3$d4%E5&f6*', 'ghp_' + 'a'.repeat(36), 'sk-' + 'B'.repeat(30), 'Bearer ' + 'c'.repeat(24),
    'eyJ' + 'd'.repeat(12) + '.abcdefghijk.abcdefghijkl', 'api_key = ' + 'aBcD012345EFGH!zyx'];
  put('gone', values.join('\n'));
  commit();
  git('rm', 'gone');
  commit();
  const { findings } = audit(1);
  assert.deepEqual(findings.map(f => f.class), values.map(() => 'secret'));
  const first = run('--history').stdout;
  assert.equal(first, run('--history').stdout);
  for (const value of values) assert.ok(!first.includes(value.slice(-12)));
});

test(`${privacy} working paths and binary strings in both encodings`, t => {
  const { put, audit } = fixture(t);
  const paths = ['home/runner', 'home/person', 'Users/tester', 'root/src', 'tmp/claude-test', 'tmp/tmp.ABC123']
    .map(p => '/' + p).concat('C:' + '\\Users\\tester', 'D:' + '\\a\\repo');
  put('README.md', paths.join('\n'));
  for (const encoding of ['utf8', 'utf16le']) {
    put('../bin', Buffer.concat([Buffer.from([0]), Buffer.from([...paths, email, 'DELIVER_' + 'RELEASE_CANARY'].join('\n'), encoding)]));
    const { findings } = audit(1, '--binary', '../bin');
    assert.equal(findings.filter(f => f.class === 'host-path').length, paths.length * 2);
    for (const kind of ['email', 'canary']) assert.ok(findings.some(f => f.class === kind));
  }
});

test(`${privacy} workspace markers versus product task references`, t => {
  const { put, audit } = fixture(t);
  const markers = ['_mem' + 'ory/', 'work/' + 'DELIVER', '.work' + 'trees/', './' + 'dev ', 'AGENTS' + '.md', 'Ma' + 'ul', 'workspace card ' + 'TASK-012'];
  put('notes', markers.join('\n'));
  assert.equal(audit(1).findings.filter(f => f.class === 'workspace').length, markers.length);
});

test(`${proof} candidate version, lock, changelog and UI`, t => {
  const { put, cwd, audit } = fixture(t);
  mkdirSync(join(cwd, 'ui'));
  put('Cargo.toml', '[workspace.package]\nversion = "0.1.0"');
  put('Cargo.lock', '[[package]]\nname = "deliver-cli"\nversion = "0.1.0"');
  put('CHANGELOG.md', '## [Unreleased]');
  put('ui/package.json', '{"version":"1"}');
  assert.deepEqual(audit(1).findings.map(f => f.location).sort(), ['CHANGELOG.md', 'Cargo.lock', 'Cargo.toml', 'ui/package.json']);
});

test(`${proof} independent settings; missing is UNKNOWN, false FAIL`, t => {
  const { audit, run, exportSettings } = fixture(t);
  const report = audit(0);
  assert.deepEqual(Object.values(report.settings), Object.keys(settings).map(() => 'PASS'));
  for (const args of [[], ['--settings', '../absent']]) {
    const result = run(...args);
    assert.equal(result.status, 1);
    assert.ok(Object.values(JSON.parse(result.stdout).settings).every(s => s === 'UNKNOWN'));
  }
  for (const key of Object.keys(settings)) {
    for (const bad of [undefined, false]) {
      exportSettings({ ...settings, [key]: bad });
      assert.equal(audit(1).settings[key], bad === false ? 'FAIL' : 'UNKNOWN', key);
    }
  }
});
