// Offline preflight. Never render matching content, Git diagnostics or settings values.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, readFileSync, readlinkSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';

const release = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-(?:beta|rc)\.(?:0|[1-9]\d*))?$/;
const noreply = /^(?:\d+\+[a-z\d-]+@users\.noreply\.github\.com|noreply@(?:github|anthropic)\.com)$/i;
const address = /[a-z\d._%+-][a-z\d._%+'-]{0,63}@[a-z\d-]+(?:\.[a-z\d-]+)+/gi;
const privateKey = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/i;
const apiKey = /(?<![A-Za-z0-9])sk-[A-Za-z0-9_-]{20,}/;
const credential = /(?:AKIA|ASIA)[A-Z0-9]{16}|gh[pousr]_[\w]{20,}|github_pat_[\w]{20,}|AIza[\w-]{35}|xox[baprscdeo]-[\w-]{12,}|\bbearer\s+[\w.+/=-]{16,}|\beyJ[\w-]+\.[\w-]+\.[\w-]+/i;
const host = /\/(?:home|Users)\/[^/\s"'`]+|(?<![a-z\d_.-])[/]root(?![a-z\d_-]|\.[a-z\d_-])|(?<![a-z\d/:])[a-z]:[\\/]+(?:Users|a)[\\/]+|\/(?:var\/)?tmp\/(?:claude-|tmp[.-]|scratch)|\/private\/var\/folders\//i;
const internal = /\bAGENTS\.md\b|(?:workspace|task[- ]card|private card)\s+(?:card\s+)?TASK-0\d\d\b/i;

function privateMarkers() {
  const path = 'ci/public-audit.private.json';
  if (!existsSync(path)) {
    console.error('Private markers were not checked (no local configuration).');
    return [];
  }
  const patterns = JSON.parse(readFileSync(path));
  if (!Array.isArray(patterns) || !patterns.length ||
      patterns.some(pattern => typeof pattern !== 'string' || !pattern.trim())) throw Error();
  return patterns.map(pattern => new RegExp(pattern, 'i'));
}


function highEntropy(line) {
  const assignment = /\b([\w-]{0,64}(?:key|secret|token|password)[\w-]{0,24})["']?\s*[:=]\s*(["']?)([a-z\d.!+#$%/@_~^&*?=-]{16,})(?=[\s"'`,;}]|$)/gi;
  for (const [, name, quote, value] of line.matchAll(assignment)) {
    // Product IDs, query separators and unquoted property access aren't random key material.
    if (/^task_?key$/i.test(name) && /^TASK-[\w-]+$/.test(value)) continue;
    if (/^spec_?key$/i.test(name) && /^SPEC-\d+&\w+=\d+$/.test(value)) continue;
    if (!quote && /^(?:machineAcKeys|relatedEntityKeys|specKey|acKey)$/.test(name) && /^[a-z_]\w*(?:\.[a-z_]\w*)+$/i.test(value)) continue;
    const counts = new Map();
    for (const c of value) counts.set(c, (counts.get(c) ?? 0) + 1);
    let bits = 0;
    for (const n of counts.values()) bits -= n / value.length * Math.log2(n / value.length);
    if (bits >= 3.5) return true;
  }
  return false;
}

export function scan(text, allowed = new Set(), binary = false, markers = []) {
  const findings = [];
  text.split('\n').forEach((line, i) => {
    const hit = kind => findings.push({
      class: kind, line: i + 1, lineSha256: createHash('sha256').update(line.trim()).digest('hex'),
      privateKey: privateKey.test(line),
    });
    if (privateKey.test(line) || apiKey.test(line) || credential.test(line) || highEntropy(line)) hit('secret');
    if (host.test(line)) hit('host-path');
    if (internal.test(line) || markers.some(marker => marker.test(line))) hit('workspace');
    if (binary && /canary/i.test(line)) hit('canary');
    if (line.includes('@') && line.match(address)?.some(e => !allowed.has(e.toLowerCase()) && !noreply.test(e))) hit('email');
  });
  return findings;
}

function scanBlob(bytes, inspect) {
  const hits = inspect(bytes.toString());
  // BOM or four printable ASCII code units separated by zero high bytes.
  if ((bytes[0] === 0xff && bytes[1] === 0xfe) || /(?:[\x20-\x7e]\0){4}/.test(bytes.toString('latin1'))) {
    hits.push(...inspect(bytes.toString('utf16le')));
  }
  return hits;
}

function hasReleaseHeading(markdown, version) {
  let fence;
  for (const line of markdown.split(/\r?\n/)) {
    if (fence) {
      if (fence.test(line)) fence = undefined;
      continue;
    }
    const marker = line.match(/^ {0,3}(`{3,}|~{3,})/)?.[1];
    if (marker) fence = new RegExp('^ {0,3}' + marker[0] + '{' + marker.length + ',}\\s*$');
    else if (line === `## [${version}]`) return true;
  }
  return false;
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
  const manifest = files.get('Cargo.toml') ?? '';
  const headers = manifest.match(/^[ \t]*\[workspace\.package\]/gm) ?? [];
  const workspace = manifest.split(/^\[workspace\.package\]\s*$/m)[1]?.split(/^[ \t]*\[/m)[0];
  const versions = workspace?.match(/^[ \t]*version\b.*$/gm) ?? [];
  const version = headers.length === 1 && versions.length === 1
    ? versions[0].match(/^version[ \t]*=[ \t]*"([^"]+)"[ \t]*(?:#.*)?$/)?.[1] : undefined;
  // Forms the line parser cannot read safely: multi-line strings, bare CR, quoted keys, respelled or dotted workspace.package.
  const unsafe = /"""|'''|\r(?!\n)/.test(manifest) || /^[ \t]*(?:"[^"\n]*"|'[^'\n]*')[ \t]*[=.]/m.test(workspace ?? '') ||
    (manifest.match(/^[ \t]*\[[^\[\n]*\]/gm) ?? []).filter(h => h.replace(/[\s"']/g, '') === '[workspace.package]').length !== 1 ||
    /^[ \t]*["']?(?:workspace["']?[ \t]*\.[ \t]*["']?)?package["']?[ \t]*[.=]/m.test(manifest);
  if (unsafe || !version || !release.test(version)) return new Set(['Cargo.toml']);
  const packages = (files.get('Cargo.lock') ?? '').split(/^\[\[package\]\]\s*$/m).slice(1);
  const members = new Set();
  for (const [path, content] of files) {
    if (!/^crates\/[^/]+\/Cargo\.toml$/.test(path)) continue;
    members.add(field(content, 'name'));
    if (!/^version\.workspace\s*=\s*true\s*$/m.test(content) && field(content, 'version') !== version) failures.push(path);
  }
  const local = packages.filter(p => members.size ? members.has(field(p, 'name')) : field(p, 'name')?.startsWith('deliver-'));
  if (!local.length || local.some(p => field(p, 'version') !== version) ||
      [...members].some(name => !name || !local.some(p => field(p, 'name') === name))) failures.push('Cargo.lock');
  if (!hasReleaseHeading(files.get('CHANGELOG.md') ?? '', version)) failures.push('CHANGELOG.md');
  if (files.has('ui/package.json')) {
    const ui = JSON.parse(files.get('ui/package.json'));
    if ('version' in ui && ui.version !== version) failures.push('ui/package.json');
  }
  if (files.has('ui/package-lock.json')) {
    const lock = JSON.parse(files.get('ui/package-lock.json'));
    const root = lock?.packages?.[''];
    if (('version' in lock && lock.version !== version) ||
        (root && typeof root === 'object' && 'version' in root && root.version !== version)) failures.push('ui/package-lock.json');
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
  function tree(id, prefix, commit) {
    if (!trees.has(id)) trees.set(id, paths(['ls-tree', '-rz', id]));
    for (const entry of trees.get(id)) {
      const tab = entry.indexOf('\t');
      const [, type, oid] = entry.slice(0, tab).split(' ');
      const path = entry.slice(tab + 1);
      const location = prefix + ':' + label(path);
      record(inspect(path), location + ':pathname', path, commit, 'pathname');
      if (type === 'blob') {
        const blob = all.get(oid);
        blob.hits ??= scanBlob(blob.body, inspect);
        record(blob.hits, location, path, commit);
      }
    }
  }
  // Parents first even when timestamps run backwards.
  for (const id of lines(['rev-list', '--topo-order', '--reverse', '--all', 'HEAD'])) {
    const object = all.get(id);
    const prefix = id.slice(0, 12);
    const raw = object.body.toString();
    const split = raw.indexOf('\n\n');
    const headers = raw.slice(0, split).split('\n');
    parents.set(id, headers.filter(h => h.startsWith('parent ')).map(h => h.slice(7)));
    const before = record();
    let header;
    for (const [i, h] of headers.entries()) {
      if (!h.startsWith(' ')) header = h.split(' ')[0];
      const field = ['author', 'committer'].includes(header) ? header : 'header:' + label(header);
      const hits = inspect(h).map(hit => ({ ...hit, line: i + 1 }));
      record(hits, prefix + ':' + field, undefined, prefix);
    }
    record(inspect(raw.slice(split + 2)), prefix + ':message', undefined, prefix);
    tree(headers[0].slice(5), prefix, prefix);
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
    if (target.type === 'blob') record(scanBlob(target.body, inspect), name);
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

const signature = (kind, path, hash) => JSON.stringify([kind, path, hash]);

function loadExceptions(file = 'ci/public-audit.exceptions.json') {
  const entries = JSON.parse(readFileSync(file, 'utf8'));
  if (!Array.isArray(entries)) throw Error();
  const result = new Map();
  for (const entry of entries) {
    const { class: kind, path, lineSha256, reason } = entry;
    if (Object.keys(entry).some(k => !['class', 'path', 'lineSha256', 'reason'].includes(k))) throw Error();
    const key = signature(kind, path, lineSha256);
    if (!['secret', 'email', 'host-path', 'workspace'].includes(kind) ||
        typeof path !== 'string' || !path.trim() || typeof reason !== 'string' || !reason.trim() ||
        typeof lineSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(lineSha256) || result.has(key)) throw Error();
    result.set(key, lineSha256);
  }
  return result;
}

function collector(head, exceptions, label) {
  const groups = new Map();
  const suggestions = new Map();
  const used = new Set();
  const locations = new Set();
  let waived = 0;

  // Only actual file/path scans receive a path. A similarly named header is not a file.
  function record(hits = [], source, path, commit, sourceKind = path === undefined ? 'metadata' : 'blob') {
    for (const { class: kind, line, lineSha256, privateKey } of hits) {
      const location = source + ':' + line;
      const site = JSON.stringify([kind, location, sourceKind, lineSha256]);
      if (locations.has(site)) continue;
      locations.add(site);
      const eligible = path !== undefined && !privateKey;
      const key = signature(kind, path, lineSha256);
      if (eligible && exceptions.has(key)) {
        used.add(key);
        waived++;
        continue;
      }
      if (eligible) {
        if (!suggestions.has(key)) {
          suggestions.set(key, { class: kind, path: label(path), lineSha256, location, locations: [] });
        }
        suggestions.get(key).locations.push(location);
      }
      const identity = path === undefined
        ? ['metadata', commit ? source.slice(commit.length + 1) : source]
        : [sourceKind, path];
      const group = signature(kind, identity, lineSha256);
      if (!groups.has(group)) groups.set(group, {
        class: kind, sourceKind, location, firstSeen: commit ?? null, commits: 0, atHead: false, working: false,
        workingLocations: [],
      });
      const finding = groups.get(group);
      if (commit && finding.last !== commit) {
        finding.commits++;
        finding.last = commit;
        if (commit === head.slice(0, 12)) finding.atHead = true;
      }
      if (source.startsWith('working:')) {
        finding.working = true;
        finding.workingLocations.push(location);
      }
    }
    return locations.size;
  }
  function summary(suggest) {
    const stale = [...exceptions].filter(([key]) => !used.has(key)).map(([, hash]) => hash).sort();
    const waivedHashes = [...used].map(key => exceptions.get(key)).sort();
    const findings = [...groups.values()].map(({ last, ...finding }) => finding);
    const result = { findings, totalMatches: record(), waived, waivedHashes, stale };
    if (suggest) result.suggestions = [...suggestions.values()];
    return result;
  }
  return { record, summary };
}

function audit(options) {
  if (git(['rev-parse', '--show-prefix']).toString() !== '\n') throw Error();
  const head = lines(['rev-parse', '--verify', 'HEAD'])[0];
  const defaultFile = 'ci/public-audit.exceptions.json';
  const exceptions = options.exceptions !== undefined || existsSync(defaultFile)
    ? loadExceptions(options.exceptions ?? defaultFile) : new Map();
  const allowed = new Set((options['allow-email'] ?? []).map(e => e.toLowerCase()));
  const markers = privateMarkers();
  const inspect = text => scan(text, allowed, false, markers);
  const hidden = new Map();
  function label(name) {
    if (!scan(name, undefined, false, markers).length && !/[\x00-\x1f\x7f]/.test(name)) return name;
    if (!hidden.has(name)) hidden.set(name, `[redacted-${hidden.size + 1}]`);
    return hidden.get(name);
  }
  const { record, summary } = collector(head, exceptions, label);
  const byRef = options.history || options.freeze ? history(record, inspect, label) : {};
  const files = new Map();
  for (const path of paths(['ls-files', '-z', '--cached', '--others', '--exclude-standard'])) {
    const location = 'working:' + label(path);
    record(inspect(path), location + ':pathname', path, undefined, 'pathname');
    const stat = lstatSync(path, { throwIfNoEntry: false });
    if (!stat) continue;
    if (!stat.isFile() && !stat.isSymbolicLink()) throw Error();
    const bytes = stat.isSymbolicLink() ? readlinkSync(path, { encoding: 'buffer' }) : readFileSync(path);
    record(scanBlob(bytes, inspect), location, path);
    files.set(path, bytes.toString());
  }
  for (const [i, path] of (options.binary ?? []).entries()) {
    const bytes = readFileSync(path);
    for (const [encoding, offset] of [['utf8', 0], ['utf16le', 0], ['utf16le', 1]]) {
      record(scan(bytes.subarray(offset).toString(encoding), allowed, true, markers), `binary-${i + 1}:${encoding}+${offset}`, undefined, undefined, 'binary');
    }
  }
  const { findings, ...stats } = summary(options['suggest-exceptions']);
  for (const path of candidate(files)) findings.push({ class: 'version', location: label(path) });
  if (options.freeze && git(['status', '--porcelain', '-uall']).length) findings.push({ class: 'dirty', location: 'HEAD' });
  const settings = assess(options.settings && existsSync(options.settings) ? JSON.parse(readFileSync(options.settings)) : {});
  findings.sort((a, b) => Buffer.compare(Buffer.from(a.location), Buffer.from(b.location)) || a.class.localeCompare(b.class, 'en'));
  const ready = !findings.length && !stats.stale.length && Object.values(settings).every(s => s === 'PASS');
  return { head, ready, ...stats, findings: findings.map(f => ({ ...f, excerpt: '[redacted]' })), byRef, settings };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const flag = { type: 'boolean' };
    const many = { type: 'string', multiple: true };
    const { values } = parseArgs({ options: { history: flag, freeze: flag, json: flag,
      'suggest-exceptions': flag, exceptions: { type: 'string' },
      binary: many, 'allow-email': many, settings: { type: 'string' } } });
    const result = audit(values);
    if (values.json || values['suggest-exceptions']) console.log(JSON.stringify(result));
    else {
      console.log(result.head, result.ready ? 'READY' : 'NOT READY');
      console.log('matches', result.totalMatches, 'distinct', result.findings.length, 'waived', result.waived);
      for (const hash of result.waivedHashes) console.log('waived', hash);
      for (const hash of result.stale) console.log('stale', hash);
      for (const f of result.findings) {
        console.log(f.class, f.location, f.excerpt, 'firstSeen', f.firstSeen ?? '-', 'commits', f.commits ?? 0,
          'atHead', f.atHead ?? false, 'working', f.working ?? false);
      }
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
