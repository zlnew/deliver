import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

const read = file => readFileSync(file, 'utf8');
for (const name of ['ci', 'release']) test('§12 ' + name + ' gates the reviewed UI before downstream jobs', () => {
  const job = read('.github/workflows/' + name + '.yml').split('\n  ui:\n')[1].split(/\n  \w+:/)[0];
  assert.match(job, /fetch-depth: 0/);
  assert.match(job, /git diff --exit-code ui\/dist[\s\S]*bash ci\/ui-gate.sh/);
  assert.match(job, /UI_BASE_SHA/);
});

test('§12 base revision prefers pull request base over push before', () => {
  const ci = read('.github/workflows/ci.yml');
  const expected = '${{ github.event.pull_request.base.sha || github.event.before }}';
  const uses = [...ci.matchAll(/^\s*(?:UI_)?BASE_SHA: (.+)$/gm)].map(match => match[1]);
  assert.ok(uses.length >= 4, 'ci BASE_SHA uses: ' + uses.length);
  for (const value of uses) assert.equal(value, expected);
  assert.doesNotMatch(ci, /github\.event\.before \|\| github\.event\.pull_request\.base\.sha/);
  assert.deepEqual([...read('.github/workflows/release.yml').matchAll(/^\s*UI_BASE_SHA: (.+)$/gm)].map(match => match[1]),
    ['${{ needs.preflight.outputs.base }}']);
});

test('§12 checks cannot disappear from the shared gate', () => {
  const gate = read('ci/ui-gate.sh');
  for (const command of [
    'npm ci --ignore-scripts', 'npm outdated', 'npm audit', 'npm audit signatures',
    'svelte-check --tsconfig ./tsconfig.json --fail-on-warnings', 'tsc --noEmit',
    'npm run build', 'node ci/check-dist.mjs ui/dist', 'node ci/check-headers.mjs', 'clean_dist',
    'node ci/ui-policy.mjs size', 'node ci/ui-policy.mjs discovery',
    'ci/check-dist.test.mjs', 'ci/check-headers.test.mjs', 'ci/community.test.mjs',
    'node --test skills/deliver/tests/*.test.mjs',
    'cargo test --locked --workspace', 'npm test', 'npm run test:server', 'npm run shoot'
  ]) assert(gate.split('\n').some(line => line.startsWith('step ') && line.includes(command)), command);
});

test('§12 gate failures name the step', () => {
  const gate = read('ci/ui-gate.sh');
  assert.match(gate, /step\(\) \{[\s\S]*?echo "\+ \$name"[\s\S]*?"\$@" \|\| \{ echo "FAILED: \$name" >&2; exit 1; \}/);
});

test('§12 advisory refresh is independent of release', () => {
  const report = read('.github/workflows/ui-outdated.yml');
  assert.match(report, /workflow_dispatch:\n  schedule:\n    - cron:/);
  assert.match(report, /npm outdated \|\| test "\$\?" -eq 1/);
  assert.doesNotMatch(report, /push:|pull_request|write|secrets/);
});

test('§10 ui/dist is committed whole', () => {
  const tracked = execFileSync('git', ['ls-files', '-z', '--', 'ui/dist'], { encoding: 'utf8' }).split('\0').filter(Boolean);
  const { files } = JSON.parse(read('ui/dist/manifest.json'));
  assert.deepEqual(tracked.sort(), ['manifest.json', ...files.flatMap(({ path }) => [path, path + '.br', path + '.gz'])]
    .map(path => 'ui/dist/' + path).sort());
});

test('§10 the rebuild-diff runs after the build and sees changed, missing and new files', t => {
  const gate = read('ci/ui-gate.sh');
  const steps = gate.split('\n').filter(line => line.startsWith('step '));
  assert(steps.findLastIndex(line => line.endsWith(' clean_dist')) > steps.findIndex(line => line.includes('npm run build')));
  const clean = gate.match(/^clean_dist\(\) \{[\s\S]*?^\}/m)[0];
  const dir = mkdtempSync(join(process.cwd(), 'dist-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const run = (command, ...args) => execFileSync(command, args, { cwd: dir, stdio: 'pipe' });
  const status = () => spawnSync('bash', ['-c', clean + '\nclean_dist'], { cwd: dir }).status;
  mkdirSync(join(dir, 'ui/dist'), { recursive: true });
  const file = join(dir, 'ui/dist/a.js');
  writeFileSync(file, 'a');
  run('git', 'init', '-q');
  run('git', 'add', '.');
  run('git', '-c', 'user.name=t', '-c', 'user.email=t', 'commit', '-qm', 'x');
  assert.equal(status(), 0);
  writeFileSync(file, 'b');
  assert.equal(status(), 1);
  rmSync(file);
  assert.equal(status(), 1);
  writeFileSync(file, 'a');
  assert.equal(status(), 0);
  writeFileSync(join(dir, 'ui/dist/new.js'), '');
  assert.equal(status(), 1);
});
