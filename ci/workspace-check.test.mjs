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
  function edge(from, to, kind = null) {
    nodes[from].deps.push({ pkg: String(to), dep_kinds: [{ kind }] });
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
  return { metadata, packages, edge };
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

for (const [name, mutate, reason] of [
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
