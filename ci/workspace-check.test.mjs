import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';

function fixture() {
  const members = ['deliver-core', 'deliver-store', 'deliver-server', 'deliver-cli'];
  const packages = [...members, 'serde', 'tokio'].map((name, index) => ({
    id: String(index), name, rust_version: '1.88',
    targets: index === 3 ? [{ name: 'deliver', kind: ['bin'] }] : [],
  }));
  const nodes = packages.map(({ id }) => ({ id, deps: [] }));
  function edge(from, to, kind = null, target = null) {
    nodes[from].deps.push({ pkg: String(to), dep_kinds: [{ kind, target }] });
  }
  edge(0, 4);
  edge(0, 5, 'dev');
  edge(1, 0);
  edge(2, 1);
  edge(2, 5);
  edge(3, 2);
  const metadata = {
    packages, workspace_members: ['0', '1', '2', '3'], resolve: { nodes },
  };
  function addPackage(name) {
    const id = String(packages.length);
    packages.push({ id, name, rust_version: '1.88', targets: [] });
    nodes.push({ id, deps: [] });
    return id;
  }
  return { metadata, packages, edge, addPackage };
}

function run(metadata) {
  return spawnSync(process.execPath, ['ci/workspace-check.mjs'], {
    input: JSON.stringify(metadata), encoding: 'utf8',
  });
}

test('AC-DLV-015: accepts forward edges and ignores dev-only I/O', () => {
  const result = run(fixture().metadata);
  assert.equal(result.status, 0, result.stderr);
});

test('AC-DLV-015: accepts a pure closure with target-specific libc', () => {
  const { metadata, edge, addPackage } = fixture();
  const sha = addPackage('sha2');
  const cpu = addPackage('cpufeatures');
  edge(0, sha);
  edge(sha, cpu);
  edge(cpu, addPackage('libc'), null, 'cfg(unix)');
  const result = run(metadata);
  assert.equal(result.status, 0, result.stderr);
});

test('AC-DLV-027: counts only bin targets alongside examples and tests', () => {
  const { metadata, packages } = fixture();
  packages[3].targets.push({ name: 'demo', kind: ['example'] }, { name: 'smoke', kind: ['test'] });
  const result = run(metadata);
  assert.equal(result.status, 0, result.stderr);
});

for (const [name, mutate, reason] of [
  ['unapproved direct crate', ({ edge, addPackage }) => edge(0, addPackage('unknown')), /deliver-core.*unknown/],
  ['direct rustls', ({ edge, addPackage }) => edge(0, addPackage('rustls')), /deliver-core.*rustls/],
  ['core build dependency', ({ edge, addPackage }) => edge(0, addPackage('hex'), 'build'), /deliver-core.*build.*hex/],
  ['transitive ring', ({ edge, addPackage }) => edge(4, addPackage('ring')), /deliver-core.*ring/],
  ['transitive build I/O', ({ edge }) => edge(4, 5, 'build'), /deliver-core.*tokio/],
  ['extra member depending on server', ({ metadata, edge, addPackage }) => {
    const extra = addPackage('deliver-extra');
    metadata.workspace_members.push(extra);
    edge(extra, 2);
  }, /deliver-extra/],
  ['missing member', ({ metadata }) => metadata.workspace_members.splice(1, 1), /missing.*deliver-store/],
  ['reverse build edge', ({ edge }) => edge(1, 2, 'build'), /deliver-store.*deliver-server.*build/],
  ['direct I/O', ({ edge }) => edge(0, 5), /deliver-core.*tokio/],
  ['transitive I/O', ({ edge }) => edge(4, 5), /deliver-core.*tokio/],
  ['reverse edge', ({ edge }) => edge(1, 2), /deliver-store.*deliver-server/],
  ['extra binary', ({ packages }) => packages[1].targets.push({ name: 'other', kind: ['bin'] }), /binary.*other/],
  ['wrong floor', ({ packages }) => packages[2].rust_version = '1.89', /rust-version.*1\.88/],
]) {
  test(`AC-DLV-027: rejects ${name}`, () => {
    const data = fixture();
    mutate(data);
    const result = run(data.metadata);
    assert.equal(result.status, 1);
    assert.match(result.stderr, reason);
  });
}
