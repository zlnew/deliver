// Every fact in the skill is compared with the built binary or the source it was built from.
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { before, test } from 'node:test';
import { blocks, commands, globals, help, json, mcp, mismatch, pages, prose, read, sections, sha, spans, state } from './lib.mjs';

const page = name => { const text = pages.get('references/' + name); assert.ok(text, name + ' is missing'); return text; };
const source = readdirSync('crates', { recursive: true }).map(String)
  .filter(path => /^[\w-]+[\\/](src|migrations)[\\/].*\.(rs|sql)$/.test(path)).map(path => read(join('crates', path))).join('\n');
const pascal = name => name.toLowerCase().replace(/(?:^|_)([a-z])/g, (_, c) => c.toUpperCase());

// Codes and exit numbers as the source states them.
const api = read('crates/deliver-server/src/wire.rs').match(/pub enum ApiCode \{([^}]+)\}/)[1].match(/\w+/g)
  .map(name => name.replace(/(?!^)([A-Z])/g, '_$1').toUpperCase());
const exits = new Map([...read('crates/deliver-server/src/client.rs').match(/fn exit_code[\s\S]*?\n {4}\}/)[0]
  .matchAll(/((?:"\w+"[\s|]*)+)=> (\d)/g)].flatMap(([, names, exit]) => names.match(/\w+/g).map(name => [name, Number(exit)])));
const codes = [...new Set([...api, ...exits.keys()])].sort();
const exitOf = code => exits.get(code) ?? 1;
const http = new Map([...read('crates/deliver-server/src/wire.rs').matchAll(/^\s+(\w+) => \(StatusCode::(\w+), "/gm)]
  .map(([, name, status]) => [name.replace(/(?!^)([A-Z])/g, '_$1').toUpperCase(), { BAD_REQUEST: '400', UNAUTHORIZED: '401', FORBIDDEN: '403',
    NOT_FOUND: '404', CONFLICT: '409', UNPROCESSABLE_ENTITY: '422', INTERNAL_SERVER_ERROR: '500' }[status]]));
const types = read('crates/deliver-store/src/events.rs').match(/const TYPES[^[]*\[&str\] = &\[([\s\S]*?)\]/)[1].match(/[\w.]+/g);

let tools;
before(async () => { [{ tools }] = await mcp(state('project'), [['tools/list', {}]]); });

test('the parsers see the whole surface', () => {
  assert.equal(codes.length, 15);
  assert.equal(http.size, 14);
  assert.equal(types.length, 30);
  assert.equal(tools.length, 24);
  assert.ok([...help.values()].filter(spec => spec.leaf).length >= 45);
});

test('the command checker itself rejects wrong calls', () => {
  const bad = script => commands(script).map(args => mismatch(args));
  assert.deepEqual(commands('X=1 deliver a "b c" \\\n --d # note\nH=$(deliver e | cut -d " " -f 1); echo deliver f'),
    [['a', 'b c', '--d'], ['e']]);
  assert.deepEqual(bad('deliver task show TASK-001 --json && deliver init'), [undefined, undefined]);
  for (const script of ['deliver task shw TASK-001', 'deliver task show', 'deliver task show A B', 'deliver task show TASK-001 --wide',
    'deliver task', 'deliver task create --title x', 'deliver spec create --title x', 'deliver spec create --title x --content a --content-file b', 'deliver attest TASK-001 --status OK', 'deliver export --format']) {
    assert.ok(bad(script)[0], script);
  }
});

test('every deliver command in the skill exists with those flags', () => {
  let count = 0;
  for (const [name, text] of pages) {
    for (const block of blocks(text).filter(block => block.lang === 'sh')) {
      const calls = commands(block.text);
      assert.ok(calls.length || !/\bdeliver /.test(block.text), `${name}:${block.line} was not understood`);
      for (const args of calls) { count++; assert.equal(mismatch(args), undefined, `${name}:${block.line} deliver ${args.join(' ')}`); }
    }
    for (const span of spans(text).filter(span => /^deliver [a-z-]/.test(span) && !/[<[]/.test(span))) {
      for (const args of commands(span)) assert.equal(mismatch(args, true), undefined, `${name}: ${span}`);
    }
    const flags = new Set([...help.values()].flatMap(spec => [...spec.flags.keys()]));
    for (const [flag] of text.matchAll(/(?<![\w-])--[a-z][\w-]*/g)) assert.ok(flags.has(flag), `${name}: ${flag}`);
  }
  assert.ok(count >= 80, 'commands checked: ' + count);
});

test('the CLI reference covers every command, argument and default', () => {
  const documented = sections(page('cli-reference.md'));
  const leaves = [...help].filter(([, spec]) => spec.leaf);
  assert.deepEqual([...documented.keys()].sort(), leaves.map(([path]) => 'deliver ' + path).sort());
  for (const [path, spec] of leaves) {
    const body = documented.get('deliver ' + path);
    const own = [...spec.flags.keys()].filter(flag => !globals.includes(flag) || spec.flags.get(flag) !== help.get('').flags.get(flag));
    const usage = body.match(/^`(deliver [^`]+)`$/m)?.[1];
    assert.ok(usage?.startsWith('deliver ' + path), path + ': usage line');
    const named = usage.match(/--[a-z][\w-]*/g) ?? [];
    assert.deepEqual([...named].sort(), own.sort(), path);
    // Optional flags stand in square brackets, required ones do not.
    const bare = usage.replace(/\[[^\]]*\]/g, '').match(/--[a-z][\w-]*/g) ?? [];
    for (const flag of spec.required) assert.ok(bare.includes(flag), `${path}: ${flag} is required`);
    const examples = blocks(body).filter(block => block.lang === 'sh');
    assert.equal(examples.length, 1, path + ': one example');
    assert.ok(commands(examples[0].text).some(args => args.join(' ').startsWith(path)), path + ': example calls it');
  }
  const intro = page('cli-reference.md').split('\n### ')[0];
  for (const flag of globals) assert.ok(intro.includes('`' + flag), 'global ' + flag);
  for (const [name] of source.matchAll(/\bDELIVER_(?:DB|SERVER|TOKEN|PROJECT|JSON|ACTOR|PUBLIC_HOST)\b/g)) assert.ok(intro.includes(name), name);
});

const X = '0'.repeat(64);
const hash = '"$(cat report.sha256)"';
const submit = `deliver task submit TASK-001 --artifact-uri report.md --artifact-hash ${hash}`;
const attest = `deliver attest TASK-001 --criterion AC-001 --artifact-hash ${hash} --status PASS`;
const resolve = 'deliver attention resolve ATN-001 --decision ';
// Specific errors per command: [command, code, state, script]. Codes every command shares are proved below.
const cases = [
  ['project create', 'CONFLICT', 'project', 'deliver project create example --name Again'],
  ['project archive', 'CONFIRM_REQUIRED', 'project', 'deliver project archive example'],
  ['project archive', 'CONFLICT', 'archived', 'deliver project archive example --confirm'],
  ['ref add', 'ARTIFACT_HASH_MISMATCH', 'project', `deliver ref add --title Policy --version v1 --file policy.md --sha256 ${X}`],
  ['spec draft-rev', 'CONFLICT', 'draft', 'deliver spec draft-rev SPEC-001 --content x'],
  ['spec approve', 'CONFIRM_REQUIRED', 'draft', 'deliver spec approve SPEC-001 --rev 1'],
  ['spec approve', 'INVALID_TRANSITION', 'approved', 'deliver spec approve SPEC-001 --rev 1 --confirm'],
  ['req add', 'INVALID_TRANSITION', 'approved', 'deliver req add SPEC-001 --rev 1 --title a --body b'],
  ['req add', 'INVALID_TRANSITION', 'drift', 'deliver req add SPEC-001 --rev 1 --title a --body b'],
  ['req remove', 'CONFIRM_REQUIRED', 'draft', 'deliver req remove SPEC-001 --rev 1 REQ-001'],
  ['req remove', 'INVALID_TRANSITION', 'approved', 'deliver req remove SPEC-001 --rev 1 REQ-001 --confirm'],
  ['req remove', 'INVALID_TRANSITION', 'drift', 'deliver req remove SPEC-001 --rev 1 REQ-001 --confirm'],
  ['ac add', 'INVALID_TRANSITION', 'drift', 'deliver ac add REQ-001 --kind HUMAN --description x'],
  ['ac add', 'INVALID_TRANSITION', 'approved', 'deliver ac add REQ-001 --kind HUMAN --description x'],
  ['task create', 'SPEC_NOT_APPROVED', 'draft', 'deliver task create --spec SPEC-001 --rev 1 --title a --risk low --criteria AC-001'],
  ['task ready', 'DEPENDENCY_UNMET', 'chain', 'deliver task ready TASK-002'],
  ['task ready', 'INVALID_TRANSITION', 'ready', 'deliver task ready TASK-001'],
  ['task claim', 'CONFLICT', 'claimed', 'deliver task claim TASK-001 --agent worker-2'],
  ['task claim', 'INVALID_TRANSITION', 'ready', 'deliver task claim TASK-001'],
  ['task submit', 'ARTIFACT_HASH_MISMATCH', 'claimed', submit + ' --text-file policy.md'],
  ['task submit', 'INVALID_TRANSITION', 'review', submit],
  ['task flag-ambiguity', 'INVALID_TRANSITION', 'dispatched', 'deliver task flag-ambiguity TASK-001 --reason r'],
  ['task evaluate', 'INVALID_TRANSITION', 'claimed', 'deliver task evaluate TASK-001'],
  ['task evaluate', 'INVALID_TRANSITION', 'delivered', 'deliver task evaluate TASK-001'],
  ['task cancel', 'CONFIRM_REQUIRED', 'claimed', 'deliver task cancel TASK-001 --reason r'],
  ['task cancel', 'INVALID_TRANSITION', 'delivered', 'deliver task cancel TASK-001 --reason r --confirm'],
  ['attest', 'ARTIFACT_HASH_MISMATCH', 'submitted', `deliver attest TASK-001 --criterion AC-001 --artifact-hash ${X} --status PASS`],
  ['attest', 'INVALID_TRANSITION', 'claimed', attest],
  ['attest', 'INVALID_TRANSITION', 'delivered', attest],
  ['attention resolve', 'CONFIRM_REQUIRED', 'review', resolve + 'APPROVE'],
  ['attention resolve', 'CONFLICT', 'revise', resolve + 'APPROVE --confirm'],
  ['attention resolve', 'INVALID_TRANSITION', 'failed', resolve + 'APPROVE --confirm'],
  ['grant verify', 'CONFLICT', 'project', 'deliver grant verify GRT-009'],
  ['webhook remove', 'CONFIRM_REQUIRED', 'hook', 'deliver webhook remove WH-001'],
];
const listed = body => [...new Set((body.match(/^Errors: (.*)$/m)?.[1] ?? '').match(/[A-Z]+(?:_[A-Z]+)+|\bCONFLICT\b/g) ?? [])].sort();

test('the errors listed per command are the ones the binary returns', () => {
  const documented = sections(page('cli-reference.md'));
  for (const [title, body] of documented) {
    const path = title.slice('deliver '.length);
    const mine = cases.filter(([command]) => command === path);
    assert.deepEqual(listed(body), [...new Set(mine.map(([, code]) => code))].sort(), path);
  }
  for (const [path, code, from, script] of cases) {
    const { status, body } = json(script + ' --json', state(from));
    assert.deepEqual([body.error?.code, status], [code, exitOf(code)], path + ' ' + code);
  }
});

test('troubleshooting explains every error code with its real exit and HTTP number', () => {
  const documented = sections(page('troubleshooting.md'));
  assert.deepEqual([...documented.keys()].sort(), codes);
  for (const [code, body] of documented) {
    assert.match(body, new RegExp(`^Exit ${exitOf(code)}\\b`, 'm'), code);
    if (http.has(code)) assert.match(body, new RegExp(`HTTP ${http.get(code)}\\b`), code);
    assert.match(body, /^Do: /m, code);
  }
  const dir = state('claimed');
  const run = (script, env) => { const { status, body } = json(script, dir, env); return [body.error.code, status]; };
  // Port 1 is never served; the other shared codes need no server.
  assert.deepEqual(run('deliver --server http://127.0.0.1:1 task list --json', { DELIVER_DB: undefined }), ['DAEMON_UNREACHABLE', 7]);
  assert.deepEqual(run('deliver --db report.md doctor --json'), ['INTERNAL_ERROR', 1]);
  assert.deepEqual(run('deliver task show TASK-099 --json'), ['NOT_FOUND', 5]);
  assert.deepEqual(run('deliver task list --limit 201 --json'), ['VALIDATION_ERROR', 2]);
  assert.deepEqual(run('deliver spec create --title a --content b --json --idempotency-key k1 >&2; deliver spec create --title z --content b --json --idempotency-key k1'),
    ['IDEMPOTENCY_CONFLICT', 6]);
});

const props = tool => Object.keys(tool.inputSchema.properties);
test('the MCP reference covers every tool and argument', () => {
  const documented = sections(page('mcp-reference.md'));
  assert.deepEqual([...documented.keys()].sort(), tools.map(tool => tool.name).sort());
  const shared = new Set(['actor', 'idempotency_key']);
  for (const tool of tools) {
    const body = documented.get(tool.name);
    const line = label => (body.match(new RegExp(`^${label}: (.*)$`, 'm'))?.[1].match(/`(\w+)`/g) ?? []).map(name => name.slice(1, -1)).sort();
    const required = [...tool.inputSchema.required ?? []].sort();
    assert.deepEqual(line('Required'), required, tool.name);
    assert.deepEqual(line('Optional'), props(tool).filter(name => !required.includes(name) && !shared.has(name)).sort(), tool.name);
    // Nested items (criteria, tasks) must be described too.
    for (const value of Object.values(tool.inputSchema.properties)) {
      for (const name of Object.keys(value.items?.properties ?? {})) assert.ok(body.includes('`' + name + '`'), `${tool.name}: ${name}`);
    }
    const writes = props(tool).includes('actor');
    assert.equal(/\bRead only\b/.test(body), !writes, tool.name + ': reads and writes');
    const examples = blocks(body).filter(block => block.lang === 'json');
    assert.equal(examples.length, 1, tool.name);
    const args = JSON.parse(examples[0].text);
    for (const name of Object.keys(args)) assert.ok(props(tool).includes(name), `${tool.name}: ${name}`);
    for (const name of required) assert.ok(name in args, `${tool.name}: ${name}`);
  }
});

const report = sha('Report\n');
const from = { step_next: 'available', step_beat: 'available', step_done: 'available', project_list: 'project', flow_get: 'flow', flow_set: 'project', ref_upsert: 'project', spec_draft: 'project', req_upsert: 'draft', req_remove: 'draft', criteria_set: 'draft',
  spec_approve: 'draft', spec_get: 'approved', task_plan: 'approved', task_list: 'claimed', task_get: 'claimed', task_dispatch: 'ready',
  task_claim: 'dispatched', task_submit_artifact: 'claimed', task_flag_ambiguity: 'claimed', attest_submit: 'submitted', task_evaluate: 'human',
  attention_list: 'review', attention_resolve: 'review' };
// Tool errors a CLI case cannot stand for: [tool, code, state, changed arguments].
const refusals = [
  ['ref_upsert', 'VALIDATION_ERROR', 'project', { uri: null }],
  ['spec_draft', 'CONFLICT', 'draft', { title: undefined, spec_key: 'SPEC-001' }],
  ['req_upsert', 'INVALID_TRANSITION', 'approved', {}],
  ['req_remove', 'CONFIRM_REQUIRED', 'draft', { confirm: false }],
  ['req_remove', 'INVALID_TRANSITION', 'approved', {}],
  ['criteria_set', 'INVALID_TRANSITION', 'approved', {}],
  ['spec_approve', 'CONFIRM_REQUIRED', 'draft', { confirm: undefined }],
  ['spec_approve', 'INVALID_TRANSITION', 'approved', {}],
  ...['req_upsert', 'req_remove', 'criteria_set'].map(tool => [tool, 'INVALID_TRANSITION', 'drift', {}]),
  ['task_plan', 'SPEC_NOT_APPROVED', 'draft', {}],
  ['task_claim', 'CONFLICT', 'claimed', {}],
  ['task_claim', 'INVALID_TRANSITION', 'ready', {}],
  ['task_submit_artifact', 'ARTIFACT_HASH_MISMATCH', 'claimed', { artifact_text: 'other' }],
  ['task_submit_artifact', 'INVALID_TRANSITION', 'review', {}],
  ['task_flag_ambiguity', 'INVALID_TRANSITION', 'dispatched', {}],
  ['attest_submit', 'ARTIFACT_HASH_MISMATCH', 'submitted', { artifact_hash: X }],
  ['attest_submit', 'INVALID_TRANSITION', 'claimed', {}],
  ['task_evaluate', 'INVALID_TRANSITION', 'claimed', {}],
  ['attest_submit', 'INVALID_TRANSITION', 'delivered', {}],
  ['task_evaluate', 'INVALID_TRANSITION', 'delivered', {}],
  ['attention_resolve', 'CONFIRM_REQUIRED', 'review', { confirm: undefined }],
  ['attention_resolve', 'CONFLICT', 'revise', {}],
  ['attention_resolve', 'INVALID_TRANSITION', 'failed', {}],
];
test('every MCP example runs, and the errors listed per tool are real', async () => {
  const documented = sections(page('mcp-reference.md'));
  // The documents show a placeholder digest; the state holds this one.
  const example = name => JSON.parse(blocks(documented.get(name)).find(block => block.lang === 'json').text
    .replaceAll('<sha256 of the file>', report));
  assert.deepEqual(Object.keys(from).sort(), [...documented.keys()].sort());
  const call = async (name, args, start) => {
    const dir = state(start);
    if (args.take === '<take from next>') args.take = json('deliver next --actor worker-1 --json', dir).body.data.take;
    return (await mcp(dir, [['tools/call', { name, arguments: args }]]))[0];
  };
  await Promise.all([...documented].map(async ([name, body]) => {
    const result = await call(name, example(name), from[name]);
    assert.equal(result.isError, false, name + ': ' + result.content?.[0].text);
    const mine = refusals.filter(([tool, code]) => tool === name && code !== 'VALIDATION_ERROR').map(([, code]) => code);
    assert.deepEqual(listed(body), [...new Set(mine)].sort(), name);
  }));
  await Promise.all(refusals.map(async ([name, code, start, change]) => {
    const result = await call(name, { ...example(name), ...change }, start);
    assert.equal(result.isError, true, name + ' ' + code);
    assert.equal(result.structuredContent.error.code, code, name);
  }));
});

test('the documented MCP resources are the real ones and can be read', async () => {
  const [templates, resources] = await mcp(state('delivered'), [['resources/templates/list', {}], ['resources/list', {}]]);
  const real = [...templates.resourceTemplates.map(item => item.uriTemplate), ...resources.resources.map(item => item.uri)];
  const named = [...new Set(page('mcp-reference.md').match(/deliver:\/\/\{project\}[\w/{}]*/g))];
  assert.deepEqual(named.sort(), [...new Set(real)].filter(uri => uri.includes('{project}')).sort());

  const rows = [...page('mcp-reference.md').matchAll(/^\| `(deliver:[^`]+)` \| (\S+) \|/gm)].map(([, uri, format]) => [uri, format]);
  assert.deepEqual(rows.map(([uri]) => uri).sort(), named, 'one table row per address');
  const keys = { project: 'example', ref_key: 'REF-001', spec_key: 'SPEC-001', task_key: 'TASK-001', grant_key: 'GRT-001' };
  const uris = rows.map(([uri]) => uri.replace(/\{(\w+)\}/g, (_, name) => keys[name]));
  const answers = await mcp(state('delivered'), uris.map(uri => ['resources/read', { uri }]));
  for (const [i, answer] of answers.entries()) {
    const [content] = answer.contents ?? assert.fail(uris[i] + ': ' + JSON.stringify(answer));
    assert.equal(content.mimeType, { JSON: 'application/json', Markdown: 'text/markdown' }[rows[i][1]], uris[i]);
    if (rows[i][1] === 'JSON') assert.equal(JSON.parse(content.text).ok, true, uris[i]);
    else assert.match(content.text, /^# .+\n\n~~~json\n\{[\s\S]*\n\}\n~~~\n\n/, uris[i]);
  }
});

test('the MCP page gives the real number of tools', () => {
  assert.equal(Number(page('mcp-reference.md').match(/Only the (\d+) tools/)?.[1]), tools.length);
});

test('the event table lists exactly the real event types', () => {
  const rows = [...page('events-and-webhooks.md').matchAll(/^\| `([a-z]+\.[a-z_]+)` \|/gm)].map(match => match[1]);
  assert.deepEqual(rows.sort(), [...types].sort());
});

test('every other name in the skill exists in the source', () => {
  const words = new Set([...tools.map(tool => tool.name), ...tools.flatMap(props)]);
  for (const [name, text] of pages) {
    // `env:NAME` is a variable the user chooses.
    for (const [word] of prose(text).replace(/\benv:\w+/g, '').matchAll(/\b[A-Z]{2,}(?:_[A-Z]+)+\b/g)) {
      assert.ok(new RegExp(`\\b(${word}|${pascal(word)})\\b`).test(source), `${name}: ${word}`);
    }
    for (const span of spans(text)) {
      if (/^[a-z]+(_[a-z]+)+$/.test(span)) assert.ok(words.has(span) || new RegExp(`\\b${span}\\b`).test(source), `${name}: ${span}`);
      const [entity] = span.split('.');
      if (/^[a-z]+\.[a-z_]+$/.test(span) && types.some(type => type.startsWith(entity + '.'))) assert.ok(types.includes(span), `${name}: ${span}`);
      if (/^(data|error|meta)\.[\w.[\]]+$/.test(span)) {
        for (const key of span.split(/[.[\]]+/).slice(1).filter(Boolean)) assert.ok(new RegExp(`\\b${key}\\b`).test(source), `${name}: ${span}`);
      }
    }
  }
});
