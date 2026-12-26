// Every shell example runs against a throwaway database, starting from the state its section describes.
import { createServer } from 'node:http';
import { once } from 'node:events';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { test } from 'node:test';
import { blocks, commands, json, pages, sections, shell, state } from './lib.mjs';

// page -> heading -> starting state. '+' continues in the folder of the block above.
const plan = {
  'SKILL.md': { 'Plan the work': 'project', 'Create tasks after approval': 'approved' },
  'references/worker-flow.md': { '1. Read the task and its spec':'planned','2. Do the work and hash the file':'+','3. Submit':'+','4. Wait for the gate':'+','When a person asks for changes':'revise' },
  'references/evaluator-flow.md': { '1. Read what is pinned': 'submitted', '2. Check that you have the same bytes': '+', '3. Run the check': '+',
    '4. Record the result': '+' },
  'references/human-decisions.md': { 'Read the queue': 'review', 'Approve a spec revision': 'draft', APPROVE: 'review', 'Accept without proof': 'failed',
    REQUEST_REVISION: 'review', REJECT: 'review', REPIN_SPEC: 'drift', CANCEL: 'drift' },
  'references/setup-and-operations.md': { 'First setup': 'blank', 'Check health': 'delivered', 'Run a server': 'serve', 'Use a server': 'server',
    'Back up and restore': 'delivered', 'Upgrade the schema': 'delivered' },
  'references/events-and-listeners.md': { 'Read events': 'delivered', 'Follow events': 'follow', 'Send with curl': 'address', 'Send to ntfy': 'ntfy' },
};
// Examples of the CLI reference: command -> starting state.
const reference = {
  init: 'blank', doctor: 'project', serve: 'serve', 'mcp stdio': 'project', 'mcp http': 'serve',
  'project create': 'blank', 'project list': 'project', 'project show': 'project', 'project archive': 'project',
  'spec create':'project','spec draft-rev':'approved','spec list':'draft',
  'spec propose':'draft', 'spec revise':'proposed', 'spec reject':'proposed', 'task ask':'planned', 'task answer':'asked',
  'spec show': 'approved', 'spec approve': 'draft', 'req add': 'draft', 'req remove': 'draft', 'req list': 'draft', 'ac add': 'draft', 'ac list': 'draft',
  'task create':'approved','task list':'planned','task show':'planned',
  'task accept':'failed','task submit':'planned','task cancel':'planned',
  light: 'delivered', attest: 'submitted', 'attest list': 'delivered', 'attention list': 'review', 'attention show': 'review', 'attention resolve': 'review',
  'grant list': 'delivered', 'grant show': 'delivered', 'grant verify': 'delivered', listen: 'listen', 'listener list': 'away',
  'listener retry': 'away', 'listener forget': 'away', events: 'delivered', export: 'approved',
};

/** Start a listener on a free port of the test range and wait for its address. */
async function listen(script, cwd, env) {
  for (let port = 7500; port < 7600; port++) {
    const line = script.replace(/--bind 127\.0\.0\.1:\d+/, '').trim() + ' --bind 127.0.0.1:' + port;
    const { PATH, ...rest } = process.env;
    const child = spawn('bash', ['-c', 'exec ' + line], { cwd, stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...Object.fromEntries(Object.entries(rest).filter(([name]) => !name.startsWith('NOVALIT_'))),
        PATH: join(process.cwd(), 'target/debug') + ':' + PATH, HOME: cwd, XDG_DATA_HOME: cwd, NOVALIT_DB: join(cwd, 'novalit.db'), ...env } });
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
// Execute the guide verbatim. The two destinations are private loopback receivers.
async function receive(script, dir, type) {
  const server = createServer();
  const body = new Promise(resolve => server.once('request', async (req, res) => {
    let text = '';
    for await (const chunk of req) text += chunk;
    res.end();
    resolve({ method: req.method, type: req.headers['content-type'], text });
  }));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = 'http://127.0.0.1:' + server.address().port + '/example';
  const child = spawn('bash', ['-c', 'exec ' + script.trim()], {
    cwd: dir, stdio: ['ignore', 'ignore', 'pipe'],
    env: { PATH: join(process.cwd(), 'target/debug') + ':' + process.env.PATH, HOME: dir,
      NOVALIT_DB: join(dir, 'novalit.db'), ADDRESS: address, TOPIC: address },
  });
  const stop = once(child, 'exit');
  let timer;
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => reject(Error('listener did not deliver')), 10000);
  });
  try {
    const [line] = await Promise.race([once(child.stderr, 'data'), deadline]);
    assert.match(String(line), /Listening as/);
    assert.equal(shell('novalit spec create --title Test --content Event', dir).status, 0);
    const message = await Promise.race([body, deadline]);
    assert.equal(message.method, 'POST');
    assert.equal(message.type, type);
    assert.equal(JSON.parse(message.text).type, 'spec.drafted');
  } finally {
    clearTimeout(timer);
    child.kill();
    server.close();
    await stop;
  }
}


async function run(script, start, dir, label) {
  if (start === 'address' || start === 'ntfy') return receive(script, dir, start === 'address' ? 'application/json' : 'text/plain');
  if (start === 'listen') {
    const result = shell('timeout 1 ' + script.trim(), dir);
    assert.equal(result.status, 124);
    assert.match(result.stderr, /Listening as phone/);
    return;
  }
  if (start === 'serve') {
    const server = await listen(script.trim().replaceAll(/\\\n/g, ' '), dir, { NOVALIT_TOKEN: 'test-only' });
    await server.stop();
    return;
  }
  if (start === 'follow') { // never ends by itself: it must still be running and have printed something
    const result = shell(script.trim().replaceAll(/\\\n/g, ' ').replace(/^novalit/, 'timeout 1 novalit'), dir);
    assert.equal(result.status, 124, label + result.stderr);
    assert.ok(result.stdout.trim(), label);
    return;
  }
  let server, env = {};
  if (start === 'server') {
    server = await listen('novalit serve', dir, { NOVALIT_TOKEN: 'test-only' });
    script = script.replaceAll(/http:\/\/127\.0\.0\.1:74\d\d/g, server.url);
    env = { NOVALIT_DB: undefined, NOVALIT_TOKEN: 'test-only' };
  }
  if (script.includes('$TAKE')) env.TAKE = json('novalit next --actor worker-1 --json', dir).body.data.take;
  const result = shell(script, dir, env);
  await server?.stop();
  assert.equal(result.status, 0, `${label}\n${script}\n${result.stdout}${result.stderr}`);
}
const folder = start => state({ listen: 'project', address: 'project', ntfy: 'project', serve: 'project', follow: 'delivered', server: 'planned' }[start] ?? start);

// Only the backup example needs a program that is not part of NovaLit or the shell.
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
  assert.deepEqual([...documented.keys()].map(title => title.slice('novalit '.length)).sort(), Object.keys(reference).sort());
  for (const [title, body] of documented) {
    const start = reference[title.slice('novalit '.length)];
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
  const open = { HUMAN_CRITERION:['review',''],
    SPEC_DRIFT: ["drift",""],
  };
  const flags = { approve: 'APPROVE', revise: 'REQUEST_REVISION --comment changes', reject: 'REJECT', cancel: 'CANCEL',
    repin: 'REPIN_SPEC --to-rev 2 --criteria AC-003' };
  const rows = [...pages.get('references/human-decisions.md').matchAll(/^\| `([A-Z_]+)` \|.*\| ([^|]+) \|$/gm)];
  assert.deepEqual(rows.map(row => row[1]).sort(), Object.keys(open).sort());
  for (const [, reason, cell] of rows) {
    const [from, script] = open[reason];
    for (const [word, decision] of Object.entries(flags)) {
      const dir = state(from);
      assert.equal(shell(script, dir).status, 0, reason);
      assert.ok(json('novalit attention show ATN-001 --json', dir).body.data.reasons.some(item => item.code === reason), reason);
      const allowed = json(`novalit attention resolve ATN-001 --decision ${decision} --confirm --json`, dir).body.ok;
      assert.equal(new RegExp(word, 'i').test(cell), allowed, `${reason}: ${word}`);
    }
  }
});

// Statements an agent relies on that no single example proves.
test('the gate behaves as the skill says', () => {
  for (const [from, expected] of [['planned','OPEN'],['submitted','OPEN'],['failed','OPEN'],['delivered','DELIVERED'],['review','NEEDS_ATTENTION'],['revise','OPEN'],['drift','NEEDS_ATTENTION']]) {
    const dir = state(from);
    const task = json('novalit task show TASK-001 --json',dir).body.data;
    assert.equal(task.state,expected,from);
    assert.equal(task.needs_new_work,from==='revise');
    if(from==='failed') assert.equal(task.checks[0].status,'FAILED');
    if(from==='delivered') assert.equal(task.checks[0].status,'PASSED');
  }
});

test('human lists show task keys and checks', () => {
  const dir = state('planned');
  const list = shell('novalit task list', dir), show = shell('novalit task show TASK-001', dir);
  assert.deepEqual([list.status, show.status], [0, 0]);
  assert.match(list.stdout, /TASK-001 OPEN Write the report/);
  assert.match(show.stdout, /task_key: TASK-001\nstate: OPEN\nAC-001 MISSING Unit tests pass/);
  assert.match(pages.get('SKILL.md'), /Read `checks` in `task show`/);
  assert.match(shell('novalit req list SPEC-001', dir).stdout, /REQ-001 no proof yet Refund window/);
  assert.match(shell('novalit ac list --spec SPEC-001', dir).stdout, /AC-002 no proof yet The text reads well/);
});

test('a server needs its token', async () => {
  const dir = state('planned');
  const server = await listen('novalit serve', dir, { NOVALIT_TOKEN: 'test-only' });
  try {
    const call = token => json('novalit task show TASK-001 --json', dir, { NOVALIT_DB: undefined, NOVALIT_SERVER: server.url, NOVALIT_TOKEN: token });
    assert.deepEqual([call('wrong').body.error.code, call('wrong').status], ['UNAUTHORIZED', 3]);
    assert.equal(call('test-only').body.data.state, 'OPEN');
    assert.equal((await fetch(server.url + '/api/v1/health')).status, 200);
  } finally { await server.stop(); }
});
