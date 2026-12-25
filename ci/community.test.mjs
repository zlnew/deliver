// Run from the workspace root with Cargo on PATH.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';

const read = path => readFileSync(path, 'utf8').replaceAll('\r\n', '\n');
const sha = text => createHash('sha256').update(text).digest('hex');
const forms = '.github/ISSUE_TEMPLATE/';
const pr = '.github/pull_request_template.md';
const notices = 'THIRD_PARTY_NOTICES.md';
const guides = ['README.md', 'CONTRIBUTING.md', 'SECURITY.md'];
const dual = 'MIT OR Apache-2.0';
const trace = 'REQ-DLV-027 / AC-DLV-027';
const build = 'REQ-DLV-015 / AC-DLV-015';

test(trace + ': community files and local guide links', () => {
  for (const path of [...guides, 'LICENSE', notices, 'CODE_OF_CONDUCT.md', 'CHANGELOG.md',
    pr, '.gitignore', ...['bug', 'feature', 'config'].map(name => forms + name + '.yml')]) {
    assert.ok(statSync(path, { throwIfNoEntry: false })?.size > 150, path);
  }
  for (const path of guides) {
    const links = [...read(path).matchAll(/\]\(([^)#\s]+)(?:#[^)]*)?\)/g)]
      .map(match => match[1]).filter(link => !link.startsWith('https://'));
    assert.ok(links.length, path);
    for (const link of links) assert.ok(statSync(link, { throwIfNoEntry: false })?.isFile(), link);
  }
  for (const page of [...guides, ...readdirSync('docs').filter(p => p.endsWith('.md')).map(p => 'docs/' + p)]) {
    for (const [, link, anchor] of read(page).matchAll(/\]\((?!https:)([^)#\s]*)(?:#([^)]*))?\)/g)) {
      const target = link ? join(dirname(page), link) : page;
      assert.ok(statSync(target, { throwIfNoEntry: false })?.isFile(), page + ': ' + link);
      if (!anchor) continue;
      const headings = [...read(target).matchAll(/^#+ (.+)$/gm)]
        .map(match => match[1].toLowerCase().replace(/[^\w\- ]/g, '').replaceAll(' ', '-'));
      assert.ok(headings.includes(anchor), page + ': ' + link + '#' + anchor);
    }
  }
});

test(build + ': license texts and notices', () => {
  const license = read('LICENSE');
  const copyright = 'Copyright (c) 2026 The Deliver contributors';
  const [mit, apache] = license.split('\nApache-2.0\n\n' + copyright + '\n\n');
  assert.ok(apache && mit.includes(dual));
  assert.match(mit, /Permission is hereby granted/);
  assert.match(mit, /THE SOFTWARE IS PROVIDED "AS IS"/);
  // sha256sum: anstyle 1.0.15 LICENSE-MIT after line one; base64 0.23.1 LICENSE-APACHE.
  assert.equal(sha(mit.split(copyright + '\n')[1]),
    '21a76c19ae398e37fc00bca26e6850feee362e8188f8507ad44a53475ee62c33');
  assert.match(apache, /Version 2\.0, January 2004/);
  assert.match(apache, /Grant of Patent License/);
  assert.match(apache, /APPENDIX: How to apply/);
  assert.equal(sha(apache), 'a60eea817514531668d7e00765731449fe14d059d3249e0bc93b36de45f759f2');
  for (const path of ['README.md', notices]) assert.ok(read(path).includes(dual), path);
  assert.match(read('Cargo.toml'), /^license = "MIT OR Apache-2\.0"$/m);
});

// Exact expressions, not substring matches. Review new combinations before admitting them.
const allowed = new Set([
  'MIT', 'Apache-2.0', 'ISC', 'BSD-3-Clause', 'Zlib', 'Unicode-3.0',
  dual, 'Apache-2.0 OR MIT', 'MIT/Apache-2.0', 'Apache-2.0 / MIT',
  'MIT AND BSD-3-Clause', 'Apache-2.0 AND ISC', 'ISC AND (Apache-2.0 OR ISC)',
  'Apache-2.0 OR ISC OR MIT', 'MIT OR Apache-2.0 OR Zlib', 'Zlib OR Apache-2.0 OR MIT',
  '(MIT OR Apache-2.0) AND Unicode-3.0', 'Unlicense OR MIT', 'Apache-2.0 OR BSL-1.0',
  'Apache-2.0 WITH LLVM-exception OR Apache-2.0 OR MIT',
  'CC0-1.0 OR MIT-0 OR Apache-2.0', 'MIT OR Apache-2.0 OR LGPL-2.1-or-later',
  'ISC AND (Apache-2.0 OR ISC) AND Apache-2.0 AND MIT AND BSD-3-Clause AND ' +
    '(Apache-2.0 OR ISC OR MIT) AND (Apache-2.0 OR ISC OR MIT-0)',
]);

test(build + ': workspace inheritance and locked third-party inventory', () => {
  const metadata = JSON.parse(execFileSync('cargo', ['metadata', '--locked', '--format-version', '1'],
    { maxBuffer: 16 * 1024 * 1024 }));
  const rows = [];
  for (const pkg of metadata.packages) {
    if (metadata.workspace_members.includes(pkg.id)) {
      assert.equal(pkg.license, dual);
      assert.match(read(pkg.manifest_path), /^license\.workspace = true$/m);
      continue;
    }
    const roots = pkg.name === 'webpki-root-certs' && pkg.version === '1.0.12';
    assert.ok(allowed.has(pkg.license) || (roots && pkg.license === 'CDLA-Permissive-2.0'),
      pkg.name + ': missing or unreviewed license');
    rows.push('| ' + [pkg.name, pkg.version, pkg.license].join(' | ') + ' |');
  }
  assert.deepEqual(read(notices).split('\n').filter(line => /^\| [\w-]+ \| \d/.test(line)), rows.sort());
  // The font of the UI ships with its whole license text.
  assert.ok(read(notices).includes(read('ui/src/styles/archivo-OFL.txt').trim()));
});

test(build + ': UI lock inventory includes platform and test dependencies', () => {
  const { packages } = JSON.parse(read('ui/package-lock.json'));
  const rows = Object.entries(packages).filter(([path]) => path).map(([path, pkg]) => {
    const name = path.split('node_modules/').at(-1);
    assert.ok(pkg.license, name);
    return '| npm:' + name + ' | ' + pkg.version + ' | ' + pkg.license + ' |';
  });
  assert.deepEqual(read(notices).split('\n').filter(line => line.startsWith('| npm:')), rows.sort());
});

test(trace + ': private reporting and issue form structure (not a YAML parser)', () => {
  for (const path of ['SECURITY.md', 'CODE_OF_CONDUCT.md']) {
    assert.match(read(path), /Report a vulnerability/);
    assert.match(read(path), /private vulnerability reporting/i);
  }
  assert.match(read('SECURITY.md'), /latest beta only/i);
  assert.match(read(forms + 'config.yml'), /vulnerabilities do not belong in public issues/i);
  for (const name of ['bug', 'feature']) {
    const form = read(forms + name + '.yml');
    assert.match(form, /^name: .+\ndescription: .+\nbody:\n/);
    assert.match(form, /SECURITY\.md/);
    assert.match(form, /no secrets/i);
    const fields = form.split('\n  - type: textarea\n').slice(1);
    assert.ok(fields.length >= 2);
    for (const field of fields) {
      assert.match(field, /^    id: [a-z]+\n    attributes:\n      label: .+/);
      assert.match(field, /    validations:\n      required: true/);
    }
  }
});

test(trace + ': PR checklist', () => {
  for (const item of ['Task key', 'Approved revision', 'REQ/AC links', 'Risk and rollback',
    'RED/GREEN tests', 'Eval fingerprint and results', 'Human checks', 'Artifact and evidence hashes',
    'Reviewed no-behavior rationale']) assert.ok(read(pr).includes('- [ ] ' + item), item);
});

test(trace + ': sanitized public examples', () => {
  const paths = ['LICENSE', pr, ...readdirSync('.').filter(p => p.endsWith('.md')),
    ...readdirSync('docs', { recursive: true }).filter(p => p.endsWith('.md')).map(p => 'docs/' + p),
    ...readdirSync(forms).map(p => forms + p)];
  const unsafe = /[\w.%+-]+@[\w.-]+\.[a-z]{2,}|\/(?:home|Users|root|tmp|var|opt|etc|mnt)\/|[a-z]:[\\/]+Users|gh[pousr]_|github_pat_|(?:bearer\s+|(?:token|password|secret)\s*[:=]\s*)[\w.-]{6,}/i;
  for (const path of paths) assert.ok(!unsafe.test(read(path)), path);
});
