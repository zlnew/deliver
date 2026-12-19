// REQ-DLV-015 / REQ-DLV-027: run from the workspace root:
// cargo metadata --locked --format-version 1 | node ci/workspace-check.mjs
import { readFileSync } from 'node:fs';

const metadata = JSON.parse(readFileSync(0, 'utf8'));
const packages = new Map(metadata.packages.map(pkg => [pkg.id, pkg]));
const nodes = new Map(metadata.resolve.nodes.map(node => [node.id, node]));
const members = metadata.workspace_members.map(id => packages.get(id));
const layers = ['deliver-core', 'deliver-store', 'deliver-server', 'deliver-cli'];
const io = /^(tower|futures|(?:tokio|axum|rusqlite|reqwest|hyper|mio|socket2|tracing-subscriber|clap|include_dir)(?:-|$))/;

function reject(reason) {
  console.error(reason);
  process.exitCode = 1;
}

const binaries = [];
for (const pkg of members) {
  if (pkg.rust_version !== '1.88') {
    reject(`${pkg.name}: expected rust-version 1.88, got ${pkg.rust_version}`);
  }
  for (const target of pkg.targets) {
    if (target.kind.includes('bin')) binaries.push(`${pkg.name}:${target.name}`);
  }
  for (const dep of nodes.get(pkg.id).deps) {
    const name = packages.get(dep.pkg).name;
    if (layers.includes(pkg.name) && layers.indexOf(name) > layers.indexOf(pkg.name)) {
      reject(`reverse dependency: ${pkg.name} -> ${name}`);
    }
  }
}
if (binaries.length !== 1 || binaries[0] !== 'deliver-cli:deliver') {
  reject(`expected only binary deliver-cli:deliver, found: ${binaries.join(', ') || 'none'}`);
}

// Follow resolved package IDs, not dependency aliases. Cargo represents
// normal edges with a null kind; a dependency may have multiple kinds.
const visited = new Set();
function checkCore(id) {
  if (visited.has(id)) return;
  visited.add(id);
  const { name } = packages.get(id);
  if (io.test(name)) reject(`deliver-core reaches I/O dependency ${name}`);
  for (const dep of nodes.get(id).deps) {
    if (dep.dep_kinds.some(edge => edge.kind === null)) checkCore(dep.pkg);
  }
}

const core = members.find(pkg => pkg.name === 'deliver-core');
if (core) checkCore(core.id);
else reject('missing deliver-core');
