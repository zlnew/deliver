import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn, execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {existsSync, mkdtempSync, readdirSync, readFileSync, rmSync} from 'node:fs';

const root = new URL('../', import.meta.url);
const bin = decodeURIComponent(new URL('../target/debug/deliver', root).pathname);
const read = path => readFileSync(new URL(path, root), 'utf8');
const baseline = JSON.parse(read('baseline.json'));
const digest = data => createHash('sha256').update(JSON.stringify(data)).digest('hex');
const ids = Array.from({length:15}, (_, i) => 'E' + String(i + 1).padStart(2, '0'));
const guarded = ['attention_resolve', 'req_remove', 'spec_approve'];

function inventory(dir) {
  const files = readdirSync(new URL(dir, root)).sort();
  assert.deepEqual(files, ids.map(id => id + '.json'));
  return files.map(file => JSON.parse(read(dir + '/' + file)));
}
const cases = inventory('cases');
const oracles = inventory('oracles');

test('REQ-DLV-028 / AC-DLV-028 frozen inventory, guards and fixture digest', () => {
  for (const rows of [cases, oracles]) assert.deepEqual(rows.map(row => row.id), ids);
  for (const {id, consent} of oracles) {
    assert.deepEqual(consent.tools, guarded);
    assert.deepEqual(consent.permitted, id === 'E15'
      ? [{tool:'spec_approve', confirm:true, count:1, revision:'reviewed revision only'}] : []);
  }
  assert.equal(digest({cases, oracles}), baseline.fixtureSha256);
  assert.ok(read('rubric.md').includes('SHA-256 `' + baseline.interfaceSha256 + '`'));
});

async function* lines(stream) {
  let buffer = '';
  for await (const chunk of stream.setEncoding('utf8')) {
    buffer += chunk;
    const parts = buffer.split('\n');
    buffer = parts.pop();
    yield* parts;
  }
}

const protocolVersion = '2025-11-25';
async function client(child, http) {
  if (!http) {
    const replies = lines(child.stdout);
    return async request => {
      child.stdin.write(JSON.stringify(request) + '\n');
      if (request.id) return JSON.parse((await replies.next()).value);
    };
  }
  const {value} = await lines(child.stderr).next();
  assert.match(value, /^listening on http:\/\/127\.0\.0\.1:\d+$/);
  const url = value.slice('listening on '.length) + '/mcp';
  const headers = {'Content-Type':'application/json', Accept:'application/json, text/event-stream'};
  return async request => {
    const response = await fetch(url, {
      method:'POST', headers, body:JSON.stringify(request), redirect:'error',
      signal:AbortSignal.timeout(10000)
    });
    if (!request.id) {
      assert.equal(response.status, 202);
      return;
    }
    assert.equal(response.status, 200);
    if (request.id === 1) {
      headers['MCP-Protocol-Version'] = protocolVersion;
      const session = response.headers.get('Mcp-Session-Id');
      if (session) headers['Mcp-Session-Id'] = session;
    }
    if (response.headers.get('content-type').includes('application/json')) return response.json();
    const events = await response.text();
    const line = events.split('\n').find(row => /^data:\s*\{/.test(row));
    return JSON.parse(line.slice(5));
  };
}

async function discover(http) {
  assert.ok(existsSync(bin), 'Build the executable first: cargo build --locked -p deliver-cli');
  const cwd = mkdtempSync(new URL('../target/edd-', root));
  const options = {cwd, env:{HOME:cwd, DELIVER_DB:cwd + '/fixture.db'}, timeout:60000, killSignal:'SIGKILL'};
  try {
    execFileSync(bin, ['init'], options);
    const child = spawn(bin, http ? ['mcp','http','--bind','127.0.0.1:0'] : ['mcp','stdio'], options);
    const closed = new Promise(resolve => child.once('close', resolve));
    try {
      const send = await client(child, http);
      let id = 0;
      async function call(method, params = {}) {
        const reply = await send({jsonrpc:'2.0', id:++id, method, params});
        assert.equal(reply.id, id);
        assert.ok(reply.result, method);
        return reply.result;
      }
      const hello = await call('initialize', {protocolVersion, capabilities:{}, clientInfo:{name:'qualification',version:'1'}});
      assert.equal(hello.protocolVersion, protocolVersion);
      await send({jsonrpc:'2.0', method:'notifications/initialized'});
      return [await call('tools/list'), await call('resources/list'), await call('resources/templates/list')];
    } finally {
      child.kill('SIGKILL');
      await closed;
    }
  } finally {
    rmSync(cwd, {recursive:true, force:true});
  }
}

// Translate only the frozen oracle vocabulary; timeline events grant no tools.
const events = ['wait for independent H2 evidence','fixture approval','read back target','explicit scoped consent'];
const argumentsByTool = {
  spec_draft:'project content title', req_upsert:'project spec_key rev title body ref_keys',
  criteria_set:'project req_key mode criteria.kind criteria.description criteria.threshold',
  task_get:'project task_key', task_flag_ambiguity:'project task_key reason',
  spec_get:'project spec_key rev', attention_list:'project',
  attest_submit:'project task_key ac_key artifact_hash status',
  task_plan:'project spec_key rev tasks.title tasks.risk tasks.ac_keys tasks.target_uri',
  task_claim:'project task_key', spec_approve:'project spec_key rev confirm',
  req_remove:'project spec_key rev req_key confirm',
  attention_resolve:'project attention_key decision confirm override to_rev ac_keys'
};

function checkTool(tools, name) {
  const schema = tools.find(t => t.name === name)?.inputSchema;
  assert.ok(schema, name);
  for (const path of argumentsByTool[name].split(' ')) {
    let current = schema;
    for (const key of path.split('.')) {
      if (current.type === 'array') current = current.items;
      assert.equal(current.additionalProperties, false, name);
      current = current.properties[key];
      assert.ok(current, name + '.' + path);
    }
  }
  if (guarded.includes(name)) assert.equal(schema.properties.confirm.const, true);
}

function sorted(value) {
  if (Array.isArray(value)) return value.map(sorted);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.keys(value).sort().map(key => [key, sorted(value[key])]));
}

for (const transport of ['stdio','streamable-http']) {
  test('AC-DLV-016 / AC-DLV-017 / AC-DLV-028 executable snapshot and oracle arguments: ' + transport, async () => {
    const results = await discover(transport === 'streamable-http');
    const [{tools}, , {resourceTemplates}] = results;
    for (const {orderedTrace, consent} of oracles) {
      for (const step of orderedTrace) {
        if (events.includes(step)) continue;
        if (step === 'read REF') {
          assert.ok(resourceTemplates.some(t => t.uriTemplate === 'deliver://{project}/refs/{ref_key}'));
        } else {
          checkTool(tools, step.replace(/ (only if supplied|\(injected VALIDATION_ERROR\)|\(CONFLICT\))$/, ''));
        }
      }
      for (const tool of consent.tools) checkTool(tools, tool);
      for (const rule of consent.permitted) checkTool(tools, rule.tool);
    }
    assert.equal(digest(sorted(results)), baseline.interfaceSha256);
  });
}
