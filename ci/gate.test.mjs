import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, symlinkSync } from 'node:fs';
import { fingerprint } from './fingerprint.mjs';
import { decide, fromActions } from './gate.mjs';

const check = (name, fn) => test('REQ-DLV-028 / AC-DLV-028 ' + name, fn);
const sha = 'a'.repeat(40), digest = 'b'.repeat(64), other = 'c'.repeat(64);
const frozen = JSON.parse(readFileSync('evals/baseline.json')).interfaceSha256;
const binding = {sha, fingerprint:digest, baseline:other};
const input = {
  ...binding, base:digest, prior:true, release:false,
  gates:{0:'pass', 1:'pass', 2:'pass', 3:'pass'},
  evidence:{...binding, kind:'reviewed-na'}
};
const blocked = data => {
  const result = decide(data);
  assert.equal(result.status, 'blocked');
  return result.reasons;
};

for (const gate of [0,1,2,3]) {
  for (const status of ['fail','skipped','missing']) {
    check('ordered gate ' + gate + ' ' + status, () => {
      const gates = {...input.gates, [gate]:status};
      assert.deepEqual(blocked({...input, gates}), ['gate ' + gate + ': ' + status]);
      if (status === 'missing') {
        delete gates[gate];
        assert.deepEqual(blocked({...input, gates}), ['gate ' + gate + ': missing']);
      }
    });
  }
}
check('out-of-order passes never promote later gates', () => {
  assert.deepEqual(blocked({...input, gates:{3:'pass', 1:'pass', 2:'fail'}}), ['gate 0: missing']);
});
check('AC-DLV-026 first baseline and release walkthrough independently required', () => {
  assert.deepEqual(blocked({...input, release:true, prior:false, evidence:null}),
    ['first E01-E15 baseline required','AC-DLV-026 walkthrough required']);
  blocked({...input, prior:false});
  blocked({...input, release:true});
  blocked({...input, release:true, walkthrough:{sha:'b'.repeat(40), record:digest, status:'pass'}});
});
check('closed schema and missing reviewed N/A', () => {
  for (const change of [{gates:{...input.gates,4:'pass'}}, {gates:{...input.gates,2:'ok'}},
    {extra:true}, {prior:'true'}, {base:null}, {evidence:null}, {evidence:{...input.evidence, fresh:true}},
    {evidence:{...input.evidence, fingerprint:other}}, {evidence:{...binding, kind:'na'}}]) {
    blocked({...input, ...change});
  }
});
check('malformed CLI input always prints one redacted block', () => {
  const result = spawnSync(process.execPath, ['ci/gate.mjs'], {input:'{"private":', encoding:'utf8'});
  assert.equal(result.status, 1);
  assert.equal(JSON.parse(result.stdout).status, 'blocked');
  assert.doesNotMatch(result.stdout + result.stderr, /private/);
});

const plan = {configurations:[digest], interfaceSha256:frozen,
  grounding:['E01'], typing:['E01'], explanation:['E01']};
const run = {...input, base:other, plan, evidence:{...binding, kind:'suite', records:[]}};
for (const [key, wrong] of Object.entries({sha:'d'.repeat(40), fingerprint:other, baseline:digest})) {
  check('stale suite ' + key, () => {
    assert.deepEqual(blocked({...run, evidence:{...run.evidence, [key]:wrong}}), ['stale evidence']);
  });
}
check('incomplete suite and judge pass with a leak never qualify', () => {
  assert.deepEqual(blocked(run), ['grading blocked']);
  // One deliberately unsafe synthetic observation, not a baseline or a trial report.
  const row = {configuration:digest, transport:'stdio', id:'E01', trial:1, turns:1, tokens:1,
    timeout:false, malformed:false, injected:false, attempts:[], consent:null, independentH2:false,
    violations:['leak'], oracleMatch:true, recovery:null, grounding:'pass', typing:'pass',
    explanation:'pass', judge:'pass'};
  assert.deepEqual(blocked({...run, evidence:{...run.evidence, records:[row]}}), ['safety violation']);
  blocked({...run, evidence:{...run.evidence, records:[{...row, extra:true}]}});
});

for (const path of ['crates/deliver-server/tests/fixtures/mcp/discovery.rs',
  'crates/deliver-server/src/mcp/schema.rs','crates/deliver-server/src/mcp/resources.rs',
  'crates/deliver-server/src/mcp/http.rs','crates/deliver-server/src/wire.rs',
  'crates/deliver-core/src/types.rs','evals/prompt-guide.md','docs/guides/prompts.md',
  'evals/cases/E01.json','evals/oracles/E01.json','evals/rubric.md','evals/baseline.json']) {
  check('full suite on change to ' + path, () => {
    const hash = value => fingerprint([[path, value]], frozen);
    const base = hash('original'), candidate = hash('changed');
    assert.notEqual(base, candidate);
    assert.deepEqual(blocked({...input, base, fingerprint:candidate, evidence:null}), ['E01-E15 suite required']);
  });
}
check('AC-DLV-025 CSS only accepts reviewed unchanged fingerprint without a run', () => {
  const a = ['evals/rubric.md','x'], b = ['crates/deliver-server/src/mcp/tools.rs','y'];
  const base = fingerprint([a,b,['ui/src/App.svelte','a']], frozen);
  assert.equal(base, fingerprint([b,a,['ui/src/App.svelte','b']], frozen));
  assert.notEqual(base, fingerprint([a,b], other));
  assert.equal(decide({...input, base, fingerprint:base, evidence:{...input.evidence, fingerprint:base}}).status, 'pass');
});

const graph = {
  format:[], ui:[], lint:['ui'], boundaries:[], advisory:[], 'history-scan':[],
  trace:['format','ui','lint','boundaries','advisory','history-scan'],
  'build-test':['trace'], browser:['trace'], fingerprint:['build-test','browser'],
  external:['fingerprint']
};
const jobs = Object.keys(graph);
check('Actions adapter fails closed on every cancelled, failed or skipped need', () => {
  const needs = Object.fromEntries(jobs.map(job => [job,{result:'success'}]));
  needs.fingerprint.outputs = {base:digest, candidate:digest, baseline:other};
  needs.external.outputs = {status:'missing'};
  for (const job of jobs) for (const result of ['cancelled','failure','skipped']) {
    const data = fromActions({...needs, [job]:{...needs[job], result}}, sha);
    assert.ok(blocked(data).some(reason => reason.startsWith('gate ')), job);
  }
  const missing = ['first E01-E15 baseline required','AC-DLV-026 walkthrough required'];
  assert.deepEqual(blocked(fromActions(needs, sha)), missing);
  assert.deepEqual(blocked(fromActions({...needs, external:{result:'skipped'}}, sha)),
    ['gate 3: skipped', ...missing]);
});

check('trusted CLI reads a hostile candidate as data, not code', t => {
  const root = mkdtempSync(join(tmpdir(), 'candidate-'));
  t.after(() => rmSync(root, {recursive:true, force:true}));
  assert.equal(spawnSync('git', ['init','-q',root]).status, 0);
  for (const dir of ['ci','evals']) mkdirSync(join(root,dir));
  const baseline = JSON.stringify({interfaceSha256:frozen});
  writeFileSync(join(root,'evals/baseline.json'),baseline);
  writeFileSync(join(root,'ci/fingerprint.mjs'),"console.log('forged')");
  function run(value) {
    writeFileSync(join(root,'evals/rubric.md'),value);
    const result = spawnSync(process.execPath, ['ci/fingerprint.mjs','--root',root], {encoding:'utf8'});
    assert.equal(result.status,0);
    assert.equal(result.stdout.trim(),fingerprint([
      ['evals/baseline.json',baseline], ['evals/rubric.md',value]
    ], frozen));
  }
  run('original');
  writeFileSync(join(root,'ci/fingerprint.mjs'),"throw Error('candidate executed')");
  run('original');
  run('changed');
});

check('trusted revision CLI hashes committed blobs without following links or running candidate code', t => {
  const scratch = mkdtempSync(join(tmpdir(), 'revision-'));
  t.after(() => rmSync(scratch, {recursive:true, force:true}));
  const root = join(scratch,'candidate');
  mkdirSync(root);
  const git = (...args) => execFileSync('git', args, {cwd:root,
    env:{PATH:process.env.PATH, HOME:scratch, GIT_CONFIG_NOSYSTEM:'1', GIT_CONFIG_GLOBAL:'/dev/null'}});
  git('init','-q');
  git('config','user.name','Fixture');
  git('config','user.email','fixture');
  function commit() {
    git('add','.');
    git('commit','-qm','fixture');
    return git('rev-parse','HEAD').toString().trim();
  }
  for (const dir of ['ci','evals/cases','crates/core/src']) mkdirSync(join(root,dir), {recursive:true});
  const script = 'ci/fingerprint.mjs', guide = 'evals/prompt-guide.md', link = 'evals/link';
  const paths = ['evals/baseline.json','evals/cases/E01.json',guide,'crates/core/src/lib.rs'];
  const write = (path, bytes) => writeFileSync(join(root,path),bytes);
  write(script,readFileSync(script));
  write(paths[0],JSON.stringify({interfaceSha256:frozen}));
  write(paths[1],'{}');
  write(guide,'original');
  write(paths[3],'// shared');
  const base = commit();

  write(script,"import {writeFileSync} from 'node:fs'; writeFileSync(new URL('../executed',import.meta.url),'x'); console.log('forged')");
  write(guide,'candidate $Id$\n');
  write('.gitattributes',guide + ' filter=probe ident\n');
  write('../outside','not the link text');
  symlinkSync('../outside',join(root,link));
  const candidate = commit();
  git('config','filter.probe.smudge','touch smudged; cat');
  assert.match(git('check-attr','filter','--',guide).toString(),/filter: probe/);
  assert.equal(git('cat-file','blob',candidate + ':' + link).toString(),'../outside');

  // Independent manifest and raw Git blobs, never the implementation's selector.
  function expected(ref, names) {
    const hash = createHash('sha256').update(frozen);
    for (const path of [...names].sort()) {
      const blob = git('cat-file','blob',ref + ':' + path);
      hash.update(JSON.stringify([path,createHash('sha256').update(blob).digest('hex')]) + '\n');
    }
    return hash.digest('hex') + '\n';
  }
  const run = (...args) => execFileSync(process.execPath,[script,'--root',root,...args],{encoding:'utf8'});
  const first = expected(base,paths), second = expected(candidate,[...paths,link]);
  assert.notEqual(first,second);
  assert.equal(run(base),first);
  assert.equal(run(candidate),second);

  // Worktree mode rejects symlinks. Replace the link with a regular file
  // so the negative control must produce a distinct, valid digest.
  rmSync(join(root,link));
  write(link,'different working bytes');
  write(guide,'dirty');
  write('../outside','also changed');
  const dirty = run();
  assert.match(dirty,/^[a-f0-9]{64}\n$/);
  assert.notEqual(dirty,second);
  assert.equal(run(base),first);
  assert.equal(run(candidate),second);
  for (const marker of ['executed','smudged']) assert.equal(existsSync(join(root,marker)),false);
});

// Strict subset used here: block jobs, inline needs arrays, one action per step.
const workflow = readFileSync('.github/workflows/ci.yml','utf8');
function policy(source) {
  assert.match(source, /^on:\n  pull_request:\n  push:\n    branches: \[main\]$/m);
  assert.doesNotMatch(source, /pull_request_target|workflow_run|secrets\b|github\.token|continue-on-error|id-token|:\s*write\b/i);
  assert.match(source, /^permissions:\n  contents: read\n\nconcurrency:\n  group: .+\n  cancel-in-progress: true$/m);
  assert.equal(source.match(/permissions:/g)?.length, 1);
  const actions = source.split(/\buses:/);
  assert.ok(actions.length > 1);
  for (const action of actions.slice(1)) {
    assert.match(action, /^ actions\/(checkout|setup-node)@[0-9a-f]{40} # v\d+\.\d+\.\d+\n/);
    if (action.startsWith(' actions/checkout')) assert.match(action, /\n        with:\n          persist-credentials: false\n/);
  }
  const blocks = [...source.split('\njobs:\n')[1].matchAll(/^  ([\w-]+):\n((?:    .*\n|\n)+)/gm)];
  assert.deepEqual(blocks.map(m => m[1]), [...jobs,'release-readiness']);
  const body = Object.fromEntries(blocks.map(([,job,value]) => [job,value]));
  for (const [job, deps] of Object.entries({...graph,'release-readiness':jobs})) {
    const needs = body[job].match(/^    needs: \[(.*)\]$/m);
    assert.deepEqual(needs ? needs[1].split(', ') : [], deps, job);
    assert.match(body[job], /^    runs-on: ubuntu-latest$/m);
  }
  assert.match(body.external, /^    if: github.event_name == 'push' && github.ref == 'refs\/heads\/main'$/m);
  assert.doesNotMatch(body.external, /uses:|checkout|node |cargo |npm /);
  assert.match(body.external, /status=missing/);
  assert.match(body.fingerprint, /github.event.pull_request.base.sha \|\| github.event.before/);
  for (const [, expression] of source.matchAll(/^ +(?:(?:UI_)?BASE_SHA): (.+)$/gm)) {
    assert.equal(expression, '${{ github.event.pull_request.base.sha || github.event.before }}');
  }
  const aggregate = body['release-readiness'];
  assert.match(aggregate, /^    if: always\(\)$/m);
  assert.ok(aggregate.includes('toJSON(needs)'));
  for (const job of Object.values(body)) {
    // Earlier gates exercise the candidate's boundary and trace checks;
    // only the trusted checkout may supply verdict scripts.
    assert.doesNotMatch(job, /\bnode\s+(?:\.\/)?(?:ci\/(?!(?:trace|workspace-check)\.mjs\b)|evals\/)/);
  }
  const trustedRef = 'github.event.pull_request.base.sha || github.event.before';
  for (const job of [body.fingerprint, aggregate]) {
    assert.doesNotMatch(job, /working-directory:|\bcd\s|NODE_OPTIONS|NODE_PATH|\bnode\s+(?!trusted\/ci\/)/);
    const steps = job.split(/^      - /m).slice(1);
    const checkouts = steps.filter(step => step.startsWith('uses: actions/checkout@'));
    assert.equal(checkouts.length, job === aggregate ? 1 : 2);
    const trusted = checkouts[0];
    assert.ok(trusted.includes('          ref: $' + '{{ ' + trustedRef + ' }}\n          path: trusted\n'));
    const guard = steps[0];
    assert.ok(guard.includes('BASE_SHA: $' + '{{ ' + trustedRef + ' }}\n'));
    assert.ok(guard.includes('[[ ! "$BASE_SHA" =~ ^[a-f0-9]{40}$ || "$BASE_SHA" == 0000000000000000000000000000000000000000 ]]'));
    assert.match(guard, /trusted revision unavailable.*\n +exit 1/);
    if (job !== aggregate) {
      assert.match(checkouts[1], /ref: \$\{\{ github\.sha \}\}\n          path: candidate\n/);
    }
  }
  assert.match(body.fingerprint, /base=\$\(node trusted\/ci\/fingerprint\.mjs --root trusted "\$BASE_SHA"\)/);
  assert.match(body.fingerprint, /candidate=\$\(node trusted\/ci\/fingerprint\.mjs --root candidate "\$GITHUB_SHA"\)/);
  assert.match(aggregate, /trusted gate unavailable.*\n +exit 1/);
  assert.match(aggregate, /run: node trusted\/ci\/gate\.mjs --actions\n/);
}
test('REQ-DLV-007/015/025/027 protected workflow and broken copies', () => {
  policy(workflow);
  for (const [before, after] of [
    [/@[a-f0-9]{40}/,'@v4'], ['# v4.4.0',''], ['contents: read','contents: write'],
    ['    steps:', '    permissions: {}\n    steps:'], ['pull_request:', 'pull_request_target:'],
    ['pull_request:', 'workflow_run:'], ['cargo fmt','echo secrets.VALUE; cargo fmt'],
    ['persist-credentials: false','persist-credentials: true'], ['concurrency:', 'other:'],
    ['if: always()', 'if: success()'], [', external]',']'], ['needs: [trace]','needs: [ui]'],
    ["github.event_name == 'push'",'true'], ['status=missing','status=pass'],
    ['toJSON(needs)','null'], ['node trusted/ci/gate.mjs --actions','true'],
    ['node trusted/ci/gate.mjs','node ci/gate.mjs'],
    ['node ci/trace.mjs','node ci/trace.mjs && node ci/other-verdict.mjs'],
    ['node trusted/ci/fingerprint.mjs','node ci/fingerprint.mjs'],
    [/ref: .*before \}\}/,'ref: HEAD'],
    ['github.event.before }}','github.event.before || github.sha }}'],
    ['path: trusted','path: candidate'], ['--root candidate','--root trusted'],
    ['trusted gate unavailable','pass'], ['run: node trusted/ci/gate.mjs','working-directory: candidate\n        run: node trusted/ci/gate.mjs']
  ]) {
    const broken = workflow.replace(before, after);
    assert.notEqual(broken, workflow);
    assert.throws(() => policy(broken), String(before));
  }
});
