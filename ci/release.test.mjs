// TASK-038, REQ-DLV-015 / AC-DLV-015, 025, 027. All approvals and runs synthetic.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {mkdirSync,mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {decide, plan, verifyAssets} from './release.mjs';
import * as release from './release.mjs';
import {targets, binaryName, sums, digest, elf, mac, windows, scan, linkage} from './package.mjs';

const beta = 'v0.1.0-beta.1';
const asset = Buffer.from('synthetic shell');
const index = JSON.stringify({files:[{path:'index.html',size:asset.length,sha256:digest(asset)}]});
const expected = [Buffer.from(index),asset].map(b => b.toString('base64'));
function fixture(target) {
  const b = Buffer.alloc(208);
  if (target.endsWith('musl')) {
    b.set([127,69,76,70,2,1,1]); b.writeUInt16LE(3,16);
    b.writeUInt16LE(target === targets[0] ? 62 : 183,18);
    b.writeUInt32LE(1,20); b.writeUInt16LE(64,52);
    b.writeBigUInt64LE(64n,32); b.writeUInt16LE(56,54); b.writeUInt16LE(2,56);
    b.writeUInt32LE(1,64); b.writeBigUInt64LE(208n,96); b.writeBigUInt64LE(208n,104);
    b.writeUInt32LE(2,120); b.writeBigUInt64LE(176n,128); b.writeBigUInt64LE(32n,152);
  } else if (target.endsWith('darwin')) {
    b.writeUInt32LE(0xfeedfacf); b.writeUInt32LE(target.startsWith('aarch64') ? 0x100000c : 0x1000007,4);
  } else {
    b.write('MZ'); b.writeUInt32LE(128,60); b.write('PE\0\0',128); b.writeUInt16LE(0x8664,132);
  }
  return Buffer.concat([b,Buffer.from(index),asset]);
}
function synthetic(tag = beta) {
  const sha = 'a'.repeat(40), now = 1800000000000, runId = '123';
  const artifacts = targets.map(target => ({name:binaryName(tag,target), bytes:fixture(target)}));
  const context = {runId,time:now-100,toolchain:'1.100.1',ui:digest(index)};
  const files = targets.map((target,i) => {
    const report = target.endsWith('musl') ? '' : target.endsWith('darwin') ?
      'deliver:\n\t/usr/lib/libSystem.B.dylib (compatibility version 1.0.0)\n' : 'KERNEL32.dll\n';
    const proof = 'shell: measured=1 limit=61440 margin=61439\ninline: measured=1 limit=5120 margin=5119\n'+
      'precache: measured=1 limit=184320 margin=184319\nverified grant and crash recovery\nembedded '+context.ui+'\nbinary '+digest(artifacts[i].bytes)+'\n';
    return {
    target, name:artifacts[i].name, size:artifacts[i].bytes.length, digest:digest(artifacts[i].bytes),
    toolchain:'1.100.1', linkage:linkage(target), ui:context.ui,
    report,reportSha256:digest(report),proof,
    evidence:{sha,tag,runId,time:context.time,id:digest(proof),status:'pass'}
    };
  });
  const manifest = {sha,tag,runId,gateRun:'345',files,notes:plan(tag).draft.body};
  const approval = {kind:'promote',sha,tag,targets:[...targets],gateRun:'345',runId,
    notesSha256:digest(manifest.notes+'\nSynthetic generated notes'),manifestSha256:digest(JSON.stringify(manifest))};
  const data = {event:'push',ref:'refs/tags/'+tag,tag,sha,packageVersion:tag.slice(1),tagSha:sha,
    ancestor:true,created:true,gateRun:'345',tags:[],releases:[],now,context,expected,manifest,artifacts,sums:sums(files)};
  return {data,approval};
}
function reject(change, reason) {
  const {data,approval} = synthetic();
  change(data,approval);
  const result = decide(data,approval);
  assert.equal(result.status,'blocked');
  assert.match(result.reasons.join(),reason);
}
test('AC-DLV-015 beta and rc promote only; exact draft, generated notes and no Latest', () => {
  for (const tag of [beta,'v1.2.3-rc.0']) {
    const {data,approval} = synthetic(tag);
    assert.deepEqual(decide(data,approval),{status:'allow',reasons:[]});
    const {draft,publish} = plan(tag);
    assert.deepEqual(draft,{tag_name:tag,draft:true,prerelease:true,make_latest:false,generate_release_notes:true,body:draft.body});
    assert.deepEqual(publish,{draft:false,prerelease:true,make_latest:false});
    for (const phrase of ['Beta warning','chmod +x','sha256sum -c SHA256SUMS.txt','shasum -a 256 -c'])
      assert.ok(draft.body.includes(phrase));
  }
  reject((d,a) => { d.manifest.notes = ''; a.manifestSha256 = digest(JSON.stringify(d.manifest)); },/notes/);
});
test('AC-DLV-015 first stable forbidden; no GA even after beta', () => {
  assert.throws(() => plan('v0.1.0'),/stable/);
  for (const tags of [[],[beta]]) reject(d => {
    d.tags = tags; d.tag = 'v0.1.0'; d.ref = 'refs/tags/'+d.tag; d.packageVersion = '0.1.0';
  }, /stable/);
});
test('AC-DLV-015 malformed tags and ref, version, SHA and ancestry', () => {
  for (const tag of ['1.0.0-beta.1','V1.0.0-beta.1','v01.0.0-beta.1','v1.01.0-rc.1','v1.0.01',
    'v1.0.0-alpha.1','v1.0.0-beta.01','v1.0.0-beta','v1.0.0-beta.','v1.0.0-BETA.1',
    'v1.0.0-rc.1.0','v1.0.0-beta.1+x','v1.0.0-beta.1\n','v1.0.0-beta.x','v1.0-rc.1'])
    assert.throws(() => plan(tag),/malformed/);
  for (const bad of [{tagSha:'c'.repeat(40)},{sha:'d'.repeat(40)},{ref:'refs/heads/main'},
    {packageVersion:'0.1.0'},{ancestor:false},{gateRun:'444'}])
    reject(d => Object.assign(d,bad),/candidate|approval|gate/);
});
test('AC-DLV-015 duplicate tag, updated tag or release stops', () => {
  for (const bad of [{tags:[beta]},{created:false},{releases:[beta]}])
    reject(d => Object.assign(d,bad),/resume the identical unpublished draft/);
});
test('AC-DLV-015 missing or extra target, embedded mismatch', () => {
  reject(d => d.artifacts.pop(),/target/);
  reject(d => d.artifacts.push({name:'extra',bytes:Buffer.from('bad')}),/target/);
  reject((d,a) => a.targets.pop(),/target/);
  reject((d,a) => {
    d.artifacts.pop(); d.manifest.files.pop(); d.sums = sums(d.manifest.files);
    a.manifestSha256 = digest(JSON.stringify(d.manifest));
  },/target/);
  reject((d,a) => {
    d.manifest.files[0].ui = 'a'.repeat(64); a.manifestSha256 = digest(JSON.stringify(d.manifest));
  },/embedded/);
});
test('AC-DLV-015 substituted bytes, name or checksums', () => {
  reject(d => d.artifacts[0].bytes[0] ^= 1,/digest/);
  reject(d => d.artifacts[0].name += 'x',/target|name/);
  reject(d => d.sums = d.sums.replace(d.manifest.files[0].digest,d.manifest.files[1].digest),/checksum/);
});
test('AC-DLV-015 expired or misbound evidence', () => {
  // Age the whole qualified run, not just a single claim: time equality
  // with the run is necessary but must never replace the freshness check.
  reject(d => { d.now += 8*24*60*60*1000; },/evidence/);
  for (const bad of [{time:1},{time:1800000000001},{sha:'d'.repeat(40)},{tag:'bad'},{runId:'99'},{status:'fail'}])
    reject((d,a) => {
      Object.assign(d.manifest.files[0].evidence,bad); a.manifestSha256 = digest(JSON.stringify(d.manifest));
    },/evidence/);
});
test('AC-DLV-027 separate approval, authorized dry-run only; closed inputs', () => {
  const {data,approval} = synthetic();
  assert.equal(decide(data).status,'blocked');
  reject((d,a) => a.manifestSha256 = 'c'.repeat(64),/approval/);
  reject((d,a) => d.approval = a,/fields/);
  reject((d,a) => a.kind = 'candidate',/approval/);
  reject(d => d.event = 'pull_request',/event/);
  reject(d => delete d.now,/fields/);
  reject((d,a) => a.source = 'candidate',/fields/);
  reject(d => d.manifest.files[0].evidence.extra = true,/fields/);
  const {manifest,artifacts,expected:_,sums:unused,...dispatch} = data;
  Object.assign(dispatch,{event:'workflow_dispatch',created:false,tagSha:null,ref:'refs/heads/main',dryRun:true});
  Object.assign(approval,{kind:'stage',manifestSha256:null,runId:null,notesSha256:null});
  assert.equal(decide(dispatch,approval).status,'allow');
  assert.equal(decide(dispatch).status,'blocked');
  assert.equal(decide({...dispatch,dryRun:false},approval).status,'blocked');
  for (const input of ['{','null','{"unknown":1}']) {
    const result = spawnSync(process.execPath,['ci/release.mjs'],{input,encoding:'utf8'});
    assert.equal(result.status,1);
    assert.equal(JSON.parse(result.stdout).status,'blocked');
  }
});
test('AC-DLV-015 compare all remote draft assets before publish', () => {
  const {data:{manifest,sums}} = synthetic();
  const assets = [...manifest.files,{name:'SHA256SUMS.txt',size:sums.length,digest:digest(sums)}]
    .map(({name,size,digest}) => ({name,size,digest:'sha256:'+digest,state:'uploaded'}));
  verifyAssets(assets,manifest);
  for (const bad of [{size:0},{digest:'wrong'},{name:'foreign'},{state:'open'}])
    assert.throws(() => verifyAssets([{...assets[0],...bad},...assets.slice(1)],manifest));
  assert.throws(() => verifyAssets(assets.slice(1),manifest));
});
test('AC-DLV-015 independent sorted two-space SHA256SUMS and sha256sum -c', () => {
  const dir = mkdtempSync(join(tmpdir(),'deliver-sums-'));
  try {
    const {data} = synthetic();
    const rows = data.artifacts.map(({name,bytes}) => {
      writeFileSync(join(dir,name),bytes);
      return [name,createHash('sha256').update(bytes).digest('hex')];
    });
    assert.equal(data.sums,rows.sort().map(([n,h]) => h+'  '+n+'\n').join(''));
    writeFileSync(join(dir,'SHA256SUMS.txt'),data.sums);
    const result = spawnSync('sha256sum',['-c','SHA256SUMS.txt'],{cwd:dir});
    if (result.error?.code !== 'ENOENT') assert.equal(result.status,0);
    const file = data.manifest.files[0];
    assert.throws(() => sums([file,file]));
    for (const name of ['../a','bad\\name','x\ny']) assert.throws(() => sums([{...file,name}]));
  } finally { rmSync(dir,{recursive:true}); }
});
test('AC-DLV-015 static ELF rejects PT_INTERP and DT_NEEDED', () => {
  const b = Buffer.alloc(208);
  b.set([127,69,76,70,2,1,1]); b.writeUInt16LE(3,16); b.writeUInt16LE(62,18);
  b.writeUInt32LE(1,20); b.writeUInt16LE(64,52);
  b.writeBigUInt64LE(64n,32); b.writeUInt16LE(56,54); b.writeUInt16LE(2,56);
  b.writeUInt32LE(1,64); b.writeBigUInt64LE(208n,96); b.writeBigUInt64LE(208n,104);
  b.writeUInt32LE(2,120);
  b.writeBigUInt64LE(176n,128); b.writeBigUInt64LE(32n,152);
  elf(b,targets[0]);
  b.writeUInt32LE(3,120); assert.throws(() => elf(b,targets[0]),/INTERP/);
  b.writeUInt32LE(2,120); b.writeBigUInt64LE(1n,176);
  assert.throws(() => elf(b,targets[0]),/NEEDED/);
  assert.throws(() => elf(b.subarray(0,128),targets[0]));
});
test('AC-DLV-027 system linkage and scan', () => {
  const sample = 'deliver:\n\t/usr/lib/libSystem.B.dylib (compatibility version 1.0.0, current version 1.0.0)\n';
  mac(sample);
  for (const path of ['@rpath','/opt','/usr/lib/../local']) assert.throws(() => mac(sample.replace('/usr/lib',path)));
  windows(['KERNEL32.dll','bcrypt.dll']);
  assert.throws(() => windows(['other.dll']));
  scan(Buffer.from('/src/deliver/crates/cli.rs'));
  for (const marker of ['/'+'home'+'/fake/', '/'+'Users'+'/fake/', 'C:\\Users\\','/.worktrees/','SYNTHETIC'])
    for (const encoding of ['utf8','utf16le']) assert.throws(() => scan(Buffer.from(marker,encoding),['SYNTHETIC']));
});
test('AC-DLV-015/025 real binary crash, reopen, embedded PWA and budgets', () => {
  const version = readFileSync('Cargo.toml','utf8').match(/^version = "([^"]+)"/m)[1];
  const args = ['ci/smoke.mjs','target/debug/deliver'];
  const result = spawnSync(process.execPath,[...args,version],{encoding:'utf8',timeout:60000});
  assert.equal(result.status,0,result.stderr);
  assert.match(result.stdout,/shell: measured=/);
  assert.equal(spawnSync(process.execPath,[...args,'0.0.0']).status,1);
});

test('AC-DLV-015 synthetic seal, approved run validation, relay and draft comparison', () => {
  const dir = mkdtempSync(join(tmpdir(),'deliver-policy-'));
  try {
    const {data,approval} = synthetic();
    const {manifest,artifacts,expected,sums:checksums,...facts} = data;
    const env = {GITHUB_RUN_ID:approval.runId,GITHUB_OUTPUT:join(dir,'outputs')};
    const put = (path,bytes) => writeFileSync(join(dir,path),bytes);
    const run = (mode,expected = 'allow',reason) => {
      const result = spawnSync(process.execPath,[resolve('ci/release.mjs'),mode],{cwd:dir,
        env:{...env,RELEASE_APPROVAL:JSON.stringify(approval),FACTS:JSON.stringify(facts)},encoding:'utf8'});
      assert.equal(JSON.parse(result.stdout).status,expected,result.stdout+result.stderr);
      assert.equal(result.status,expected === 'allow' ? 0 : 1);
      if (reason) assert.match(JSON.parse(result.stdout).reasons.join(),reason);
    };
    mkdirSync(join(dir,'incoming'));
    put('expected.json',JSON.stringify(expected));
    facts.context.time = Date.now()-1000;
    const run_started_at = new Date(facts.context.time).toISOString();
    for (const [i,file] of manifest.files.entries()) {
      file.evidence.time = facts.context.time;
      const {proof,evidence,...metadata} = file;
      const folder = 'incoming/package-'+file.target;
      mkdirSync(join(dir,folder));
      mkdirSync(join(dir,'incoming/smoke-'+file.target));
      put(folder+'/'+file.target+'.json',JSON.stringify(metadata));
      put(folder+'/'+file.name,artifacts[i].bytes);
      put('incoming/smoke-'+file.target+'/smoke.log',proof);
    }
    const promotion = {...facts};
    const record = {...approval,manifestSha256:digest(JSON.stringify(manifest))};
    Object.assign(facts,{event:'workflow_dispatch',created:false,tagSha:null,ref:'refs/heads/main',dryRun:true});
    Object.assign(approval,{kind:'stage',manifestSha256:null,runId:null,notesSha256:null});
    const proofPath = 'incoming/smoke-'+targets[0]+'/smoke.log';
    put(proofPath,manifest.files[1].proof);
    run('seal','blocked',/smoke digest/);
    put(proofPath,manifest.files[0].proof);
    put('incoming/smoke-'+targets[0]+'/extra','unexpected');
    run('seal','blocked',/unexpected/);
    rmSync(join(dir,'incoming/smoke-'+targets[0]+'/extra'));
    run('seal');
    assert.equal(readFileSync(join(dir,'bundle/manifest.json'),'utf8'),JSON.stringify(manifest));
    Object.assign(facts,promotion);
    delete facts.dryRun;
    Object.assign(approval,record);
    put('run.json',JSON.stringify({id:Number(approval.runId),event:'workflow_dispatch',path:'.github/workflows/release.yml',
      head_branch:'main',conclusion:'failure'}));
    run('validate','blocked');
    put('run.json',JSON.stringify({id:Number(approval.runId),event:'workflow_dispatch',path:'.github/workflows/release.yml',
      head_branch:'main',run_started_at,conclusion:'success'}));
    // Substitute an interpreter, updating even the approved digest. Both
    // the read-only validator and the writer must reopen the bytes.
    const invalid = Buffer.from(artifacts[0].bytes);
    invalid.writeUInt32LE(3,120);
    const forgedManifest = structuredClone(manifest);
    forgedManifest.files[0].digest = digest(invalid);
    forgedManifest.files[0].proof = manifest.files[0].proof.replace(manifest.files[0].digest,digest(invalid));
    forgedManifest.files[0].evidence.id = digest(forgedManifest.files[0].proof);
    const swap = (m,bytes) => {
      approval.manifestSha256 = digest(JSON.stringify(m));
      env.MANIFEST = JSON.stringify(m);
      put('bundle/'+artifacts[0].name,bytes);
      put('bundle/SHA256SUMS.txt',sums(m.files));
    };
    const staged = m => {
      put('bundle/manifest.json',JSON.stringify(m));
      put('bundle/'+targets[0]+'.json',JSON.stringify(m.files[0]));
      put('bundle/'+targets[0]+'.log',m.files[0].proof);
    };
    swap(forgedManifest,invalid);
    staged(forgedManifest);
    run('validate','blocked',/INTERP/);
    swap(manifest,artifacts[0].bytes);
    staged(manifest);
    run('validate');
    env.MANIFEST = JSON.stringify(manifest);
    rmSync(join(dir,'bundle/manifest.json'));
    for (const {target} of manifest.files) {
      rmSync(join(dir,'bundle/'+target+'.json'));
      rmSync(join(dir,'bundle/'+target+'.log'));
    }
    put('inventory.json','[]');
    swap(forgedManifest,invalid);
    run('plan','blocked',/INTERP/);
    swap(manifest,artifacts[0].bytes);
    run('plan');
    const draft = JSON.parse(readFileSync(join(dir,'draft.json')));
    const assets = [...manifest.files,{name:'SHA256SUMS.txt',size:checksums.length,digest:digest(checksums)}]
      .map(({name,size,digest}) => ({name,size,digest:'sha256:'+digest,state:'uploaded'}));
    const remote = {...draft,assets,body:draft.body+'\nSynthetic generated notes'};
    put('remote.json',JSON.stringify(remote));
    run('assets');
    put('remote.json',JSON.stringify({...remote,body:remote.body+' changed'}));
    run('assets','blocked');
    put('bundle/'+artifacts[0].name,'changed');
    run('plan','blocked');
  } finally { rmSync(dir,{recursive:true}); }
});

// Re-sign the synthetic claims and checksums: only independent observation
// can reject these fixtures, not a stale approval or a stale digest.
function forged(i,change,reason) {
  reject((d,a) => {
    const f = d.manifest.files[i], artifact = d.artifacts[i];
    change(artifact,f,d);
    f.size = artifact.bytes.length;
    f.proof = f.proof.replace(f.digest,digest(artifact.bytes));
    f.digest = digest(artifact.bytes);
    f.reportSha256 = digest(f.report);
    f.evidence.id = digest(f.proof);
    d.sums = sums(d.manifest.files);
    a.manifestSha256 = digest(JSON.stringify(d.manifest));
  },reason);
}
test('AC-DLV-015 independent ELF verification rejects forged static claims', () => {
  forged(0,a => a.bytes = Buffer.from('not an ELF dynamic libc.so /'+'home'+'/runner/x'),/ELF|host/);
  forged(0,a => a.bytes.writeUInt32LE(3,120),/INTERP/);
  forged(0,a => a.bytes.writeBigUInt64LE(0xffffn,72),/segment/);
  forged(1,a => a.bytes.writeBigUInt64LE(1n,176),/NEEDED/);
});
test('AC-DLV-015 trusted native report parsing and smoke proof', () => {
  forged(2,(_,f) => f.linkage = 'static',/linkage/);
  forged(2,(_,f) => f.report = f.report.replace('/usr/lib','/opt'),/macOS/);
  forged(4,(_,f) => f.report = 'private.dll',/Windows/);
  forged(0,(_,f) => f.proof = 'embedded '+f.ui+'\n',/smoke/);
});
test('AC-DLV-027 independent host and canary scan, bare and nested paths', () => {
  for (const marker of ['/'+'home'+'/runner','/'+'Users'+'/runner','/root','/root/',
    'C:\\Users\\runner','/src/deliver/'+'home'+'/runner','DELIVER_RELEASE_CANARY']) {
    forged(0,a => a.bytes = Buffer.concat([a.bytes,Buffer.from(marker)]),/host|canary/);
    for (const encoding of ['utf8','utf16le'])
      assert.throws(() => scan(Buffer.from(marker,encoding),['DELIVER_RELEASE_CANARY']));
  }
  scan(Buffer.from('/src/cargo/registry/src/lib.rs /src/deliver/crates /rooted'));
});
test('AC-DLV-025 approved embedded UI present, not merely a matching field', () => {
  for (const i of [0,2,4]) forged(i,a => a.bytes[a.bytes.length-1] ^= 1,/embedded/);
  forged(1,a => a.bytes[208] ^= 1,/embedded/);
});
test('AC-DLV-015 trusted run time, identity and compiler provenance', () => {
  for (const time of [NaN,'1799999999900',1800000000001,1799999999899])
    forged(0,(_,f) => f.evidence.time = time,/evidence/);
  forged(0,(_,f,d) => {
    d.context.time = d.now+1;
    for (const file of d.manifest.files) file.evidence.time = d.context.time;
  },/evidence/);
  forged(0,(_,f,d) => d.context.runId = '999',/run|evidence/);
  forged(0,(_,f,d) => d.context.toolchain = 'other',/toolchain/);
});

test('AC-DLV-015 native report digest independently pinned', () => {
  reject((d,a) => {
    d.manifest.files[4].report = 'bcrypt.dll\n';
    a.manifestSha256 = digest(JSON.stringify(d.manifest));
  },/linkage report mismatch/);
});
test('AC-DLV-015 wrong ELF e_machine', () => {
  forged(0,a => a.bytes = fixture(targets[1]),/invalid ELF/);
});
test('AC-DLV-015 wrong Mach-O cputype', () => {
  forged(2,a => a.bytes = fixture(targets[3]),/invalid Mach-O/);
});
test('AC-DLV-015 wrong PE machine', () => {
  forged(4,a => a.bytes.writeUInt16LE(0xaa64,132),/invalid PE/);
});
test('AC-DLV-027 Windows runner root in either separator and encoding', () => {
  for (const path of ['D:/a/','D:\\a\\repo','x:/a/work']) {
    for (const encoding of ['utf8','utf16le']) assert.throws(() => scan(Buffer.from(path,encoding)),/host/);
  }
  scan(Buffer.from('D:/assets/portable'));
});
test('AC-DLV-015 package CLI freezes bytes and report without running candidate', () => {
  const dir = mkdtempSync(join(tmpdir(),'deliver-native-'));
  try {
    const {data:{manifest,context,artifacts}} = synthetic();
    const {proof,evidence,...record} = manifest.files[2];
    writeFileSync(join(dir,'raw'),artifacts[2].bytes);
    writeFileSync(join(dir,'linkage.txt'),record.report);
    writeFileSync(join(dir,'expected.json'),JSON.stringify(expected));
    const result = spawnSync(process.execPath,[resolve('ci/package.mjs'),'raw','linkage.txt','expected.json'],
      {cwd:dir,encoding:'utf8',env:{TARGET:record.target,TAG:manifest.tag,GITHUB_RUN_ID:context.runId,
        FACTS:JSON.stringify({context}),GITHUB_WORKSPACE:dir,RUNNER_TEMP:dir}});
    assert.equal(result.status,0,result.stderr);
    assert.deepEqual(JSON.parse(readFileSync(join(dir,'stage',record.target+'.json'))),record);
    assert.deepEqual(readFileSync(join(dir,'stage',record.name)),artifacts[2].bytes);
  } finally { rmSync(dir,{recursive:true}); }
});
test('AC-DLV-015 smoke digest mismatch stops before execution', () => {
  const dir = mkdtempSync(join(tmpdir(),'deliver-precheck-'));
  try {
    const {data} = synthetic();
    const metadata = data.manifest.files[0];
    writeFileSync(join(dir,'expected.json'),JSON.stringify(expected));
    writeFileSync(join(dir,'package.json'),JSON.stringify(metadata));
    // An invalid executable cannot print a version. Require a pre-exec
    // digest rejection, not a spawn, version or permission failure.
    writeFileSync(join(dir,metadata.name),Buffer.alloc(metadata.size));
    const result = spawnSync(process.execPath,[resolve('ci/smoke.mjs'),metadata.name,beta,
      'expected.json','--verify-digest','package.json'],{cwd:dir,encoding:'utf8',env:{TARGET:targets[0]}});
    assert.equal(result.status,1);
    assert.match(result.stderr,/package digest mismatch/);
  } finally { rmSync(dir,{recursive:true}); }
});
test('AC-DLV-015 promotion rejects a proof for other bytes', () => {
  forged(0,(_,f,d) => f.proof = d.manifest.files[1].proof,/smoke digest/);
});

// Synthetic REST inventory; no Actions run, credentials or network.
const request = {kind:'stage',runId:'123',now:1800000000000};
const names = targets.flatMap(t => ['package-'+t,'smoke-'+t]);
function listing(keys = names) {
  const artifacts = keys.map((name,i) => ({name,id:101+i,expired:false,
    expires_at:new Date(request.now+60000).toISOString(),workflow_run:{id:123},
    digest:'sha256:'+digest(name)}));
  return {total_count:artifacts.length,artifacts};
}
test('AC-DLV-015 inventory selects exactly one listed ID per target, independent of order', () => {
  const data = listing([...names,'raw-other']);
  data.artifacts.reverse();
  const found = release.selectArtifacts(data,request);
  assert.deepEqual(found.map(a => a.name),names);
  assert.deepEqual(found.map(a => a.id),names.map((_,i) => 101+i));
  assert.throws(() => release.selectArtifacts({...data,total_count:101},request),/incomplete/);
});
test('AC-DLV-015 missing or wrongly named artifact blocks', () => {
  for (const keys of [names.slice(1),[...names.slice(1),'package-other'],[...names,'smoke-unapproved']])
    assert.throws(() => release.selectArtifacts(listing(keys),request),/artifact set/);
});
test('AC-DLV-015 duplicate artifact name or ID blocks', () => {
  assert.throws(() => release.selectArtifacts(listing([...names,names[0]]),request),/artifact set/);
  const data = listing();
  data.artifacts[1].id = data.artifacts[0].id;
  assert.throws(() => release.selectArtifacts(data,request),/duplicate artifact ID/);
});
test('AC-DLV-015 expired, non-numeric, unbound or malformed listed artifacts block', () => {
  for (const bad of [{expired:true},{expired:null},{expires_at:new Date(request.now).toISOString()},
    {expires_at:'invalid'},{id:0},{id:'101'},{id:'bad'},{id:1.5},{id:2**54},
    {workflow_run:{id:999}},{digest:null}]) {
    const data = listing();
    Object.assign(data.artifacts[2],bad);
    assert.throws(() => release.selectArtifacts(data,request),/invalid or expired artifact/);
  }
});
test('AC-DLV-027 IDs come only from run-scoped REST inventory; no caller override', async () => {
  const env = {GITHUB_REPOSITORY:'synthetic/repo',GITHUB_RUN_ID:'123',RUN_ID:'123',
    GITHUB_TOKEN:'synthetic',ARTIFACT_IDS:'999'};
  const mock = async (url,options) => {
    assert.equal(url,'https://api.github.com/repos/synthetic/repo/actions/runs/123/artifacts?per_page=100');
    assert.equal(options.redirect,'error');
    return {ok:true,json:async () => listing()};
  };
  const result = await release.resolveArtifacts('stage',env,mock,request.now);
  assert.equal(result.ids,'101,102,103,104,105,106,107,108,109,110');
  assert.throws(() => release.selectArtifacts(listing(),{...request,ids:'999'}),/fields/);
  await assert.rejects(release.resolveArtifacts('stage',{...env,RUN_ID:'124'},mock,request.now),/run/);
  await assert.rejects(release.resolveArtifacts('stage',env,async () => ({ok:false}),request.now),/inventory/);
});
test('AC-DLV-015 sealed artifact pin rejects substituted ID or archive digest', async () => {
  const data = listing(['sealed-123']);
  const env = {GITHUB_REPOSITORY:'synthetic/repo',GITHUB_RUN_ID:'456',RUN_ID:'123',GITHUB_TOKEN:'synthetic'};
  const lookup = kind => release.resolveArtifacts(kind,env,async () => ({ok:true,json:async () => data}),request.now);
  const {ids,pin} = await lookup('pin');
  assert.equal(ids,'101');
  env.ARTIFACT_PIN = pin;
  assert.equal((await lookup('sealed')).ids,ids);
  data.artifacts[0].id = 102;
  await assert.rejects(lookup('sealed'),/substitution/);
  data.artifacts[0].id = 101;
  data.artifacts[0].digest = 'sha256:'+digest('replaced');
  await assert.rejects(lookup('sealed'),/substitution/);
});

function workflowPolicy(source) {
  assert.match(source,/^on:\n  workflow_dispatch:\n/m);
  assert.match(source,/^  push:\n    tags: \['v\*-beta\.\*', 'v\*'\]$/m);
  assert.doesNotMatch(source,/pull_request|workflow_run|secrets\.|continue-on-error|id-token|latest successful/);
  assert.match(source,/^permissions:\n  contents: read\n\nconcurrency:/m);
  assert.doesNotMatch(source,/needs\.(build|package|smoke)\.outputs|needs\[['"](?:build|package|smoke)['"]\]/);
  assert.match(source,/cancel-in-progress: false/);
  for (const step of source.split(/uses: /).slice(1)) {
    assert.match(step,/^actions\/(checkout|setup-node|upload-artifact|download-artifact)@[a-f0-9]{40} # v\d+\.\d+\.\d+\n/);
    if (step.startsWith('actions/checkout')) assert.match(step,/^actions\/.*\n        with:\n          persist-credentials: false\n/);
  }
  const jobs = Object.fromEntries([...source.matchAll(/^  ([\w-]+):\n((?:    .*\n|\n)+)/gm)]
    .map(([,name,body]) => [name,body]));
  assert.equal(source.match(/:\s*write\b/g)?.length,1);
  assert.match(jobs.publish,/^    permissions:\n      contents: write\n    environment: release$/m);
  assert.match(jobs.publish,/^    if: github.event_name == 'push' && github.ref_type == 'tag'$/m);
  assert.match(jobs.publish,/needs: \[preflight, validate\]/);
  assert.match(jobs.publish,/node trusted\/ci\/release.mjs plan[\s\S]+node trusted\/ci\/release.mjs assets[\s\S]+--input publish.json/);
  for (const target of targets) {
    assert.ok(jobs.build.includes('target: '+target));
    assert.ok(jobs.package.includes('target: '+target));
    assert.ok(jobs.smoke.includes('target: '+target));
  }
  assert.match(jobs.build,/cargo build --release --locked -p deliver-cli --target "\$TARGET"/);
  assert.match(jobs['release-ready'],/needs: \[preflight, ui, build, package, smoke\]/);
  assert.match(jobs.package,/needs: \[preflight, build\]/);
  assert.match(jobs.smoke,/needs: \[preflight, package\]/);
  for (const job of [jobs.package,jobs.smoke])
    assert.match(job,/ref: \$\{\{ needs.preflight.outputs.base \}\}\n +fetch-depth: 0\n +path: trusted/);
  assert.match(jobs.smoke,/node trusted\/ci\/smoke.mjs "\$exe" "\$TAG" expected.json --verify-digest "native\/\$TARGET.json"/);
  assert.match(jobs.package,/node trusted\/ci\/package.mjs /);
  assert.doesNotMatch(jobs.package,/smoke\.mjs|chmod|(?:^|\n)\s*(?:- run: )?(?:["']?\$exe|\.?\/?raw\/deliver|\.?\/?stage\/deliver)/);
  assert.doesNotMatch(jobs.smoke,/overwrite:|actions: write|package\.mjs|github\.token|native-\$/);
  for (const job of [jobs.build,jobs.package,jobs.smoke])
    assert.doesNotMatch(job,/^    outputs:|actions: read/m);
  assert.match(jobs.package,/name: package-\$\{\{ matrix.target \}\}\n +path: stage\//);
  assert.match(jobs.smoke,/name: package-\$\{\{ matrix.target \}\}\n +path: native/);
  assert.equal(jobs.smoke.match(/upload-artifact@/g)?.length,1);
  assert.match(jobs.smoke,/upload-artifact@.*\n +with:\n +name: smoke-\$\{\{ matrix.target \}\}\n +path: smoke.log\n/);
  assert.match(jobs['release-ready'],/artifact-ids: \$\{\{ steps.inventory.outputs.ids \}\}\n +merge-multiple: false\n +path: incoming/);
  assert.match(jobs.validate,/ARTIFACT_PIN: \$\{\{ needs.preflight.outputs.pin \}\}/);
  assert.match(jobs.validate,/artifact-ids: \$\{\{ steps.inventory.outputs.ids \}\}/);
  for (const [name,job] of Object.entries(jobs)) {
    const kind = {preflight:'pin','release-ready':'stage',validate:'sealed'}[name];
    assert.equal(job.includes('actions: read'),Boolean(kind),name);
    if (kind) assert.ok(job.includes('node trusted/ci/release.mjs artifacts '+kind+'\n'));
  }
  for (const job of [jobs.build,jobs.package,jobs.smoke,jobs.validate,jobs.publish]) {
    assert.doesNotMatch(job,/\bnode (?!trusted\/)(?:\S*\/)?ci\/|ui\/dist\/manifest\.json/);
  }
  for (const job of [jobs.package,jobs.smoke,jobs['release-ready'],jobs.validate,jobs.publish])
    assert.match(job,/node trusted\/ci\/release.mjs inputs/);
  for (const job of [jobs['release-ready'],jobs.validate])
    assert.ok(job.includes('run-id: $'+'{{ needs.preflight.outputs.run }}\n'));
  for (const job of [jobs.preflight,jobs.validate,jobs.publish,jobs['release-ready']]) {
    assert.match(job,/node trusted\/ci\/release\.mjs /);
    assert.match(job,/path: trusted/);
    assert.doesNotMatch(job,/working-directory:|\bcd\s|NODE_OPTIONS|NODE_PATH|\bnode\s+(?!trusted\/ci\/)/);
  }
  assert.match(jobs.validate,/node trusted\/ci\/release\.mjs validate/);
  assert.match(jobs.preflight,/ref: refs\/heads\/main/);
  assert.match(jobs.preflight,/branches\/main/);
  assert.match(jobs.validate,/actions\/runs\/\$RUN_ID/);
  assert.match(jobs.publish,/artifact-ids: \$\{\{ needs.validate.outputs.relay \}\}/);
}
test('REQ-DLV-015/027 protected workflow and broken copies', () => {
  const source = readFileSync('.github/workflows/release.yml','utf8');
  workflowPolicy(source);
  for (const [before,after] of [
    [/@[a-f0-9]{40}/,'@v4'],['  build:\n','  build:\n    permissions:\n      contents: write\n'],
    ["publish:\n    if: github.event_name == 'push'","publish:\n    if: github.event_name == 'workflow_dispatch'"],
    ['node trusted/ci/package.mjs','"$exe" --version\n          node trusted/ci/package.mjs'],
    [' --verify-digest "native/$TARGET.json"',''],
    ['  smoke:\n','  smoke:\n    permissions:\n      actions: write\n'],
    ['  contents: read\n\nconcurrency:', '  contents: read\n  actions: read\n\nconcurrency:'],
    ['steps.inventory.outputs.ids','needs.package.outputs.ids'],
    ['steps.inventory.outputs.ids','needs.smoke.outputs.ids'],
    ['name: smoke-${{ matrix.target }}','name: package-${{ matrix.target }}'],
    ['path: smoke.log','path: native/'],
    ['artifact-ids: ${{ steps.inventory.outputs.ids }}','name: smoke-*'],
    ['merge-multiple: false','merge-multiple: true'],
    ['needs: [preflight, ui, build, package, smoke]','needs: [preflight, ui, build, package]'],
    ['node trusted/ci/package.mjs','node ci/package.mjs'],['node trusted/ci/smoke.mjs','node ci/smoke.mjs'],
    ['node trusted/ci/release.mjs plan','node ci/release.mjs plan'],
    ['test "$(git rev-parse HEAD)"','test "$(cat ui/dist/manifest.json)"'],
    ['environment: release',''],['target: '+targets[4],'target: other'],
    [/run-id: .*/,'run-id: latest'],['node trusted/ci/release.mjs validate','node candidate/ci/release.mjs validate'],
    ['  push:','  pull_request:\n  push:'],['persist-credentials: false','persist-credentials: true']
  ]) {
    const broken = source.replace(before,after);
    assert.notEqual(broken,source);
    assert.throws(() => workflowPolicy(broken),String(before));
  }
});
