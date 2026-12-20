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
    b.readUInt32LE(20) === 1 && b.readUInt16LE(52) === 64 && b.readUInt16LE(54) === 56,'invalid ELF');
  const table = u64(32), count = b.readUInt16LE(56);
  check(table >= 64 && table+56*count <= b.length,'invalid program headers');
  let load = false;
  for (let i=0; i<count; i++) {
    const p = table+56*i, type = b.readUInt32LE(p);
    check(type !== 3,'PT_INTERP');
    const start = u64(p+8), length = u64(p+32);
    if (type === 1) {
      check(start+length <= b.length && length <= u64(p+40),'invalid load segment');
      if (length > 0) load = true;
    }
    if (type !== 2) continue;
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
  // /src/{deliver,cargo,rust}/ are portable remaps. Do not strip them:
  // a host prefix inside (or immediately preceding) a remap is still a leak.
  const host = /\/(?:(?:home|Users)\/[a-z0-9_.-]+|root)(?=$|[^a-z0-9_.-])|[a-z]:\/Users\/|\.worktrees\/|\/__w\/|\/workspace\/|\/www\/personal\/|\/src\/(?:workspace|runner)\//i;
  for (const text of [bytes.toString('latin1'),bytes.toString('utf16le'),bytes.subarray(1).toString('utf16le')])
    check(!host.test(text.replaceAll('\\','/')),'host path detected');
}

// Replayed by the trusted sealer, tag validator and writer from the actual
// bytes. Native dependency listings are data, never executable commands.
export function inspect(bytes,target,report,embedded) {
  scan(bytes,['DELIVER_RELEASE_CANARY']);
  const kind = linkage(target);
  check(typeof report === 'string','missing linkage report');
  if (kind === 'static') {
    elf(bytes,target);
    check(!report,'unexpected ELF report');
  } else if (kind === 'mac-system') {
    check(bytes.length >= 32 && bytes.readUInt32LE() === 0xfeedfacf &&
      bytes.readUInt32LE(4) === (target.startsWith('aarch64') ? 0x100000c : 0x1000007),'invalid Mach-O');
    mac(report);
  } else {
    check(bytes.length >= 64 && bytes.readUInt16LE() === 0x5a4d,'invalid DOS header');
    const pe = bytes.readUInt32LE(60);
    check(pe >= 64 && pe+24 <= bytes.length && bytes.readUInt32LE(pe) === 0x4550 &&
      bytes.readUInt16LE(pe+4) === 0x8664,'invalid PE');
    windows(report.trim().split(/\r?\n/));
  }
  check(embedded.every(blob => bytes.includes(blob)),'embedded asset missing');
  return kind;
}

// First blob is the exact Git manifest. Verify the rest against its rows
// before using them as the independent search needles for each executable.
export function uiBlobs(expected,ui) {
  check(Array.isArray(expected) && expected.every(b => typeof b === 'string'),'invalid UI inputs');
  const blobs = expected.map(b => Buffer.from(b,'base64'));
  check(blobs.length > 1 && digest(blobs[0]) === ui,'embedded manifest mismatch');
  const {files} = JSON.parse(blobs[0]);
  check(files.length === blobs.length-1 && files.every(({size,sha256},i) =>
    size > 0 && blobs[i+1].length === size && digest(blobs[i+1]) === sha256),'embedded UI input mismatch');
  return blobs;
}

export function checkSmoke(proof,ui) {
  check(typeof proof === 'string','missing smoke proof');
  const lines = proof.trimEnd().split(/\r?\n/);
  check(lines.length === 5 && lines[3] === 'verified grant and crash recovery' &&
    lines[4] === 'embedded '+ui,'incomplete smoke proof');
  for (const [i,limit] of [61440,5120,184320].entries()) {
    const match = /^(shell|inline|precache): measured=(\d+) limit=(\d+) margin=(\d+)$/.exec(lines[i]);
    check(match && match[1] === ['shell','inline','precache'][i] && Number(match[3]) === limit &&
      Number(match[2])+Number(match[4]) === limit,'invalid smoke budget');
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [exe,listing,smoke,inputs] = process.argv.slice(2);
  const {TARGET:target,TAG:tag,SHA:sha,GITHUB_RUN_ID:runId} = process.env;
  const {context} = JSON.parse(process.env.FACTS);
  check(runId === context.runId,'wrong rehearsal run');
  const name = binaryName(tag,target), bytes = readFileSync(exe);
  scan(bytes,[process.env.GITHUB_WORKSPACE,process.env.RUNNER_TEMP]);
  const {ui,time,toolchain} = context;
  const report = target.endsWith('musl') ? '' : readFileSync(listing,'utf8');
  const embedded = uiBlobs(JSON.parse(readFileSync(inputs)),ui);
  const kind = inspect(bytes,target,report,embedded);
  const proof = readFileSync(smoke,'utf8');
  checkSmoke(proof,ui);
  const file = {target,name,size:bytes.length,digest:digest(bytes),toolchain,linkage:kind,ui,
    report,reportSha256:digest(report),proof,
    evidence:{sha,tag,runId,time,id:digest(proof),status:'pass'}};
  mkdirSync('stage');
  writeFileSync('stage/'+name,bytes);
  writeFileSync('stage/'+target+'.json',JSON.stringify(file));
  writeFileSync('stage/'+target+'.log',proof);
}
