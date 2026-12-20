// Offline preflight. Never render matching content, Git diagnostics or settings values.
import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, readFileSync, readlinkSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';

const beta = '0.1.0-beta.1';
const noreply = /^(?:\d+\+[a-z\d-]+@users\.noreply\.github\.com|noreply@(?:github|anthropic)\.com)$/i;
const address = /[a-z\d._%+-][a-z\d._%+'-]{0,63}@[a-z\d-]+(?:\.[a-z\d-]+)+/gi;
const credential = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----|(?:AKIA|ASIA)[A-Z0-9]{16}|gh[pousr]_[\w]{20,}|github_pat_[\w]{20,}|sk-[\w-]{20,}|AIza[\w-]{35}|xox[baprs]-[\w-]{12,}|\bbearer\s+[\w.+/=-]{16,}|\beyJ[\w-]+\.[\w-]+\.[\w-]+/i;
const host = /\/(?:home|Users)\/[^/\s]+|\/root(?=$|[\s/"'`])|[a-z]:[\\/]+(?:Users|a)[\\/]+|\/(?:var\/)?tmp\/(?:claude-|tmp[.-]|scratch)|\/private\/var\/folders\//i;
const internal = /_memory\/|work\/DELIVER\b|\.worktrees\/|\.\/dev\s|\bAGENTS\.md\b|\bMaul\b|(?:workspace|task[- ]card|private card)\s+(?:card\s+)?TASK-0\d\d\b/i;

function highEntropy(line) {
  for (const [, value] of line.matchAll(/(?:key|secret|token|password)[\w-]{0,24}["']?\s*[:=]\s*["']?([a-z\d.!+#$%/@_~^&*?=-]{16,})(?=[\s"'`,;}]|$)/gi)) {
    const counts = new Map();
    for (const c of value) counts.set(c, (counts.get(c) ?? 0) + 1);
    let bits = 0;
    for (const n of counts.values()) bits -= n / value.length * Math.log2(n / value.length);
    if (bits >= 3.5) return true;
  }
  return false;
}

export function scan(text, allowed = new Set(), binary = false) {
  const findings = [];
  text.split('\n').forEach((line, i) => {
    const hit = kind => findings.push({ class: kind, line: i + 1 });
    if (credential.test(line) || highEntropy(line)) hit('secret');
    if (host.test(line)) hit('host-path');
    if (internal.test(line)) hit('workspace');
    if (binary && /canary/i.test(line)) hit('canary');
    if (line.includes('@') && line.match(address)?.some(e => !allowed.has(e) && !noreply.test(e))) hit('email');
  });
  return findings;
}

const positive = n => Number.isSafeInteger(n) && n > 0;
const includes = (...names) => list => Array.isArray(list) && names.every(name => list.includes(name));
const requirements = {
  actionsDefault: 'read', branchProtected: true, codeowners: includes('.github/workflows/**', 'ci/**'),
  defaultBranch: 'main', dependabot: true, prSecretsDisabled: true, protectedTags: 'v*',
  pushProtection: true, releaseProtected: true, releaseReviewers: positive,
  requiredChecks: includes('release-readiness'), requiredReviews: positive,
  secretScanning: true, visibility: 'private',
};
export function assess(data) {
  return Object.fromEntries(Object.entries(requirements).map(([name, check]) => {
    const value = data?.[name];
    const pass = typeof check === 'function' ? check(value) : value === check;
    return [name, value == null ? 'UNKNOWN' : pass ? 'PASS' : 'FAIL'];
  }));
}

// Deliberately narrow: the repository's single-line Cargo conventions, not general TOML.
function field(section, key) {
  return section?.match(new RegExp(`^${key}\\s*=\\s*["']([^"']+)["']\\s*(?:#.*)?$`, 'm'))?.[1];
}
export function candidate(files) {
  const failures = [];
  const workspace = files.get('Cargo.toml')?.split(/^\[workspace\.package\]\s*$/m)[1]?.split(/^\[/m)[0];
  if (field(workspace, 'version') !== beta) failures.push('Cargo.toml');
  const packages = (files.get('Cargo.lock') ?? '').split(/^\[\[package\]\]\s*$/m).slice(1)
    .filter(p => field(p, 'name')?.startsWith('deliver-'));
  const names = new Set(packages.map(p => field(p, 'name')));
  for (const [path, content] of files) {
    if (!/^crates\/[^/]+\/Cargo\.toml$/.test(path)) continue;
    if (!names.has(field(content, 'name'))) failures.push('Cargo.lock');
    if (!/^version\.workspace\s*=\s*true\s*$/m.test(content) && field(content, 'version') !== beta) failures.push(path);
  }
  if (!packages.length || packages.some(p => field(p, 'version') !== beta)) failures.push('Cargo.lock');
  if (!files.get('CHANGELOG.md')?.split(/\r?\n/).includes(`## [${beta}]`)) failures.push('CHANGELOG.md');
  if (files.has('ui/package.json')) {
    const ui = JSON.parse(files.get('ui/package.json'));
    if ('version' in ui && ui.version !== beta) failures.push('ui/package.json');
  }
  return new Set(failures);
}

function git(args, input) {
  return execFileSync('git', ['--no-optional-locks', '--no-replace-objects', '-c', 'core.fsmonitor=false', ...args], {
    input, stdio: ['pipe', 'pipe', 'pipe'], maxBuffer: 256 * 1024 ** 2,
    env: { ...process.env, GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: '' },
  });
}
const lines = args => git(args).toString().trimEnd().split('\n').filter(Boolean);
const paths = args => git(args).toString().split('\0').slice(0, -1);

function objects() {
  const ids = lines(['rev-list', '--all', '--objects', '--no-object-names', 'HEAD']);
  const bytes = git(['cat-file', '--batch'], ids.join('\n') + '\n');
  const result = new Map();
  let start = 0;
  for (const id of ids) {
    const end = bytes.indexOf(10, start);
    const [actual, type, size] = bytes.toString('ascii', start, end).split(' ');
    if (actual !== id || !size) throw Error();
    start = end + 2 + Number(size);
    result.set(id, { type, body: bytes.subarray(end + 1, start - 1) });
  }
  return result;
}

function history(record, inspect, label) {
  if (lines(['rev-parse', '--is-shallow-repository'])[0] !== 'false') throw Error();
  const all = objects();
  const trees = new Map();
  const counts = new Map();
  const parents = new Map();
  function tree(id, prefix) {
    if (!trees.has(id)) trees.set(id, paths(['ls-tree', '-rz', id]));
    for (const entry of trees.get(id)) {
      const tab = entry.indexOf('\t');
      const [, type, oid] = entry.slice(0, tab).split(' ');
      const path = entry.slice(tab + 1);
      const location = prefix + ':' + label(path);
      record(inspect(path), location);
      if (type === 'blob') {
        const blob = all.get(oid);
        blob.hits ??= inspect(blob.body.toString());
        record(blob.hits, location);
      }
    }
  }
  for (const [id, object] of all) {
    if (object.type !== 'commit') continue;
    const prefix = id.slice(0, 12);
    const raw = object.body.toString();
    const split = raw.indexOf('\n\n');
    const headers = raw.slice(0, split).split('\n');
    parents.set(id, headers.filter(h => h.startsWith('parent ')).map(h => h.slice(7)));
    const before = record();
    for (const h of headers) {
      if (/^(author|committer) /.test(h)) record(inspect(h), prefix + ':' + h.split(' ')[0]);
    }
    record(inspect(raw.slice(split + 2)), prefix + ':message');
    tree(headers[0].slice(5), prefix);
    counts.set(id, record() - before);
  }
  const byRef = Object.create(null);
  for (const row of lines(['for-each-ref', '--format=%(objectname) %(refname)'])) {
    let [id, ref] = row.split(' ');
    const name = label(ref);
    const before = record();
    record(inspect(ref), name);
    while (all.get(id).type === 'tag') {
      const tag = all.get(id).body.toString();
      record(inspect(tag), name + ':tag');
      id = tag.split('\n')[0].slice(7);
    }
    const target = all.get(id);
    if (target.type === 'blob') record(inspect(target.body.toString()), name);
    if (target.type === 'tree') tree(id, name);
    let total = record() - before;
    const reachable = new Set([id]);
    for (const commit of reachable) {
      total += counts.get(commit) ?? 0;
      for (const parent of parents.get(commit) ?? []) reachable.add(parent);
    }
    byRef[name] = total;
  }
  return byRef;
}

function audit(options) {
  if (git(['rev-parse', '--show-prefix']).toString() !== '\n') throw Error();
  const head = lines(['rev-parse', '--verify', 'HEAD'])[0];
  const findings = [];
  const allowed = new Set(options['allow-email']);
  const inspect = text => scan(text, allowed);
  const hidden = new Map();
  function label(name) {
    if (!scan(name).length && !/[\x00-\x1f\x7f]/.test(name)) return name;
    if (!hidden.has(name)) hidden.set(name, `[redacted-${hidden.size + 1}]`);
    return hidden.get(name);
  }
  function record(hits = [], location) {
    for (const hit of hits) findings.push({ class: hit.class, location: `${location}:${hit.line}` });
    return findings.length;
  }
  const byRef = options.history || options.freeze ? history(record, inspect, label) : {};
  const files = new Map();
  for (const path of paths(['ls-files', '-z', '--cached', '--others', '--exclude-standard'])) {
    const location = 'working:' + label(path);
    record(inspect(path), location);
    const stat = lstatSync(path, { throwIfNoEntry: false });
    if (!stat) continue;
    if (!stat.isFile() && !stat.isSymbolicLink()) throw Error();
    const text = stat.isSymbolicLink() ? readlinkSync(path) : readFileSync(path, 'utf8');
    record(inspect(text), location);
    files.set(path, text);
  }
  for (const path of candidate(files)) findings.push({ class: 'version', location: label(path) });
  if (options.freeze && git(['status', '--porcelain', '-uall']).length) findings.push({ class: 'dirty', location: 'HEAD' });
  for (const [i, path] of (options.binary ?? []).entries()) {
    const bytes = readFileSync(path);
    for (const [encoding, offset] of [['utf8', 0], ['utf16le', 0], ['utf16le', 1]]) {
      record(scan(bytes.subarray(offset).toString(encoding), allowed, true), `binary-${i + 1}:${encoding}+${offset}`);
    }
  }
  const settings = assess(options.settings && existsSync(options.settings) ? JSON.parse(readFileSync(options.settings)) : {});
  findings.sort((a, b) => Buffer.compare(Buffer.from(a.location), Buffer.from(b.location)) || a.class.localeCompare(b.class, 'en'));
  const ready = !findings.length && Object.values(settings).every(s => s === 'PASS');
  return { head, ready, findings: findings.map(f => ({ ...f, excerpt: '[redacted]' })), byRef, settings };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const flag = { type: 'boolean' };
    const many = { type: 'string', multiple: true };
    const { values } = parseArgs({ options: { history: flag, freeze: flag, json: flag,
      binary: many, 'allow-email': many, settings: { type: 'string' } } });
    const result = audit(values);
    if (values.json) console.log(JSON.stringify(result));
    else {
      console.log(result.head, result.ready ? 'READY' : 'NOT READY');
      for (const f of result.findings) console.log(f.class, f.location, f.excerpt);
      for (const [key, value] of Object.entries(result.settings)) console.log(key, value);
      for (const [ref, count] of Object.entries(result.byRef)) console.log(ref, count);
    }
    process.exitCode = result.ready ? 0 : 1;
  } catch {
    const error = 'NOT READY: check arguments, inputs and complete Git worktree root';
    if (process.argv.includes('--json')) console.log(JSON.stringify({ ready: false, error }));
    else console.error(error);
    process.exitCode = 2;
  }
}
