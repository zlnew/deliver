import { test } from 'node:test';
import { createHash } from 'node:crypto';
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
    assert.ok(!result.stderr.includes(email));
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
  const markers = ['private-marker/', 'example/team', '.example/', './sample ', 'AGENTS' + '.md', 'example-name', 'workspace card ' + 'TASK-012'];
  put('ci/public-audit.private.json', JSON.stringify(['private-marker/', 'example/team', '[.]example/', '[.]/sample ', 'example-name']));
  put('.gitignore', '/ci/public-audit.private.json');
  put('notes', markers.join('\n'));
  assert.equal(audit(1).findings.filter(f => f.class === 'workspace').length, markers.length);
});

test(`${privacy} missing private markers are reported while other findings still fail`, t => {
  const { put, run } = fixture(t);
  put('notes', email);
  const result = run('--settings', '../settings.json');
  assert.equal(result.status, 1);
  assert.match(result.stderr, /private markers were not checked/i);
  assert.ok(JSON.parse(result.stdout).findings.some(f => f.class === 'email'));
});

test(`${privacy} private marker configuration is ignored by Git`, () => {
  execFileSync('git', ['check-ignore', '--no-index', 'ci/public-audit.private.json']);
});

test(`${privacy} invalid private markers fail closed`, t => {
  const { put, run } = fixture(t);
  put('ci/public-audit.private.json', '[null]');
  assert.equal(run().status, 2);
});

test(`${proof} candidate version, lock, changelog and UI`, t => {
  const { put, cwd, audit } = fixture(t);
  mkdirSync(join(cwd, 'ui'));
  put('Cargo.toml', '[workspace.package]\nversion = "0.1.0"');
  put('Cargo.lock', '[[package]]\nname = "deliver-cli"\nversion = "0.1.1"');
  put('CHANGELOG.md', '## [Unreleased]');
  put('ui/package.json', '{"version":"1"}');
  assert.deepEqual(audit(1).findings.map(f => f.location).sort(), ['CHANGELOG.md', 'Cargo.lock', 'ui/package.json']);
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
    for (const bad of [undefined, false, null, 'true', [], '1', 0, 1.5]) {
      exportSettings({ ...settings, [key]: bad });
      assert.equal(audit(1).settings[key], bad == null ? 'UNKNOWN' : 'FAIL', key);
    }
  }
});

const sha = line => createHash('sha256').update(line.trim()).digest('hex');
const apiToken = 'sk-' + 's'.repeat(24);
const keyHeader = '-----BEGIN ' + 'PRIVATE KEY-----';

test(privacy + ' full commit headers including folded mergetag and signature', t => {
  const { git, audit, cwd, env, run } = fixture(t);
  const parent = git('rev-parse', 'HEAD');
  const old = git('cat-file', 'commit', parent);
  const raw = old.split('\n\n')[0].replace('\nauthor ', '\nparent ' + parent + '\nauthor ') +
    '\nmergetag object ' + parent + '\n type commit\n tag old\n tagger Test <' + email + '> 0 +0000\n \n note' +
    '\nx-extra ' + apiToken + '\ngpgsig signature\n ' + email + '\nencoding ' + email + '\n\nbody\n';
  const oid = execFileSync('git', ['hash-object', '-t', 'commit', '-w', '--stdin'],
    { input: raw, encoding: 'utf8', cwd, env }).trim();
  git('update-ref', 'refs/heads/main', oid);
  const { findings } = audit(1);
  for (const name of ['mergetag', 'x-extra', 'gpgsig', 'encoding']) {
    assert.ok(findings.some(f => f.location.startsWith(oid.slice(0, 12) + ':header:' + name + ':')
      && f.class === (name === 'x-extra' ? 'secret' : 'email')), name);
  }
  const result = run('--history', '--suggest-exceptions');
  for (const value of [email, apiToken]) assert.ok(!(result.stderr + result.stdout).includes(value));
  assert.deepEqual(JSON.parse(result.stdout).suggestions, []);
});

test(privacy + ' case-sensitive credential start boundary', t => {
  const { put, audit } = fixture(t);
  put('notes', ['TASK-', 'task-', 'SK-'].map(p => p + 'x'.repeat(24)).join('\n'));
  audit(0);
  put('notes', apiToken);
  assert.equal(audit(1).findings[0].class, 'secret');
});

test(privacy + ' path boundaries and root punctuation', t => {
  const { put, audit } = fixture(t);
  const drive = 'D:' + '\\a\\project';
  put('notes', ['https:' + '//a\\', '"/' + 'home/"', ...['a', '1', '/', ':'].map(p => p + drive)].join('\n'));
  audit(0);
  const paths = [drive, '/' + 'home/tester', ...['', '.', ':', ',', ')', ';', '|'].map(p => '/' + 'root' + p)];
  put('notes', paths.join('\n'));
  assert.equal(audit(1).findings.filter(f => f.class === 'host-path').length, paths.length);
});

test(privacy + ' no-reply domain must end exactly; explicit email ignores case', t => {
  const { put, audit } = fixture(t);
  const addresses = ['123+a@users.noreply.github.com' + '.evil.com', 'noreply@github.com' + '.x',
    'noreply@github.com' + '-x.com', 'user' + '@users.noreply.github.com'];
  put('notes', addresses.join('\n'));
  assert.equal(audit(1).findings.filter(f => f.class === 'email').length, 4);
  put('notes', email);
  audit(0, '--allow-email', email.toUpperCase());
});

test(privacy + ' distinct lines collapse across snapshots; distinct path and blob count separately', t => {
  const { put, audit, commit } = fixture(t);
  put('notes', '  ' + email);
  const first = commit();
  put('notes', '\n' + email);
  commit();
  const result = audit(1);
  assert.equal(result.totalMatches, 3);
  assert.equal(result.findings.length, 1);
  const [finding] = result.findings;
  assert.equal(finding.firstSeen, first);
  assert.equal(finding.commits, 2);
  assert.equal(finding.atHead, true);
  put('notes', 'fixed');
  commit();
  assert.equal(audit(1).findings[0].atHead, false);
  put('notes-' + email, email);
  const changed = audit(1);
  assert.equal(changed.findings.length, 3);
  assert.equal(changed.totalMatches, 4);
});

test(privacy + ' exact reviewed line only; stale, malformed and changed exceptions', t => {
  const { put, audit, run } = fixture(t);
  const file = 'ci/public-audit.exceptions.json';
  const entry = { class: 'secret', path: 'notes', lineSha256: sha(apiToken), reason: 'synthetic' };
  put('notes', '  ' + apiToken);
  const result = audit(1, '--suggest-exceptions');
  assert.deepEqual(result.suggestions, [{ class: 'secret', path: 'notes', lineSha256: sha(apiToken), location: 'working:notes:1', locations: ['working:notes:1'] }]);
  assert.ok(!JSON.stringify(result).includes(apiToken));
  put(file, JSON.stringify([entry]));
  const waived = audit(0);
  assert.equal(waived.waived, 1);
  assert.deepEqual(waived.waivedHashes, [entry.lineSha256]);
  put('notes', apiToken + 'b');
  const changed = audit(1);
  assert.equal(changed.findings.length, 1);
  assert.deepEqual(changed.stale, [entry.lineSha256]);
  put('notes', 'safe');
  assert.deepEqual(audit(1).findings, []);
  put('../empty', '[]');
  audit(0, '--exceptions', '../empty');
  for (const bad of [{ reason: ' ' }, { lineSha256: 'a'.repeat(63) }]) {
    put(file, JSON.stringify([{ ...entry, ...bad }]));
    assert.equal(run().status, 2);
  }
});

test(privacy + ' commit metadata and private keys never waivable', t => {
  const { env, commit, put, audit, git } = fixture(t);
  env.GIT_AUTHOR_EMAIL = email;
  put('notes', keyHeader);
  commit(email);
  const author = git('cat-file', 'commit', 'HEAD').split('\n').find(h => h.startsWith('author '));
  put('../deny', JSON.stringify([['email', 'author', author], ['email', 'message', email], ['secret', 'notes', keyHeader]]
    .map(([kind, path, line]) => ({ class: kind, path, lineSha256: sha(line), reason: 'synthetic' }))));
  const result = audit(1, '--exceptions', '../deny', '--suggest-exceptions');
  assert.equal(result.waived, 0);
  assert.equal(result.stale.length, 3);
  assert.equal(result.findings.length, 3);
  assert.deepEqual(result.suggestions, []);
});

test(privacy + ' UTF-16LE blobs in history and working tree', t => {
  const { put, audit, commit } = fixture(t);
  put('encoded', Buffer.from(email + '\n' + keyHeader, 'utf16le'));
  const old = commit();
  put('encoded', Buffer.from('\ufeff' + email + '\n' + keyHeader, 'utf16le'));
  const result = audit(1);
  assert.equal(result.totalMatches, 4);
  assert.deepEqual(result.findings.map(f => f.class).sort(), ['email', 'secret']);
  assert.ok(result.findings.every(f => f.firstSeen === old && f.working));
});

test(proof + ' changelog fences and workspace member names', t => {
  const { put, cwd, audit } = fixture(t);
  for (const fence of ['~~~', '`'.repeat(4)]) {
    put('CHANGELOG.md', fence + 'md\n## [' + beta + ']\n' + fence);
    assert.equal(audit(1).findings[0].location, 'CHANGELOG.md');
  }
  put('CHANGELOG.md', '~~~\n~~~\n## [' + beta + ']');
  mkdirSync(join(cwd, 'crates', 'other'), { recursive: true });
  put('crates/other/Cargo.toml', '[package]\nname = "other"\nversion.workspace = true');
  put('Cargo.lock', '[[package]]\nname = "other"\nversion = "' + beta + '"');
  audit(0);
});

test(privacy + ' product keys and member expressions are not credential literals', t => {
  const { put, audit } = fixture(t);
  const id = 'TASK-' + 'sample-description-123456';
  put('notes', ['task_key: "' + id + '"', 'spec_key=SPEC-123&limit=100',
    'machineAcKeys: info.attached.values', 'relatedEntityKeys: info.attachedValues', 'specKey: process.env.EXAMPLE_SPEC_KEY',
    'examples/root.txt'].join('\n'));
  audit(0);
  put('notes', ['task_key: "' + 'aBcD012345EFGH!zyx' + '"',
    'api_key: "' + id + '"', 'password=' + 'abcde.012345.fghij', 'api_key=' + 'abcde.FGhij.klmnop'].join('\n'));
  assert.equal(audit(1).findings.filter(f => f.class === 'secret').length, 4);
});

test(privacy + ' underscore credential delimiters in files and messages', t => {
  const { put, commit, audit } = fixture(t);
  put('notes', ['TASK-012', ...['TASK-', 'task-', 'SK-'].map(prefix => prefix + 'v'.repeat(28))].join('\n'));
  audit(0);
  put('notes', ['_', 'task_', '-'].map(prefix => prefix + apiToken).join('\n'));
  const oid = commit('task_' + 'sk-proj-' + 'q'.repeat(24));
  const { findings } = audit(1);
  assert.equal(findings.filter(f => f.class === 'secret').length, 4);
  assert.ok(findings.some(f => f.location.startsWith(oid + ':message:')));
});

test(privacy + ' root punctuation and directory continuation boundaries', t => {
  const { put, audit } = fixture(t);
  const root = '/' + 'root';
  put('notes', [...['ed', '-dir', '_dir', '1', '.txt'].map(s => root + s),
    ...['foo', '.', 'examples'].map(p => p + root)].join('\n'));
  audit(0);
  const endings = [...'] } < > ! ? = & * # + \\ . : , ) ; |'.split(' '), '', '/file'];
  put('notes', endings.map(s => root + s).join('\n'));
  assert.equal(audit(1).findings.filter(f => f.class === 'host-path').length, endings.length);
});

test(privacy + ' filename and first content line preserve different hashes and source kinds', t => {
  const { put, audit } = fixture(t);
  const other = ['other', 'example.org'].join('@');
  put(email, other);
  const result = audit(1, '--suggest-exceptions');
  assert.equal(result.totalMatches, 2);
  assert.deepEqual(result.findings.map(f => f.sourceKind).sort(), ['blob', 'pathname']);
  assert.deepEqual(result.suggestions.map(s => s.lineSha256).sort(), [sha(email), sha(other)].sort());
  assert.ok(!JSON.stringify(result).includes(other));
  put(email, email);
  assert.equal(audit(1).findings.length, 2);
});

test(privacy + ' additional Slack credential families', t => {
  const { put, audit } = fixture(t);
  const tokens = [...'cdeo'].map(c => 'xox' + c + '-' + 's'.repeat(16));
  put('notes', tokens.join('\n'));
  assert.equal(audit(1).findings.filter(f => f.class === 'secret').length, tokens.length);
});

test(privacy + ' dotted high entropy plural key fields outside product vocabulary', t => {
  const { put, audit } = fixture(t);
  const fields = ['apiKeys', 'secretKeys', 'summaryKeys'];
  put('notes', fields.map(name => name + ': ' + 'abcde.FGhij.klmnop').join('\n'));
  assert.equal(audit(1).findings.filter(f => f.class === 'secret').length, fields.length);
});

test(privacy + ' unknown exception keys rejected', t => {
  const { put, run } = fixture(t);
  put('ci/public-audit.exceptions.json', JSON.stringify([{
    class: 'email', path: 'notes', lineSha256: sha(email), reason: 'synthetic', wildcard: true,
  }]));
  assert.equal(run().status, 2);
});

test(privacy + ' suggestion enumerates every snapshot and working occurrence', t => {
  const { put, commit, audit } = fixture(t);
  put('notes', apiToken);
  const a = commit();
  put('notes', '\n' + apiToken + '\n' + apiToken);
  const b = commit();
  const result = audit(1, '--suggest-exceptions');
  assert.equal(result.suggestions.length, 1);
  assert.deepEqual(result.suggestions[0].locations, [a + ':notes:1', b + ':notes:2', b + ':notes:3',
    'working:notes:2', 'working:notes:3']);
  put('ci/public-audit.exceptions.json', JSON.stringify([{
    class: 'secret', path: 'notes', lineSha256: sha(apiToken), reason: 'synthetic',
  }]));
  assert.equal(audit(0).waived, 5);
});

test(privacy + ' different decoded line hashes at one blob site remain distinct', t => {
  const { put, audit } = fixture(t);
  const other = ['other', 'example.org'].join('@');
  put('mixed', Buffer.concat([Buffer.from('\ufeff' + email + ' ', 'utf16le'), Buffer.from(other)]));
  const report = audit(1, '--suggest-exceptions');
  assert.equal(report.totalMatches, 2);
  assert.equal(report.findings.length, 2);
  assert.equal(new Set(report.suggestions.map(s => s.lineSha256)).size, 2);
});

function releaseFixture(t, version = '0.1.0-beta.2') {
  const fixtureParts = fixture(t);
  const { put, cwd } = fixtureParts;
  mkdirSync(join(cwd, 'crates', 'own'), { recursive: true });
  mkdirSync(join(cwd, 'crates', 'shared'), { recursive: true });
  mkdirSync(join(cwd, 'ui'), { recursive: true });
  const crate = (name, versionLine) => `[package]\nname = "${name}"\n${versionLine}`;
  const lock = v => `[[package]]\nname = "own"\nversion = "${v}"\n\n[[package]]\nname = "shared"\nversion = "${v}"`;
  const putAll = v => {
    put('Cargo.toml', `[workspace.package]\nversion = "${v}"`);
    put('crates/own/Cargo.toml', crate('own', `version = "${v}"`));
    put('crates/shared/Cargo.toml', crate('shared', 'version.workspace = true'));
    put('Cargo.lock', lock(v));
    put('CHANGELOG.md', `## [${v}]`);
    put('ui/package.json', JSON.stringify({ name: 'deliver-ui', version: v }));
    put('ui/package-lock.json', JSON.stringify({
      name: 'deliver-ui', version: v, packages: { '': { name: 'deliver-ui', version: v } },
    }));
  };
  putAll(version);
  return { ...fixtureParts, put, cwd, version, putAll };
}

test(`${proof} bumped release version passes when every place agrees`, t => {
  const { audit } = releaseFixture(t);
  assert.deepEqual(audit(0).findings, []);
});

test(`${proof} workspace version disagrees with every dependent place`, t => {
  const { put, audit } = releaseFixture(t);
  put('Cargo.toml', '[workspace.package]\nversion = "0.1.0-rc.1"');
  assert.deepEqual(audit(1).findings.map(f => f.location).sort(), [
    'CHANGELOG.md', 'Cargo.lock', 'crates/own/Cargo.toml', 'ui/package-lock.json', 'ui/package.json',
  ]);
});

test(`${proof} each disagreeing version place fails alone`, t => {
  const { put, cwd, audit } = releaseFixture(t);
  const old = '0.1.0-beta.1';
  const locations = () => audit(1).findings.map(f => f.location);
  put('crates/own/Cargo.toml', `[package]\nname = "own"\nversion = "${old}"`);
  assert.deepEqual(locations(), ['crates/own/Cargo.toml']);
  put('crates/own/Cargo.toml', '[package]\nname = "own"\nversion = "0.1.0-beta.2"');
  put('Cargo.lock', `[[package]]\nname = "own"\nversion = "${old}"\n\n[[package]]\nname = "shared"\nversion = "0.1.0-beta.2"`);
  assert.deepEqual(locations(), ['Cargo.lock']);
  put('Cargo.lock', `[[package]]\nname = "own"\nversion = "0.1.0-beta.2"\n\n[[package]]\nname = "shared"\nversion = "0.1.0-beta.2"`);
  mkdirSync(join(cwd, 'ui'), { recursive: true });
  put('ui/package.json', JSON.stringify({ name: 'deliver-ui', version: old }));
  assert.deepEqual(locations(), ['ui/package.json']);
  put('ui/package.json', JSON.stringify({ name: 'deliver-ui', version: '0.1.0-beta.2' }));
  put('ui/package-lock.json', JSON.stringify({ name: 'deliver-ui', version: old, packages: { '': { name: 'deliver-ui', version: '0.1.0-beta.2' } } }));
  assert.deepEqual(locations(), ['ui/package-lock.json']);
  put('ui/package-lock.json', JSON.stringify({ name: 'deliver-ui', version: '0.1.0-beta.2', packages: { '': { name: 'deliver-ui', version: old } } }));
  assert.deepEqual(locations(), ['ui/package-lock.json']);
});

test(`${proof} invalid release versions fail closed`, t => {
  const { putAll, audit } = releaseFixture(t);
  for (const bad of ['', '1', '1.0', '01.0.0', '1.0.0-alpha.1', '1.0.0-beta', '1.0.0-beta.01',
    '1.0.0 ', '1.0.0; x', 'v1.0.0']) {
    putAll(bad);
    const findings = audit(1).findings;
    assert.deepEqual(findings.map(f => [f.class, f.location]), [['version', 'Cargo.toml']], bad);
  }
});

test(`${proof} missing workspace Cargo.toml fails`, t => {
  const { cwd, audit } = releaseFixture(t);
  rmSync(join(cwd, 'Cargo.toml'));
  const findings = audit(1).findings;
  assert.deepEqual(findings.map(f => [f.class, f.location]), [['version', 'Cargo.toml']]);
});

test(`${proof} old fixed version has no special status`, t => {
  const { put, cwd, audit } = fixture(t);
  mkdirSync(join(cwd, 'ui'));
  put('ui/package.json', JSON.stringify({ version: '0.1.0-beta.2' }));
  assert.deepEqual(audit(1).findings.map(f => f.location), ['ui/package.json']);
  put('ui/package.json', JSON.stringify({ version: beta }));
  put('Cargo.toml', '[workspace.package]\nversion = "0.1.0-beta.2"');
  assert.deepEqual(audit(1).findings.map(f => f.location).sort(), ['CHANGELOG.md', 'Cargo.lock', 'ui/package.json']);
});

test(`${proof} valid release versions pass`, t => {
  const { putAll, audit } = releaseFixture(t);
  for (const good of ['0.1.0', '0.1.0-beta.2', '1.2.3-rc.1']) {
    putAll(good);
    assert.deepEqual(audit(0).findings, [], good);
  }
});

test(`${proof} malformed workspace manifest fails closed`, t => {
  const { put, putAll, audit } = releaseFixture(t);
  const cases = [
    ['duplicate sections', '[workspace.package]\nversion = "0.1.0-beta.2"\n\n[workspace.package]\nversion = "9.9.9"'],
    ['duplicate keys', '[workspace.package]\nversion = "0.1.0-beta.2"\nversion = "9.9.9"'],
    ['newline before value', '[workspace.package]\nversion =\n"0.1.0-beta.2"'],
    ['newline before equals', '[workspace.package]\nversion\n= "0.1.0-beta.2"'],
    ['mismatched quotes', '[workspace.package]\nversion = "0.1.0-beta.2\''],
    ['indented header', '[workspace.package]\n  [other.table]\nversion = "0.1.0-beta.2"'],
    ['single quotes', "[workspace.package]\nversion = '0.1.0-beta.2'"],
    ['respaced workspace header', '[workspace.package]\nversion = "0.1.0-beta.2"\n\n[ workspace . package ]\nversion = "9.9.9"'],
    ['quoted workspace header', '[workspace.package]\nversion = "0.1.0-beta.2"\n\n[workspace."package"]\nversion = "9.9.9"'],
    ['quoted version key', '[workspace.package]\nversion = "0.1.0-beta.2"\n"version" = "9.9.9"'],
    ['dotted package version', '[workspace]\npackage.version = "9.9.9"\n\n[workspace.package]\nversion = "0.1.0-beta.2"'],
    ['inline package version', '[workspace]\npackage = { version = "9.9.9" }\n\n[workspace.package]\nversion = "0.1.0-beta.2"'],
    ['multiline description version', '[workspace.package]\ndescription = """\nversion = "0.1.0-beta.2"\n"""'],
    ['multiline description with quoted version', '[workspace.package]\ndescription = """\nversion = "0.1.0-beta.2"\n"""\n"version" = "9.9.9"'],
    ['bare carriage return', '[workspace.package]\nversion = "0.1.0-beta.2"\n\rjunk'],
  ];
  for (const [label, manifest] of cases) {
    putAll('0.1.0-beta.2');
    put('Cargo.toml', manifest);
    assert.deepEqual(audit(1).findings.map(f => [f.class, f.location]),
      [['version', 'Cargo.toml']], label);
  }
});

test(`${proof} version must come from the workspace package section`, t => {
  const { put, audit } = releaseFixture(t);
  put('Cargo.toml', '[package]\nversion = "9.9.9"\n\n[workspace.package]\nversion = "0.1.0-beta.2"');
  assert.deepEqual(audit(0).findings, []);
  put('Cargo.toml', '[workspace.package]\nedition = "2024"\n\n[dependencies]\nversion = "0.1.0-beta.2"');
  assert.deepEqual(audit(1).findings.map(f => [f.class, f.location]), [['version', 'Cargo.toml']]);
});

test(`${proof} valid workspace manifest variants pass`, t => {
  const { put, audit } = releaseFixture(t);
  const manifests = [
    ['CRLF', '[workspace.package]\r\nversion = "0.1.0-beta.2"\r\n'],
    ['BOM', '\uFEFF[workspace]\nmembers = ["crates/*"]\n\n[workspace.package]\nversion = "0.1.0-beta.2"\n'],
    ['trailing comment', '[workspace.package]\nversion = "0.1.0-beta.2" # release\n'],
    ['tabs around equals', '[workspace.package]\nversion\t=\t"0.1.0-beta.2"\n'],
  ];
  for (const [label, manifest] of manifests) {
    put('Cargo.toml', manifest);
    assert.deepEqual(audit(0).findings, [], label);
  }
});
