// Every shell example runs against a throwaway database, starting from the state its section describes.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { test } from 'node:test';
import { blocks, commands, json, pages, sections, shell, state } from './lib.mjs';

// page -> heading -> starting state. '+' continues in the folder of the block above.
const plan = {
  'SKILL.md': { 'Plan the work': 'project', 'Create tasks after approval': 'approved' },
  'references/worker-flow.md': { '1. Read the task and its spec': 'dispatched', '2. Claim it': '+', '3. Do the work and hash the file': '+',
    '4. Submit': '+', '5. Wait for the gate': '+', 'When the spec is unclear': 'claimed', 'When a person asks for changes': 'revise' },
  'references/evaluator-flow.md': { '1. Read what is pinned': 'submitted', '2. Check that you have the same bytes': '+', '3. Run the check': '+',
    '4. Record the result': '+', '5. Close the evaluation': 'human' },
  'references/human-decisions.md': { 'Read the queue': 'review', 'Approve a spec revision': 'draft', APPROVE: 'review', 'APPROVE with an override': 'failed',
    REQUEST_REVISION: 'failed', REJECT: 'failed', REPIN_SPEC: 'drift', CANCEL: 'drift' },
  'references/setup-and-operations.md': { 'First setup': 'blank', 'Check health': 'delivered', 'Run a server': 'serve', 'Use a server': 'server',
    'Back up and restore': 'delivered', 'Upgrade the schema': 'delivered' },
  'references/events-and-webhooks.md': { 'Read events': 'delivered', 'Follow events': 'follow', 'Add a webhook': 'project', 'Inspect and retry': 'hook', 'Remove a webhook': 'hook' },
};
// Examples of the CLI reference: command -> starting state.
const reference = {
  init: 'blank', doctor: 'project', serve: 'serve', 'mcp stdio': 'project', 'mcp http': 'serve',
  'project create': 'blank', 'project list': 'project', 'project show': 'project', 'project archive': 'project',
  next: 'available', beat: 'available', done: 'available',
  'flow set': 'project', 'flow show': 'flow',
  'ref add': 'project', 'ref list': 'draft', 'ref show': 'draft', 'spec create': 'project', 'spec draft-rev': 'approved', 'spec list': 'draft',
  'spec show': 'approved', 'spec approve': 'draft', 'req add': 'draft', 'req remove': 'draft', 'req list': 'draft', 'ac add': 'draft', 'ac list': 'draft',
  'task create': 'approved', 'task list': 'claimed', 'task show': 'claimed', 'task ready': 'planned', 'task dispatch': 'ready', dispatch: 'ready',
  'task claim': 'dispatched', 'task submit': 'claimed', 'task flag-ambiguity': 'claimed', 'task evaluate': 'submitted', 'task cancel': 'claimed',
  attest: 'submitted', 'attest list': 'delivered', 'attention list': 'review', 'attention show': 'review', 'attention resolve': 'review',
  'grant list': 'delivered', 'grant show': 'delivered', 'grant verify': 'delivered', 'webhook add': 'project', 'webhook list': 'hook',
  'webhook remove': 'hook', 'webhook outbox': 'hook', 'webhook flush': 'hook', events: 'delivered', export: 'approved',
};

/** Start a listener on a free port of the test range and wait for its address. */
async function listen(script, cwd, env) {
  for (let port = 7500; port < 7600; port++) {
    const line = script.replace(/--bind 127\.0\.0\.1:\d+/, '').trim() + ' --bind 127.0.0.1:' + port;
    const { PATH, ...rest } = process.env;
    const child = spawn('bash', ['-c', 'exec ' + line], { cwd, stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...Object.fromEntries(Object.entries(rest).filter(([name]) => !name.startsWith('DELIVER_'))),
        PATH: join(process.cwd(), 'target/debug') + ':' + PATH, HOME: cwd, XDG_DATA_HOME: cwd, DELIVER_DB: join(cwd, 'deliver.db'), ...env } });
    const url = await new Promise(done => {
      let text = '';
      for (const stream of [child.stdout, child.stderr]) stream.on('data', chunk => {
        text += chunk;
        const found = text.match(/listening on (http:\S+)/);
        if (found) done(found[1]);
      });
      child.on('exit', () => done(undefined));
    });
    if (url) return { url, stop: () => new Promise(done => { child.on('exit', done); child.kill(); }) };
  }
  throw Error('no free port or no start: ' + script);
}

async function run(script, start, dir, label) {
  if (start === 'serve') {
    const server = await listen(script.trim().replaceAll(/\\\n/g, ' '), dir, { DELIVER_TOKEN: 'test-only' });
    await server.stop();
    return;
  }
  if (start === 'follow') { // never ends by itself: it must still be running and have printed something
    const result = shell(script.trim().replaceAll(/\\\n/g, ' ').replace(/^deliver/, 'timeout 1 deliver'), dir);
    assert.equal(result.status, 124, label + result.stderr);
    assert.ok(result.stdout.trim(), label);
    return;
  }
  let server, env = {};
  if (start === 'server') {
    server = await listen('deliver serve', dir, { DELIVER_TOKEN: 'test-only' });
    script = script.replaceAll(/http:\/\/127\.0\.0\.1:74\d\d/g, server.url);
    env = { DELIVER_DB: undefined, DELIVER_TOKEN: 'test-only' };
  }
  if (script.includes('$TAKE')) env.TAKE = json('deliver next --actor worker-1 --json', dir).body.data.take;
  const result = shell(script, dir, env);
  await server?.stop();
  assert.equal(result.status, 0, `${label}\n${script}\n${result.stdout}${result.stderr}`);
}
const folder = start => state({ serve: 'project', follow: 'delivered', server: 'claimed' }[start] ?? start);

// Only the backup example needs a program that is not part of Deliver or the shell.
const sqlite = !spawnSync('sqlite3', ['-version']).error;
const skip = text => /^sqlite3 /m.test(text) && !sqlite && 'sqlite3 is not installed, so the backup example did not run';

for (const [name, headings] of Object.entries(plan)) test(name + ': every example runs', async t => {
  const found = blocks(pages.get(name) ?? '').filter(block => block.lang === 'sh');
  assert.deepEqual([...new Set(found.map(block => block.heading))], Object.keys(headings));
  let dir, start;
  for (const [i, block] of found.entries()) {
    // Two blocks under one heading belong together.
    const own = block.heading === found[i - 1]?.heading ? '+' : headings[block.heading];
    if (own !== '+') { start = own; dir = folder(own); }
    await t.test(`${name}:${block.line} ${block.heading}`, { skip: skip(block.text) }, () => run(block.text, start, dir, `${name}:${block.line}`));
  }
});

test('references/cli-reference.md: every example runs', async () => {
  const documented = sections(pages.get('references/cli-reference.md') ?? '');
  assert.deepEqual([...documented.keys()].map(title => title.slice('deliver '.length)).sort(), Object.keys(reference).sort());
  for (const [title, body] of documented) {
    const start = reference[title.slice('deliver '.length)];
    await run(blocks(body).find(block => block.lang === 'sh').text, start, folder(start), title);
  }
});

test('pages without a plan have no shell examples', () => {
  for (const [name, text] of pages) {
    if (plan[name] || name.endsWith('cli-reference.md')) continue;
    assert.deepEqual(blocks(text).filter(block => commands(block.text).length && block.lang === 'sh').map(block => block.line), [], name);
  }
});

test('the table of decisions per reason is what the gate allows', () => {
  const hash = '--artifact-hash "$(cat report.sha256)"';
  const both = `deliver task create --spec SPEC-001 --rev 1 --title E --risk low --criteria AC-001,AC-002; deliver task ready TASK-001
    deliver dispatch TASK-001; deliver task claim TASK-001; deliver task submit TASK-001 --artifact-uri report.md ${hash}
    deliver attest TASK-001 --criterion AC-001 ${hash} --status PASS`;
  const open = { // reason -> state and the commands that open the item
    LOW_RISK_REQUIRED: ['review', ''],
    HUMAN_CRITERION: ['human', 'deliver task evaluate TASK-001'],
    EVAL_BORDERLINE: ['approved', `${both}; deliver attest TASK-001 --criterion AC-002 ${hash} --status BORDERLINE --score 0.7`],
    GATE_FAILED: ['failed', ''],
    MISSING_EVIDENCE: ['submitted', 'deliver task evaluate TASK-001'],
    STALE_EVIDENCE: ['approved', `${both}; deliver task submit TASK-001 --artifact-uri policy.md --artifact-hash "$(sha256sum policy.md | cut -d ' ' -f 1)"; deliver task evaluate TASK-001`],
    AMBIGUITY_FLAGGED: ['claimed', `deliver task submit TASK-001 --artifact-uri report.md ${hash} --ambiguity --note unclear`],
    SPEC_DRIFT: ['drift', ''],
  };
  const flags = { approve: 'APPROVE', revise: 'REQUEST_REVISION', reject: 'REJECT', cancel: 'CANCEL',
    override: 'APPROVE --override --comment reason', repin: 'REPIN_SPEC --to-rev 2 --criteria AC-004' };
  const rows = [...pages.get('references/human-decisions.md').matchAll(/^\| `([A-Z_]+)` \|.*\| ([^|]+) \|$/gm)];
  assert.deepEqual(rows.map(row => row[1]).sort(), Object.keys(open).sort());
  for (const [, reason, cell] of rows) {
    const [from, script] = open[reason];
    for (const [word, decision] of Object.entries(flags)) {
      const dir = state(from);
      assert.equal(shell(script, dir).status, 0, reason);
      assert.ok(json('deliver attention show ATN-001 --json', dir).body.data.reasons.some(item => item.code === reason), reason);
      const allowed = json(`deliver attention resolve ATN-001 --decision ${decision} --confirm --json`, dir).body.ok;
      // An override is possible wherever a plain approval is, but only named where it is needed.
      if (word === 'override' && /approve/i.test(cell)) continue;
      assert.equal(new RegExp(word, 'i').test(cell), allowed, `${reason}: ${word}`);
    }
  }
});

// Statements an agent relies on that no single example proves.
test('the gate behaves as the skill says', () => {
  const hash = '--artifact-hash "$(cat report.sha256)"';
  const show = (dir, key = 'task show TASK-001') => json(`deliver ${key} --json`, dir).body.data;

  let dir = state('planned');
  let result = json('deliver dispatch TASK-001 --json', dir);
  assert.equal(result.status, 0, 'dispatch exits 0 although nothing was dispatched');
  assert.deepEqual(result.body.data, { blocked: [{ reason: 'INVALID_TRANSITION', task_key: 'TASK-001' }], dispatched: [] });

  dir = state('drafted');
  assert.deepEqual([show(dir, 'spec show SPEC-001').status, show(dir, 'spec show SPEC-001 --rev 1').status], ['DRAFT', 'APPROVED']);

  dir = state('human');
  assert.equal(show(dir).state, 'SUBMITTED', 'a HUMAN criterion alone waits for evaluate');
  assert.equal(json(`deliver attest TASK-001 --criterion AC-003 ${hash} --status PASS --json`, dir).body.error.code, 'VALIDATION_ERROR');
  assert.equal(json('deliver task evaluate TASK-001 --json', dir).body.data.reasons[0].code, 'HUMAN_CRITERION');

  dir = state('delivered');
  assert.equal(show(dir).state, 'DELIVERED');
  assert.equal(show(dir, 'grant show GRT-001').mode, 'AUTO');

  dir = state('failed');
  assert.equal(json('deliver attention resolve ATN-001 --decision APPROVE --override --confirm --json', dir).body.error.code, 'VALIDATION_ERROR');
  assert.equal(json('deliver attention resolve ATN-001 --decision APPROVE --override --comment "Known issue" --confirm --json', dir).body.data.grant_mode, 'HUMAN_OVERRIDE');

  dir = state('drift');
  for (const decision of ['APPROVE', 'REJECT', 'REQUEST_REVISION']) {
    assert.equal(json(`deliver attention resolve ATN-001 --decision ${decision} --confirm --json`, dir).body.error.code, 'INVALID_TRANSITION', decision);
  }

  // New bytes void the old receipts; the reviewer's comment stays on the resolved item.
  dir = state('revise');
  assert.equal(show(dir, 'attention show ATN-001').comment, 'Add the totals');
  result = json(`echo changed > report.md; deliver task submit TASK-001 --artifact-uri report.md --artifact-hash "$(sha256sum report.md | cut -d ' ' -f 1)" --json`, dir);
  assert.equal(result.body.data.voided_attestations, 1);

  // Same key and same command replay; another actor is another request.
  dir = state('dispatched');
  const claim = 'deliver task claim TASK-001 --agent worker-1 --idempotency-key claim-1 --json --actor ';
  const first = json(claim + 'a', dir), again = json(claim + 'a', dir);
  assert.deepEqual([first.status, again.status, again.body.data], [0, 0, first.body.data]);
  assert.equal(json(claim + 'b', dir).body.error.code, 'IDEMPOTENCY_CONFLICT');

  // Scores: above the threshold passes, the threshold itself is borderline.
  dir = state('approved');
  const setup = shell(`deliver task create --spec SPEC-001 --rev 1 --title E --risk low --criteria AC-002; deliver task ready TASK-001
    deliver dispatch TASK-001; deliver task claim TASK-001; deliver task submit TASK-001 --artifact-uri report.md ${hash}`, dir);
  assert.equal(setup.status, 0, setup.stderr);
  const score = (value, status) => json(`deliver attest TASK-001 --criterion AC-002 ${hash} --status ${status} --score ${value} --json`, dir);
  assert.equal(score(0.8, 'PASS').status, 2);
  assert.equal(score(0.8, 'BORDERLINE').status, 0);
  assert.equal(show(dir, 'attention show ATN-001').reasons[0].code, 'EVAL_BORDERLINE');

  // Without borderline_min there is no borderline range: the threshold itself fails.
  const flat = shell(`deliver ac add REQ-001 --kind EVAL --description Tone --threshold 0.8; deliver spec approve SPEC-001 --rev 1 --confirm
    deliver task create --spec SPEC-001 --rev 1 --title E --risk low --criteria AC-004; deliver task ready TASK-001
    deliver dispatch TASK-001; deliver task claim TASK-001; deliver task submit TASK-001 --artifact-uri report.md ${hash}`, dir = state('draft'));
  assert.equal(flat.status, 0, flat.stderr);
  const plain = (value, status) => json(`deliver attest TASK-001 --criterion AC-004 ${hash} --status ${status} --score ${value} --json`, dir);
  for (const status of ['BORDERLINE', 'PASS']) {
    const refused = plain(0.8, status);
    assert.deepEqual([refused.body.error?.code, refused.status], ['VALIDATION_ERROR', 2], status);
  }
  assert.equal(plain(0.8, 'FAIL').status, 0);
  assert.equal(show(dir, 'attention show ATN-001').reasons[0].code, 'GATE_FAILED');

  // A webhook secret is a reference, never a bare name.
  dir = state('project');
  const hook = secret => json(`deliver webhook add --url https://hooks.example.com/deliver --events task.delivered --secret ${secret} --json`, dir);
  assert.deepEqual([hook('HOOK_SECRET').body.error?.code, hook('HOOK_SECRET').status], ['VALIDATION_ERROR', 2]);
  assert.equal(hook('env:HOOK_SECRET').status, 0);

  // A server from the environment beats DELIVER_DB; both as flags is refused.
  dir = state('project');
  assert.equal(json('deliver task list --json', dir, { DELIVER_SERVER: 'http://127.0.0.1:1' }).body.error.code, 'DAEMON_UNREACHABLE');
  assert.equal(json('deliver --db deliver.db --server http://127.0.0.1:1 task list --json', dir).body.error.code, 'VALIDATION_ERROR');
  assert.equal(json('deliver --db deliver.db task list --json', dir, { DELIVER_SERVER: 'http://127.0.0.1:1' }).body.error.code, 'VALIDATION_ERROR');
  assert.equal(json('deliver init --json', dir, { DELIVER_SERVER: 'http://127.0.0.1:1' }).body.error.code, 'VALIDATION_ERROR');
});

test('the warning about output without --json is still true', () => {
  const note = 'the CLI prints keys now: update the warning in SKILL.md';
  const dir = state('claimed');
  const list = shell('deliver task list', dir), show = shell('deliver task show TASK-001', dir);
  assert.deepEqual([list.status, show.status], [0, 0]);
  assert.ok(list.stdout.includes('SPEC-001') && !list.stdout.includes('TASK-001'), note);
  assert.ok(!show.stdout.includes('TASK-001'), note);
  assert.match(pages.get('SKILL.md'), /without it `task list` shows the spec key and `task show` prints no key/i);
});

test('a server needs its token', async () => {
  const dir = state('claimed');
  const server = await listen('deliver serve', dir, { DELIVER_TOKEN: 'test-only' });
  try {
    const call = token => json('deliver task show TASK-001 --json', dir, { DELIVER_DB: undefined, DELIVER_SERVER: server.url, DELIVER_TOKEN: token });
    assert.deepEqual([call('wrong').body.error.code, call('wrong').status], ['UNAUTHORIZED', 3]);
    assert.equal(call('test-only').body.data.state, 'IN_PROGRESS');
    assert.equal((await fetch(server.url + '/api/v1/health')).status, 200);
  } finally { await server.stop(); }
});
