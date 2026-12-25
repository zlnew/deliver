// Shared helpers. Run from the repository root after `cargo build --locked -p deliver-cli`.
import { spawn, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { delimiter, join, resolve } from 'node:path';

export const skill = 'skills/deliver';
export const read = path => readFileSync(path, 'utf8').replaceAll('\r\n', '\n');
export const sha = text => createHash('sha256').update(text).digest('hex');
const bin = resolve('target/debug');
const exe = join(bin, process.platform === 'win32' ? 'deliver.exe' : 'deliver');
if (!existsSync(exe)) throw Error('Build first: cargo build --locked -p deliver-cli');

export const references = existsSync(join(skill, 'references'))
  ? readdirSync(join(skill, 'references')).filter(name => name.endsWith('.md')).sort() : [];
/** Installed text: file name relative to the skill folder -> markdown. */
export const pages = new Map([['SKILL.md', join(skill, 'SKILL.md')],
  ...references.map(name => ['references/' + name, join(skill, 'references', name)])]
  .filter(([, path]) => existsSync(path)).map(([name, path]) => [name, read(path)]));

/** Fenced blocks with the nearest heading above them. */
export function blocks(markdown) {
  const found = [];
  let heading = '', open;
  markdown.split('\n').forEach((line, i) => {
    if (open) {
      if (line.trim() === '```') { found.push(open); open = undefined; } else open.text += line + '\n';
    } else if (line.startsWith('```')) open = { lang: line.slice(3).trim(), heading, line: i + 1, text: '' };
    else if (/^#{1,4} /.test(line)) heading = line.replace(/^#+ /, '').replaceAll('`', '');
  });
  if (open) throw Error('unclosed code block at line ' + open.line);
  return found;
}
export const prose = markdown => markdown.replace(/^```[\s\S]*?^```$/gm, '');
export const spans = markdown => [...prose(markdown).matchAll(/`([^`\n]+)`/g)].map(match => match[1]);
/** `### name` sections of a reference page. */
export function sections(markdown) {
  return new Map(markdown.split(/^### /m).slice(1).map(part => {
    const [title, ...body] = part.split('\n');
    return [title.replaceAll('`', '').trim(), body.join('\n').split(/^## /m)[0]];
  }));
}

/** Every `deliver` call in a shell block, as argument arrays. Handles quotes, continuations and assignments. */
export function commands(script) {
  const calls = [];
  let words = [], word, quote;
  const endWord = () => { if (word !== undefined) words.push(word); word = undefined; };
  const endCall = () => {
    endWord();
    while (/^\w+=/.test(words[0] ?? '')) words.shift();
    if (words[0] === 'deliver') calls.push(words.slice(1));
    words = [];
  };
  const text = script.replace(/\\\n/g, ' ');
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quote) { if (c === quote) quote = undefined; else word += c; }
    else if (c === '"' || c === "'") { quote = c; word ??= ''; }
    else if (c === '#' && word === undefined) { while (i + 1 < text.length && text[i + 1] !== '\n') i++; }
    else if (c === '$' && text[i + 1] === '(') {
      let depth = 0, j = i + 1;
      do { if (text[j] === '(') depth++; if (text[j] === ')') depth--; j++; } while (depth && j < text.length);
      calls.push(...commands(text.slice(i + 2, j - 1)));
      word = (word ?? '') + '$()';
      i = j - 1;
    }
    else if (/[\n;|&<>]/.test(c)) endCall();
    else if (/\s/.test(c)) endWord();
    else word = (word ?? '') + c;
  }
  endCall();
  return calls;
}

// ---- the real binary ----

function clean(cwd, extra) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('DELIVER_')));
  // HOME too: a missing DELIVER_DB must never reach a real database.
  return { ...env, HOME: cwd, XDG_DATA_HOME: cwd, PATH: bin + delimiter + env.PATH,
    DELIVER_DB: join(cwd, 'deliver.db'), DELIVER_PROJECT: 'example', ...extra };
}
export function shell(script, cwd, env = {}) {
  const result = spawnSync('bash', ['-euo', 'pipefail', '-c', script],
    { cwd, env: clean(cwd, env), encoding: 'utf8', timeout: 20_000, input: '' });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}
export function json(script, cwd, env) {
  const result = shell(script, cwd, env);
  try { return { ...result, body: JSON.parse(result.stdout) }; }
  catch { throw Error(script + '\n' + result.stdout + result.stderr); }
}

/** Parsed `--help`: Map('task claim' -> {leaf, flags, required, min, max, values}). */
export const help = (() => {
  const all = new Map();
  const walk = path => {
    // `mcp stdio --help` keeps stdout for the protocol and prints on stderr.
    const run = spawnSync(exe, [...path, '--help'], { encoding: 'utf8' });
    const text = run.stdout || run.stderr;
    const usage = text.match(/^Usage: (.*)$/m)[1];
    const children = [...(text.match(/^Commands:\n([\s\S]*?)\n\n/m)?.[1] ?? '').matchAll(/^ {2}(\w[\w-]*)/gm)]
      .map(match => match[1]).filter(name => name !== 'help');
    const flags = new Map(), values = new Map();
    for (const [, short, name, value, rest] of text.matchAll(/^ {2,6}(?:(-\w), )?--([\w-]+)(?: <([^>]+)>)?(.*)$/gm)) {
      flags.set('--' + name, Boolean(value));
      if (short) flags.set(short, Boolean(value));
      const possible = rest.match(/\[possible values: ([^\]]+)\]/);
      if (possible) values.set('--' + name, possible[1].split(', '));
    }
    // clap writes "exactly one of" as <--a <X>|--b <Y>>.
    const oneOf = [...(usage.match(/<(--[\w-]+ <[^>]+>(?:\|--[\w-]+ <[^>]+>)+)>/)?.[1] ?? '').matchAll(/--[\w-]+/g)].map(String);
    const positional = usage.replace(/<--.*?>>/g, '').replace(/--[\w-]+ <[^>]+>/g, '');
    all.set(path.join(' '), {
      leaf: !children.length || path.join(' ') === 'attest', flags, values, oneOf,
      required: [...usage.matchAll(/ (--[\w-]+) </g)].map(match => match[1]),
      min: [...positional.matchAll(/<(?!COMMAND)[^>]+>/g)].length,
      max: /\.\.\./.test(positional) ? Infinity : [...positional.matchAll(/<(?!COMMAND)[^>]+>|\[(?!OPTIONS|COMMAND)[^\]]+\]/g)].length,
    });
    for (const child of children) walk([...path, child]);
  };
  walk([]);
  return all;
})();
export const globals = [...help.get('').flags.keys()];

/** Why a call does not match the binary, or undefined. `partial` skips the required-argument checks. */
export function mismatch(args, partial = false) {
  const path = [], rest = [];
  let spec = help.get('');
  const flags = [];
  for (let i = 0; i < args.length; i++) {
    const [name, inline] = args[i].split(/=(.*)/s);
    if (args[i].startsWith('-') && args[i] !== '-') {
      flags.push(name);
      if (!spec.flags.has(name)) return `${name} is not a flag of "deliver ${path.join(' ')}"`;
      if (spec.flags.get(name)) {
        const value = inline ?? args[++i];
        if (value === undefined && !partial) return name + ' needs a value';
        const allowed = spec.values.get(name);
        if (allowed && value && !allowed.includes(value)) return `${name} ${value}: use ${allowed}`;
      }
    } else if (help.has([...path, args[i]].join(' ').trim()) && !rest.length) {
      path.push(args[i]);
      spec = help.get(path.join(' '));
    } else rest.push(args[i]);
  }
  if (!spec.leaf && rest.length) return `"${rest[0]}" is not a subcommand of "deliver ${path.join(' ')}"`;
  if (partial) return rest.length > spec.max ? 'too many arguments' : undefined;
  if (!spec.leaf && !flags.length) return `"deliver ${path.join(' ')}" is not a full command`;
  const missing = spec.required.filter(name => !flags.includes(name));
  if (missing.length) return 'missing ' + missing;
  if (spec.oneOf.length && flags.filter(name => spec.oneOf.includes(name)).length !== 1) return 'give exactly one of ' + spec.oneOf;
  if (rest.length < spec.min || rest.length > spec.max) return `${rest.length} arguments, expected ${spec.min} to ${spec.max}`;
}

/** Talk to the real `deliver mcp stdio` and return the results in request order. */
export async function mcp(cwd, requests) {
  const child = spawn(exe, ['mcp', 'stdio'], { cwd, env: clean(cwd), stdio: ['pipe', 'pipe', 'inherit'] });
  const waiting = new Map();
  let buffer = '';
  child.stdout.setEncoding('utf8').on('data', chunk => {
    buffer += chunk;
    for (let end; (end = buffer.indexOf('\n')) >= 0; buffer = buffer.slice(end + 1)) {
      const message = JSON.parse(buffer.slice(0, end));
      waiting.get(message.id)?.(message);
    }
  });
  let id = 0;
  const call = (method, params) => new Promise((done, fail) => {
    const mine = ++id;
    const timer = setTimeout(() => fail(Error('no MCP answer: ' + method)), 10_000);
    waiting.set(mine, message => { clearTimeout(timer); done(message.result ?? message); });
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: mine, method, params }) + '\n');
  });
  try {
    await call('initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'skill-test', version: '1' } });
    child.stdin.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n');
    const results = [];
    for (const [method, params] of requests) results.push(await call(method, params));
    return results;
  } finally {
    child.stdin.end();
    child.kill();
  }
}

// ---- throwaway states ----

const submit = 'deliver task submit TASK-001 --artifact-uri report.md --artifact-hash "$(cat report.sha256)"';
const attest = 'deliver attest TASK-001 --criterion AC-001 --artifact-hash "$(cat report.sha256)" --status ';
// name: [parent state, commands]
const recipes = {
  blank: [null, ''],
  project: ['blank', 'deliver init; deliver project create example --name Example'],
  available: ['dispatched', 'deliver flow set --file flow.json'],
  flow: ['project', 'deliver flow set --file flow.json'],
  draft: ['project', `deliver ref add --title Policy --version v1 --file policy.md
    deliver spec create --title "Refund policy" --content-file spec.md
    deliver req add SPEC-001 --rev 1 --title "Refund window" --body "Refunds close after 30 days." --refs REF-001
    deliver ac add REQ-001 --kind DETERMINISTIC --description "Unit tests pass"
    deliver ac add REQ-001 --kind EVAL --description "Answer quality" --threshold 0.8 --borderline-min 0.6
    deliver ac add REQ-001 --kind HUMAN --description "The text reads well"`],
  approved: ['draft', 'deliver spec approve SPEC-001 --rev 1 --confirm'],
  planned: ['approved', 'deliver task create --spec SPEC-001 --rev 1 --title "Write the report" --risk low --criteria AC-001'],
  ready: ['planned', 'deliver task ready TASK-001'],
  dispatched: ['ready', 'deliver dispatch TASK-001'],
  claimed: ['dispatched', 'deliver task claim TASK-001 --agent worker-1'],
  submitted: ['claimed', submit],
  delivered: ['submitted', attest + 'PASS'],
  failed: ['submitted', attest + 'FAIL'],
  // Every check passed, but the risk is not low: a plain APPROVE is allowed.
  review: ['approved', `deliver task create --spec SPEC-001 --rev 1 --title "Write the report" --risk high --criteria AC-001
    deliver task ready TASK-001; deliver dispatch TASK-001; deliver task claim TASK-001 --agent worker-1
    ${submit}; ${attest}PASS`],
  revise: ['failed', 'deliver attention resolve ATN-001 --decision REQUEST_REVISION --comment "Add the totals" --confirm'],
  human: ['approved', `deliver task create --spec SPEC-001 --rev 1 --title "Write the report" --risk low --criteria AC-003
    deliver task ready TASK-001; deliver dispatch TASK-001; deliver task claim TASK-001 --agent worker-1; ${submit}`],
  drift: ['claimed', 'deliver spec draft-rev SPEC-001 --content "Refunds close after 14 days."; deliver spec approve SPEC-001 --rev 2 --confirm'],
  drafted: ['approved', 'deliver spec draft-rev SPEC-001 --content "Refunds close after 14 days."'],
  chain: ['approved', `for i in 1 2; do deliver task create --spec SPEC-001 --rev 1 --title "Part $i" --risk low --criteria AC-001 $([ $i = 1 ] || echo --depends-on TASK-001); done`],
  hook: ['project', 'deliver webhook add --url https://hooks.example.com/deliver --events task.delivered --secret env:HOOK_SECRET'],
  archived: ['project', 'deliver project archive example --confirm'],
};
// Under target/: ignored by Git and never the system temporary folder.
mkdirSync('target', { recursive: true });
const root = resolve(mkdtempSync('target/skill-test-'));
process.on('exit', () => rmSync(root, { recursive: true, force: true }));
const built = new Map();
let copies = 0;
function build(name) {
  if (built.has(name)) return built.get(name);
  const [parent, script] = recipes[name];
  const dir = join(root, 'state-' + name);
  mkdirSync(dir);
  if (parent) clone(build(parent), dir);
  else {
    writeFileSync(join(dir, 'policy.md'), 'Refunds close after 30 days.\n');
    writeFileSync(join(dir, 'spec.md'), '# Refund policy\n');
    writeFileSync(join(dir, 'flow.json'), JSON.stringify({ start: 'write', steps: { write: { do: 'Write it.', minutes: 30, makes: 'artifact', next: { ok: 'decide' } } } }));
    writeFileSync(join(dir, 'report.md'), 'Report\n');
    writeFileSync(join(dir, 'report.sha256'), sha('Report\n'));
  }
  const result = shell(script, dir);
  if (result.status) throw Error('state ' + name + ': ' + result.stdout + result.stderr);
  built.set(name, dir);
  return dir;
}
function clone(from, to) {
  for (const file of readdirSync(from, { withFileTypes: true })) if (file.isFile()) copyFileSync(join(from, file.name), join(to, file.name));
}
/** A fresh private copy of a named state. */
export function state(name) {
  const dir = join(root, 'run-' + ++copies);
  mkdirSync(dir);
  clone(build(name), dir);
  return dir;
}
