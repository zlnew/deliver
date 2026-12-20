// Gate 4: package <built executable> <native linkage report> <smoke report>.
// Only the named executable is public; retain the reports privately.
import {createHash} from 'node:crypto';
import {mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';

export const targets = [
  'x86_64-unknown-linux-musl', 'aarch64-unknown-linux-musl',
  'aarch64-apple-darwin', 'x86_64-apple-darwin', 'x86_64-pc-windows-msvc'
];
export const digest = bytes => createHash('sha256').update(bytes).digest('hex');
export function check(ok, message) {
  if (!ok) throw Error(message);
}
export function validateTag(tag) {
  check(typeof tag === 'string' &&
    /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(-(beta|rc)\.(0|[1-9]\d*))?$/.test(tag),'malformed tag');
  check(tag.includes('-'),'stable forbidden: first tag must be beta/rc; GA unavailable');
}
export function binaryName(tag,target) {
  validateTag(tag);
  check(targets.includes(target),'unknown target');
  return 'deliver-'+tag+'-'+target;
}
export function sums(files) {
  const lines = new Map();
  for (const {name,digest} of files) {
    check(typeof name === 'string' && /^[a-zA-Z0-9][\w.-]*$/.test(name) && !lines.has(name) &&
      typeof digest === 'string' && /^[a-f0-9]{64}$/.test(digest),'invalid checksum entry');
    lines.set(name,digest+'  '+name+'\n');
  }
  check(lines.size,'empty checksums');
  return [...lines.keys()].sort().map(name => lines.get(name)).join('');
}
export function linkage(target) {
  check(targets.includes(target),'unknown target');
  return target.endsWith('musl') ? 'static' : target.endsWith('darwin') ? 'mac-system' : 'windows-system';
}

// ELF64 little-endian executable or static PIE. Use program headers, not
// section names: the release profile strips symbols and sections can lie.
export function elf(b,target) {
  const u64 = offset => Number(b.readBigUInt64LE(offset));
  check(b.subarray(0,7).equals(Buffer.from([127,69,76,70,2,1,1])) &&
    [2,3].includes(b.readUInt16LE(16)) && b.readUInt16LE(18) === (target === targets[0] ? 62 : 183) &&
    b.readUInt16LE(54) === 56,'invalid ELF');
  const table = u64(32), count = b.readUInt16LE(56);
  check(table >= 64 && table+56*count <= b.length,'invalid program headers');
  let load = false;
  for (let i=0; i<count; i++) {
    const p = table+56*i, type = b.readUInt32LE(p);
    check(type !== 3,'PT_INTERP');
    if (type === 1) load = true;
    if (type !== 2) continue;
    const start = u64(p+8), length = u64(p+32);
    check(length > 0 && length%16 === 0 && start+length <= b.length,'invalid dynamic table');
    let terminated = false;
    for (let j=start; j<start+length; j+=16) {
      const tag = u64(j);
      check(tag !== 1,'DT_NEEDED');
      if (!tag) terminated = true;
    }
    check(terminated,'unterminated dynamic table');
  }
  check(load,'missing load segment');
}
export function mac(report) {
  const [header,...libs] = report.trim().split(/\r?\n/);
  check(header.endsWith(':') && libs.length && libs.every(line =>
    /^\s+\/(usr\/lib|System)\/[a-zA-Z0-9_./+-]+ \(compatibility version [^)]+\)$/.test(line) &&
    !line.includes('..')),'non-system macOS linkage');
}
// Inbox Windows libraries only; notably no redistributable runtime DLL.
export function windows(imports) {
  const system = /^(advapi32|bcrypt|bcryptprimitives|crypt32|dbghelp|gdi32|iphlpapi|kernel32|kernelbase|msvcrt|ncrypt|ntdll|ole32|oleaut32|psapi|rpcrt4|secur32|shell32|shlwapi|user32|userenv|version|winhttp|winmm|ws2_32|ucrtbase|api-ms-win-(core|crt)-[\w-]+)\.dll$/i;
  check(imports.length && imports.every(name => system.test(name)),'non-system Windows linkage');
}
export function scan(bytes,canaries = []) {
  for (const marker of canaries) {
    check(marker && !bytes.includes(Buffer.from(marker)) && !bytes.includes(Buffer.from(marker,'utf16le')),
      'canary detected');
  }
  // Accept only these remapped workspace prefixes, never suppress a
  // surrounding match or a canary inside a remapped path.
  const host = /\/(?:home|Users)\/[^/\0]+\/|[a-z]:\/Users\/|\.worktrees\/|\/__w\/|\/workspace\/|\/www\/personal\/|\/src\/(?:workspace|runner)\//i;
  for (const text of [bytes.toString('latin1'),bytes.toString('utf16le'),bytes.subarray(1).toString('utf16le')])
    check(!host.test(text.replaceAll('\\','/').replace(/\/src\/(?:deliver|cargo|rust)\//g,'/')),
      'host path detected');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [exe,report,smoke] = process.argv.slice(2);
  const {TARGET:target,TAG:tag,SHA:sha,GITHUB_RUN_ID:runId} = process.env;
  const name = binaryName(tag,target), bytes = readFileSync(exe);
  scan(bytes,['DELIVER_RELEASE_CANARY',process.env.GITHUB_WORKSPACE,process.env.RUNNER_TEMP]);
  const kind = linkage(target);
  if (kind === 'static') elf(bytes,target);
  if (kind === 'mac-system') mac(readFileSync(report,'utf8'));
  if (kind === 'windows-system') windows(readFileSync(report,'utf8').trim().split(/\r?\n/));
  const proof = readFileSync(smoke,'utf8');
  const ui = digest(readFileSync('ui/dist/manifest.json'));
  check(proof.trimEnd().endsWith('embedded '+ui),'embedded digest mismatch');
  const file = {target,name,size:bytes.length,digest:digest(bytes),toolchain:'1.100.1',linkage:kind,ui,
    evidence:{sha,tag,runId,time:Date.now(),id:digest(proof),status:'pass'}};
  mkdirSync('stage');
  writeFileSync('stage/'+name,bytes);
  writeFileSync('stage/'+target+'.json',JSON.stringify(file));
  writeFileSync('stage/'+target+'.log',proof);
}
