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
const api = read('crates/novalit-server/src/wire.rs').match(/pub enum ApiCode \{([^}]+)\}/)[1].match(/\w+/g)
  .map(name => name.replace(/(?!^)([A-Z])/g, '_$1').toUpperCase());
const exits = new Map([...read('crates/novalit-server/src/client.rs').match(/fn exit_code[\s\S]*?\n {4}\}/)[0]
  .matchAll(/((?:"\w+"[\s|]*)+)=> (\d)/g)].flatMap(([, names, exit]) => names.match(/\w+/g).map(name => [name, Number(exit)])));
const codes = [...new Set([...api, ...exits.keys()])].sort();
const exitOf = code => exits.get(code) ?? 1;
const http = new Map([...read('crates/novalit-server/src/wire.rs').matchAll(/^\s+(\w+) => \(StatusCode::(\w+), "/gm)]
  .map(([, name, status]) => [name.replace(/(?!^)([A-Z])/g, '_$1').toUpperCase(), { BAD_REQUEST: '400', UNAUTHORIZED: '401', FORBIDDEN: '403',
    NOT_FOUND: '404', CONFLICT: '409', UNPROCESSABLE_ENTITY: '422', INTERNAL_SERVER_ERROR: '500' }[status]]));
const types = read('crates/novalit-store/src/events.rs').match(/const TYPES[^[]*\[&str\] = &\[([\s\S]*?)\]/)[1].match(/[\w.]+/g);

let tools;
before(async () => { [{ tools }] = await mcp(state('project'), [['tools/list', {}]]); });

test('the parsers see the whole surface', () => {
  assert.equal(codes.length, 11);
  assert.equal(http.size, 10);
  assert.equal(types.length, 27);
  assert.equal(tools.length, 20);
  assert.ok([...help.values()].filter(spec => spec.leaf).length >= 35);
});

test('the command checker itself rejects wrong calls', () => {
  const bad = script => commands(script).map(args => mismatch(args));
  assert.deepEqual(commands('X=1 novalit a "b c" \\\n --d # note\nH=$(novalit e | cut -d " " -f 1); echo novalit f'),
    [['a', 'b c', '--d'], ['e']]);
  assert.deepEqual(bad('novalit task show TASK-001 --json && novalit init'), [undefined, undefined]);
  for (const script of ['novalit task shw TASK-001', 'novalit task show', 'novalit task show A B', 'novalit task show TASK-001 --wide',
    'novalit task', 'novalit task create --title x', 'novalit spec create --title x', 'novalit spec create --title x --content a --content-file b', 'novalit attest TASK-001 --status OK', 'novalit export --format']) {
    assert.ok(bad(script)[0], script);
  }
});

test('every novalit command in the skill exists with those flags', () => {
  let count = 0;
  for (const [name, text] of pages) {
    for (const block of blocks(text).filter(block => block.lang === 'sh')) {
      const calls = commands(block.text);
      assert.ok(calls.length || !/\bnovalit /.test(block.text), `${name}:${block.line} was not understood`);
      for (const args of calls) { count++; assert.equal(mismatch(args), undefined, `${name}:${block.line} novalit ${args.join(' ')}`); }
    }
    for (const span of spans(text).filter(span => /^novalit [a-z-]/.test(span) && !/[<[]/.test(span))) {
      for (const args of commands(span)) assert.equal(mismatch(args, true), undefined, `${name}: ${span}`);
    }
    const flags = new Set([...help.values()].flatMap(spec => [...spec.flags.keys()]));
    for (const [flag] of text.replace(/^(novalit listen .+? --) .*$/gm, '$1').matchAll(/(?<![\w-])--[a-z][\w-]*/g)) assert.ok(flags.has(flag), `${name}: ${flag}`);
  }
  assert.ok(count >= 50, 'commands checked: ' + count);
});

test('the CLI reference covers every command, argument and default', () => {
  const documented = sections(page('cli-reference.md'));
  const leaves = [...help].filter(([, spec]) => spec.leaf);
  assert.deepEqual([...documented.keys()].sort(), leaves.map(([path]) => 'novalit ' + path).sort());
  for (const [path, spec] of leaves) {
    const body = documented.get('novalit ' + path);
    const own = [...spec.flags.keys()].filter(flag => !globals.includes(flag) || spec.flags.get(flag) !== help.get('').flags.get(flag));
    const usage = body.match(/^`(novalit [^`]+)`$/m)?.[1];
    assert.ok(usage?.startsWith('novalit ' + path), path + ': usage line');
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
  for (const [name] of source.matchAll(/\bNOVALIT_(?:DB|SERVER|TOKEN|PROJECT|JSON|ACTOR|PUBLIC_HOST)\b/g)) assert.ok(intro.includes(name), name);
});

const X = '0'.repeat(64);
const hash = '"$(cat report.sha256)"';
const submit = `novalit task submit TASK-001 --artifact-uri report.md --artifact-hash ${hash}`;
const attest = `novalit attest TASK-001 --criterion AC-001 --artifact-hash ${hash} --status PASS --light check.log`;
const resolve = 'novalit attention resolve ATN-001 --decision ';
// Specific errors per command: [command, code, state, script]. Codes every command shares are proved below.
const cases = [
  ['project create', 'CONFLICT', 'project', 'novalit project create example --name Again'],
  ['project archive', 'CONFIRM_REQUIRED', 'project', 'novalit project archive example'],
  ['project archive', 'CONFLICT', 'archived', 'novalit project archive example --confirm'],
  ['spec propose','INVALID_TRANSITION','proposed','novalit spec propose SPEC-001 --rev 1'],
  ...['spec revise','spec reject'].flatMap(cmd => [
    [cmd,'CONFIRM_REQUIRED','proposed', 'novalit '+cmd+' SPEC-001 --rev 1 --comment change'],
    [cmd,'INVALID_TRANSITION','draft', 'novalit '+cmd+' SPEC-001 --rev 1 --comment change --confirm'],
  ]),
  ['task ask','INVALID_TRANSITION','asked','novalit task ask TASK-001 --question more'],
  ['task answer','CONFIRM_REQUIRED','asked','novalit task answer TASK-001 --answer yes'],
  ['task answer','INVALID_TRANSITION','planned','novalit task answer TASK-001 --answer yes --confirm'],
  ['spec approve', 'CONFIRM_REQUIRED', 'draft', 'novalit spec approve SPEC-001 --rev 1'],
  ['spec approve', 'INVALID_TRANSITION', 'approved', 'novalit spec approve SPEC-001 --rev 1 --confirm'],
  ['req add', 'INVALID_TRANSITION', 'approved', 'novalit req add SPEC-001 --rev 1 --title a --body b'],
  ['req add', 'INVALID_TRANSITION', 'drift', 'novalit req add SPEC-001 --rev 1 --title a --body b'],
  ['req remove', 'CONFIRM_REQUIRED', 'draft', 'novalit req remove SPEC-001 --rev 1 REQ-001'],
  ['req remove', 'INVALID_TRANSITION', 'approved', 'novalit req remove SPEC-001 --rev 1 REQ-001 --confirm'],
  ['req remove', 'INVALID_TRANSITION', 'drift', 'novalit req remove SPEC-001 --rev 1 REQ-001 --confirm'],
  ['ac add', 'INVALID_TRANSITION', 'drift', 'novalit ac add REQ-001 --kind HUMAN --description x'],
  ['ac add', 'INVALID_TRANSITION', 'approved', 'novalit ac add REQ-001 --kind HUMAN --description x'],
  ['task accept','CONFIRM_REQUIRED','failed','novalit task accept TASK-001 --comment reason'],
  ['task accept','INVALID_TRANSITION','review','novalit task accept TASK-001 --comment reason --confirm'],
  ['task create','SPEC_NOT_APPROVED','draft','novalit task create --spec SPEC-001 --rev 1 --title a --criteria AC-001'],
  ['task submit', 'ARTIFACT_HASH_MISMATCH', 'planned', submit + ' --text-file policy.md'],
  ['task submit','INVALID_TRANSITION','review',submit],
  ['task cancel', 'CONFIRM_REQUIRED', 'planned', 'novalit task cancel TASK-001 --reason r'],
  ['task cancel', 'INVALID_TRANSITION', 'delivered', 'novalit task cancel TASK-001 --reason r --confirm'],
  ['attest', 'ARTIFACT_HASH_MISMATCH', 'submitted', `novalit attest TASK-001 --criterion AC-001 --artifact-hash ${X} --status PASS --light check.log`],
  ['attest', 'INVALID_TRANSITION', 'planned', attest],
  ['attest', 'INVALID_TRANSITION', 'delivered', attest],
  ['attention resolve', 'CONFIRM_REQUIRED', 'review', resolve + 'APPROVE'],
  ['attention resolve', 'CONFLICT', 'revise', resolve + 'APPROVE --confirm'],
  ['attention resolve', 'INVALID_TRANSITION', 'drift', resolve + 'APPROVE --confirm'],
  ['grant verify', 'CONFLICT', 'project', 'novalit grant verify GRT-009'],
  ['listener retry', 'NOT_FOUND', 'project', 'novalit listener retry absent'],
  ['listener forget', 'NOT_FOUND', 'project', 'novalit listener forget absent'],
];
const listed = body => [...new Set((body.match(/^Errors: (.*)$/m)?.[1] ?? '').match(/[A-Z]+(?:_[A-Z]+)+|\bCONFLICT\b/g) ?? [])].sort();

test('the errors listed per command are the ones the binary returns', () => {
  const documented = sections(page('cli-reference.md'));
  for (const [title, body] of documented) {
    const path = title.slice('novalit '.length);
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
  const dir = state('planned');
  const run = (script, env) => { const { status, body } = json(script, dir, env); return [body.error.code, status]; };
  // Port 1 is never served; the other shared codes need no server.
  assert.deepEqual(run('novalit --server http://127.0.0.1:1 task list --json', { NOVALIT_DB: undefined }), ['DAEMON_UNREACHABLE', 7]);
  assert.deepEqual(run('novalit --db report.md doctor --json'), ['INTERNAL_ERROR', 1]);
  assert.deepEqual(run('novalit task show TASK-099 --json'), ['NOT_FOUND', 5]);
  assert.deepEqual(run('novalit task list --limit 201 --json'), ['VALIDATION_ERROR', 2]);
  assert.deepEqual(run('novalit spec create --title a --content b --json --idempotency-key k1 >&2; novalit spec create --title z --content b --json --idempotency-key k1'),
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
const from = { project_list:'project',spec_draft:'project',req_upsert:'draft',req_remove:'draft',criteria_set:'draft',
  spec_propose:'draft', spec_decide:'proposed', task_ask:'planned', task_answer:'asked',
  spec_approve: 'draft', spec_get: 'approved', task_plan: 'approved', task_list: 'planned', task_get: 'planned',
  task_accept:'failed', task_submit_artifact:'planned', attest_submit:'submitted', light_get:'delivered',
  attention_list: 'review', attention_resolve: 'review' };
// Tool errors a CLI case cannot stand for: [tool, code, state, changed arguments].
const refusals = [
  ['req_upsert', 'INVALID_TRANSITION', 'approved', {}],
  ['req_remove', 'CONFIRM_REQUIRED', 'draft', { confirm: false }],
  ['req_remove', 'INVALID_TRANSITION', 'approved', {}],
  ['criteria_set', 'INVALID_TRANSITION', 'approved', {}],
  ['spec_propose','INVALID_TRANSITION','proposed',{}],
  ['spec_decide','CONFIRM_REQUIRED','proposed',{confirm:false}],
  ['spec_decide','INVALID_TRANSITION','draft',{}],
  ['task_ask','INVALID_TRANSITION','asked',{}],
  ['task_answer','CONFIRM_REQUIRED','asked',{confirm:false}],
  ['task_answer','INVALID_TRANSITION','planned',{}],
  ['spec_approve', 'CONFIRM_REQUIRED', 'draft', { confirm: undefined }],
  ['spec_approve', 'INVALID_TRANSITION', 'approved', {}],
  ...['req_upsert', 'req_remove', 'criteria_set'].map(tool => [tool, 'INVALID_TRANSITION', 'drift', {}]),
  ['task_plan', 'SPEC_NOT_APPROVED', 'draft', {}],
  ['task_accept','CONFIRM_REQUIRED','failed',{confirm:false}],
  ['task_accept','INVALID_TRANSITION','review',{}],
  ['task_submit_artifact', 'ARTIFACT_HASH_MISMATCH', 'planned', { artifact_text: 'other' }],
  ['task_submit_artifact', 'INVALID_TRANSITION', 'review', {}],
  ['attest_submit', 'ARTIFACT_HASH_MISMATCH', 'submitted', { artifact_hash: X }],
  ['attest_submit', 'INVALID_TRANSITION', 'planned', {}],
  ['attest_submit', 'INVALID_TRANSITION', 'delivered', {}],
  ['attention_resolve', 'CONFIRM_REQUIRED', 'review', { confirm: undefined }],
  ['attention_resolve', 'CONFLICT', 'revise', {}],
  ['attention_resolve', 'INVALID_TRANSITION', 'drift', {}],
];
test('every MCP example runs, and the errors listed per tool are real', async () => {
  const documented = sections(page('mcp-reference.md'));
  // The documents show a placeholder digest; the state holds this one.
  const example = name => JSON.parse(blocks(documented.get(name)).find(block => block.lang === 'json').text
    .replaceAll('<sha256 of the file>', report));
  assert.deepEqual(Object.keys(from).sort(), [...documented.keys()].sort());
  const call = async (name, args, start) => {
    const dir = state(start);
    if (args.take === '<take from next>') args.take = json('novalit next --actor worker-1 --json', dir).body.data.take;
    return (await mcp(dir, [['tools/call', { name, arguments: args }]]))[0];
  };
  const replaced = await call('spec_draft', { project: 'example', spec_key: 'SPEC-001', content: 'Next' }, 'draft');
  assert.equal(replaced.structuredContent.data.rev, 2);
  assert.equal(json('novalit spec draft-rev SPEC-001 --content Next --json', state('draft')).body.data.rev, 2);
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
  const named = [...new Set(page('mcp-reference.md').match(/novalit:\/\/\{project\}[\w/{}]*/g))];
  assert.deepEqual(named.sort(), [...new Set(real)].filter(uri => uri.includes('{project}')).sort());

  const rows = [...page('mcp-reference.md').matchAll(/^\| `(novalit:[^`]+)` \| (\S+) \|/gm)].map(([, uri, format]) => [uri, format]);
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
  const rows = [...page('events-and-listeners.md').matchAll(/^\| `([a-z]+\.[a-z_]+)` \|/gm)].map(match => match[1]);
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

test('skill teaches the current checks and the limits of actor names', () => {
  assert.match(pages.get('SKILL.md'), /NovaLit believes the result it gets, and anybody can write a name/);
  for (const [name, text] of pages) {
    assert.doesNotMatch(text, /\b(rule_json|borderline_min|BORDERLINE|DETERMINISTIC|claimed_by|depends_on)\b/, name);
  }
});
