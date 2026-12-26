// REQ-DLV-015 / REQ-DLV-027: run from the workspace root:
// cargo metadata --locked --format-version 1 | node ci/workspace-check.mjs
import { readFileSync } from 'node:fs';

const metadata = JSON.parse(readFileSync(0, 'utf8'));
const packages = new Map(metadata.packages.map(pkg => [pkg.id, pkg]));
const nodes = new Map(metadata.resolve.nodes.map(node => [node.id, node]));
const members = metadata.workspace_members.map(id => packages.get(id));
const layers = ['novalit-core', 'novalit-store', 'novalit-server', 'novalit-cli'];
// A denylist cannot anticipate new I/O crates. Require explicit approval for
// direct pure dependencies and forbid build dependencies in script-free core.
const approved = new Set(['base64', 'hex', 'serde', 'serde_json', 'serde_json_canonicalizer', 'sha2', 'thiserror', 'time']);
const io = /^(?:tower|futures|tokio|axum|rusqlite|reqwest|hyper|mio|socket2|tracing-subscriber|clap|include_dir|rustls|ring|aws-lc|h2|http|url|rand|getrandom|native-tls|openssl|ureq|curl)(?:-|$)/;

function reject(reason) {
  console.error(reason);
  process.exitCode = 1;
}

const missing = new Set(layers);
for (const { name } of members) {
  if (!missing.delete(name)) reject(`unexpected or duplicate workspace member: ${name}`);
}
for (const name of missing) reject(`missing workspace member: ${name}`);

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
      const kinds = dep.dep_kinds.map(edge => edge.kind ?? 'normal');
      reject(`reverse dependency: ${pkg.name} -> ${name} (${kinds.join(', ')})`);
    }
    if (pkg.name === 'novalit-core') {
      if (dep.dep_kinds.some(edge => edge.kind === 'build')) {
        reject(`novalit-core forbids build dependency ${name}`);
      }
      if (dep.dep_kinds.some(edge => edge.kind === null) && !approved.has(name)) {
        reject(`novalit-core has unapproved direct dependency ${name}`);
      }
    }
  }
}
if (binaries.length !== 1 || binaries[0] !== 'novalit-cli:novalit') {
  reject(`expected only binary novalit-cli:novalit, found: ${binaries.join(', ') || 'none'}`);
}

// Follow resolved package IDs, not dependency aliases. Cargo represents
// normal edges with a null kind; a dependency may have multiple kinds.
const visited = new Set();
function checkCore(id) {
  if (visited.has(id)) return;
  visited.add(id);
  const { name } = packages.get(id);
  if (io.test(name)) reject(`novalit-core reaches I/O dependency ${name}`);
  for (const dep of nodes.get(id).deps) {
    if (dep.dep_kinds.some(edge => edge.kind === null || edge.kind === 'build')) checkCore(dep.pkg);
  }
}

const core = members.find(pkg => pkg.name === 'novalit-core');
if (core) checkCore(core.id);
