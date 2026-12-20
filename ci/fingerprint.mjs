// MCP schema/descriptions, resources, stdio/HTTP and CLI entrypoints depend
// on shared server routes/wire, store migrations and core policy/errors. Cover
// all production crate inputs and Cargo resolution, plus MCP test snapshots.
// Include eval data, guides and grading policy (not synthetic tests). UI bytes
// are deliberately not part of the agent contract. See docs/eval-plan.md.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';

function relevant(path) {
  if (path.startsWith('ui/')) return false;
  if (/^crates\//.test(path)) return !path.includes('/tests/') || /mcp|discovery/i.test(path);
  if (/^Cargo\.(toml|lock)$|^\.cargo\/|^evals\/(?!tests\/)/.test(path)) return true;
  return path === 'docs/eval-plan.md' || /prompt|guide/i.test(path);
}

export function fingerprint(entries, frozen) {
  if (typeof frozen !== 'string' || !/^[a-f0-9]{64}$/.test(frozen)) throw Error('invalid discovery hash');
  const hash = createHash('sha256').update(frozen);
  const files = entries.filter(([path]) => relevant(path));
  files.sort(([a],[b]) => a < b ? -1 : a > b ? 1 : 0);
  for (const [path, bytes] of files) {
    const digest = createHash('sha256').update(bytes).digest('hex');
    hash.update(JSON.stringify([path,digest]) + '\n');
  }
  return hash.digest('hex');
}

// Only Git and data reads target root; never change the module search path.
export function repository(ref, root = '.') {
  const git = (...args) => execFileSync('git', args, {cwd:root, stdio:['ignore','pipe','pipe']});
  const revision = ref && git('rev-parse','--verify','--end-of-options',ref + '^{commit}').toString().trim();
  const names = revision ? git('ls-tree','-r','-z','--name-only',revision)
    : git('ls-files','-z','--cached','--others','--exclude-standard');
  const files = new Map();
  for (const name of names.toString().split('\0').filter(relevant)) {
    if (!revision) {
      const stat = lstatSync(join(root,name), {throwIfNoEntry:false});
      if (!stat) continue; // unstaged removal
      if (!stat.isFile()) throw Error('non-file input');
    }
    files.set(name, revision ? git('cat-file','blob',revision + ':' + name) : readFileSync(join(root,name)));
  }
  return fingerprint([...files], JSON.parse(files.get('evals/baseline.json')).interfaceSha256);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const {values, positionals} = parseArgs({options:{root:{type:'string'}}, allowPositionals:true});
    if (positionals.length > 1 || values.root === '' || positionals[0] === '') throw Error('invalid target');
    console.log(repository(positionals[0], values.root));
  } catch {
    console.error('Cannot fingerprint repository inputs');
    process.exitCode = 1;
  }
}
