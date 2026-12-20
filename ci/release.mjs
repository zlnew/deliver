// TASK-038. Inputs are observations, not executable candidate code. Authority
// is a separate owner-controlled record, never a file in the download.
import {execFileSync} from 'node:child_process';
import {readFileSync,readdirSync,writeFileSync,appendFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import {binaryName,check,digest,linkage,sums,targets,validateTag} from './package.mjs';

const maxAge = 7*24*60*60*1000;
const duplicate = 'resume the identical unpublished draft under human control or abandon and issue a new version';
const hash = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const id = value => typeof value === 'string' && /^[1-9]\d*$/.test(value);
const exact = (list,expected) => Array.isArray(list) && list.length === expected.length &&
  expected.every(item => list.includes(item));
function fields(obj,keys) {
  check(obj && Object.getPrototypeOf(obj) === Object.prototype &&
    exact(Object.keys(obj),keys.split(' ')),'invalid fields');
}

export function plan(tag) {
  validateTag(tag);
  const body = [
    '**Beta warning:** This is pre-release software, not a stable release. Back up your data before testing.',
    'Download all binaries and SHA256SUMS.txt into one directory. Verify before running:',
    'sha256sum -c SHA256SUMS.txt (macOS: shasum -a 256 -c SHA256SUMS.txt).',
    'Select deliver-'+tag+'-<target> for your OS and CPU. Rename it to deliver and run chmod +x deliver',
    '(Windows: rename to deliver.exe). Place it on PATH and check deliver --version.'
  ].join('\n\n');
  const flags = {prerelease:true,make_latest:false};
  return {draft:{tag_name:tag,draft:true,...flags,generate_release_notes:true,body},
    publish:{draft:false,...flags}};
}

function authorize(d,a) {
  const push = d.event === 'push';
  check(push || d.event === 'workflow_dispatch','unknown event');
  validateTag(d.tag);
  check(Array.isArray(d.tags) && Array.isArray(d.releases) &&
    [...d.tags,...d.releases].every(x => typeof x === 'string'),'invalid inventory');
  check(!d.tags.includes(d.tag) && !d.releases.includes(d.tag) && d.created === push,duplicate);
  check(typeof d.sha === 'string' && /^[a-f0-9]{40}$/.test(d.sha) && !/^0+$/.test(d.sha) &&
    d.ancestor === true && d.packageVersion === d.tag.slice(1) && Number.isSafeInteger(d.now) && d.now > 0 &&
    (push ? d.ref === 'refs/tags/'+d.tag && d.tagSha === d.sha :
      d.ref === 'refs/heads/main' && d.dryRun === true && d.tagSha === null),'candidate mismatch');
  fields(a,'kind sha tag targets gateRun runId manifestSha256 notesSha256');
  check(exact(a.targets,targets),'unapproved targets');
  check(a.sha === d.sha && a.tag === d.tag && id(d.gateRun) && d.gateRun === a.gateRun &&
    (push ? a.kind === 'promote' && id(a.runId) && hash(a.manifestSha256) && hash(a.notesSha256) :
      a.kind === 'stage' && a.runId === null && a.manifestSha256 === null && a.notesSha256 === null),'approval or gate mismatch');
}

function verifyBundle(d,runId) {
  const {manifest:m,artifacts,sha,tag,now} = d;
  fields(m,'sha tag runId gateRun files notes');
  check(m.sha === sha && m.tag === tag && m.gateRun === d.gateRun && id(runId) && m.runId === runId,'manifest mismatch');
  check(m.notes === plan(tag).draft.body,'notes mismatch');
  check(exact(m.files.map(f => f.target),targets) &&
    exact(artifacts.map(f => f.name),targets.map(t => binaryName(tag,t))),'incomplete target set');
  for (const file of m.files) {
    fields(file,'target name size digest toolchain linkage ui evidence');
    const {target,name,evidence:e} = file;
    check(name === binaryName(tag,target) && file.linkage === linkage(target) &&
      file.toolchain === '1.100.1','target or toolchain mismatch');
    check(hash(file.ui) && file.ui === m.files[0].ui,'embedded mismatch');
    fields(e,'sha tag runId time id status');
    check(e.sha === sha && e.tag === tag && e.runId === runId && e.status === 'pass' &&
      typeof e.id === 'string' && /^[a-zA-Z0-9-]+$/.test(e.id) && Number.isSafeInteger(e.time) &&
      e.time <= now && now-e.time <= maxAge,'expired or misbound evidence');
    const artifact = artifacts.find(item => item.name === name);
    fields(artifact,'name bytes');
    check(Buffer.isBuffer(artifact.bytes) && file.size > 0 && file.size === artifact.bytes.length &&
      digest(artifact.bytes) === file.digest,'artifact digest mismatch');
  }
  check(d.sums === sums(m.files),'checksum mismatch');
}
const common = 'event ref tag sha packageVersion tagSha ancestor created gateRun tags releases now';
function validate(d,a) {
  const push = d.event === 'push';
  check(push || d.event === 'workflow_dispatch','unknown event');
  fields(d,common+(push ? ' manifest artifacts sums' : ' dryRun'));
  authorize(d,a);
  if (push) {
    verifyBundle(d,a.runId);
    check(digest(JSON.stringify(d.manifest)) === a.manifestSha256,'manifest approval mismatch');
  }
}
function verdict(fn) {
  try {
    fn();
    return {status:'allow',reasons:[]};
  } catch (error) {
    return {status:'blocked',reasons:[error.constructor === Error ? error.message : 'invalid input']};
  }
}
export const decide = (data,approval) => verdict(() => validate(data,approval));

export function verifyAssets(assets,manifest) {
  const checksums = sums(manifest.files);
  const expected = [...manifest.files,{name:'SHA256SUMS.txt',size:Buffer.byteLength(checksums),digest:digest(checksums)}];
  check(exact(assets.map(a => a.name),expected.map(f => f.name)) &&
    expected.every(f => assets.some(a => a.name === f.name && a.size === f.size &&
      a.digest === 'sha256:'+f.digest && a.state === 'uploaded')),'incomplete or changed draft assets');
}

// Actions adapter. Git reads only objects already present in the protected
// checkout. The workflow fetches API observations with read-only permissions.
const json = path => JSON.parse(readFileSync(path,'utf8'));
const output = (key,value) => appendFileSync(process.env.GITHUB_OUTPUT,key+'='+value+'\n');
const git = (...args) => execFileSync('git',['-C','trusted',...args],{encoding:'utf8'}).trim();
function preflight(a) {
  const {GITHUB_EVENT_NAME:event,GITHUB_REF:ref,GITHUB_SHA:head,SHA:sha,TAG:tag,DRY_RUN} = process.env;
  const push = event === 'push';
  validateTag(tag);
  check(/^[a-f0-9]{40}$/.test(sha),'invalid SHA');
  const allTags = git('for-each-ref','--format=%(refname:strip=2)','refs/tags').split('\n');
  const main = json('main.json');
  check(main.protected === true && main.commit.sha === git('rev-parse','HEAD'),'unprotected or moved main');
  const gate = json('gate.json');
  check(gate.path === '.github/workflows/ci.yml' && gate.head_branch === 'main' && gate.event === 'push' &&
    gate.head_sha === sha && gate.conclusion === 'success','CI gates not passed');
  const releases = json('releases.json');
  check(releases.length < 100,'inventory requires manual pagination');
  const facts = {event,ref,tag,sha,gateRun:String(gate.id),now:Date.now(),
    ancestor:git('merge-base',sha,'HEAD') === sha,
    packageVersion:git('cat-file','blob',sha+':Cargo.toml').match(/^\[workspace\.package\]\s+version = "([^"]+)"/m)?.[1],
    tagSha:push ? git('rev-parse','--verify','refs/tags/'+tag+'^{commit}') : null,
    created:push && json(process.env.GITHUB_EVENT_PATH).created === true,
    tags:allTags.filter(t => !push || t !== tag), releases:releases.map(r => r.tag_name),
    ...(!push && {dryRun:DRY_RUN === 'true'})};
  check(!push || head === sha,'candidate mismatch');
  authorize(facts,a);
  output('facts',JSON.stringify({...facts,tags:[],releases:[]}));
  output('base',git('rev-parse','HEAD'));
  output('run',push ? a.runId : process.env.GITHUB_RUN_ID);
}

function bundle(d,a,stage) {
  const dir = 'bundle/';
  const runId = stage ? process.env.GITHUB_RUN_ID : a.runId;
  const names = targets.map(t => binaryName(d.tag,t));
  const expected = [...names,...targets.flatMap(t => [t+'.json',t+'.log'])];
  if (!stage) expected.push('manifest.json','SHA256SUMS.txt');
  check(exact(readdirSync(dir),expected),'unexpected target files');
  const files = targets.map(t => {
    const file = json(dir+t+'.json');
    check(file.target === t && digest(readFileSync(dir+t+'.log')) === file.evidence.id,'report mismatch');
    return file;
  });
  const manifest = {sha:d.sha,tag:d.tag,runId,gateRun:d.gateRun,files,notes:plan(d.tag).draft.body};
  const encoded = JSON.stringify(manifest);
  const artifacts = names.map(name => ({name,bytes:readFileSync(dir+name)}));
  if (stage) {
    validate(d,a);
    verifyBundle({...d,manifest,artifacts,sums:sums(files)},runId);
    writeFileSync(dir+'manifest.json',encoded);
    writeFileSync(dir+'SHA256SUMS.txt',sums(files));
    output('manifest',digest(encoded));
  } else {
    check(readFileSync(dir+'manifest.json').equals(Buffer.from(encoded)),'manifest bytes mismatch');
    validate({...d,manifest,artifacts,sums:readFileSync(dir+'SHA256SUMS.txt','utf8')},a);
  }
  return manifest;
}
function cli(mode) {
  const a = JSON.parse(process.env.RELEASE_APPROVAL ?? 'null');
  if (!mode) {
    const d = json(0);
    for (const file of d.artifacts ?? []) file.bytes = Buffer.from(file.bytes,'base64');
    return validate(d,a);
  }
  if (mode === 'preflight') return preflight(a);
  const facts = {...JSON.parse(process.env.FACTS),now:Date.now()};
  if (mode === 'seal') return bundle(facts,a,true);
  check(facts.event === 'push','promotion requires tag');
  if (mode === 'validate') {
    const run = json('run.json');
    check(String(run.id) === a.runId && run.event === 'workflow_dispatch' && run.head_branch === 'main' &&
      run.path === '.github/workflows/release.yml' && run.conclusion === 'success','unqualified staging run');
    output('manifest',JSON.stringify(bundle(facts,a,false)));
    return;
  }
  // Only the approved public assets cross the artifact relay. Even after
  // waiting for the protected environment, rehash the entire download.
  const manifest = JSON.parse(process.env.MANIFEST);
  const names = targets.map(t => binaryName(facts.tag,t));
  check(exact(readdirSync('bundle'),[...names,'SHA256SUMS.txt']),'unexpected relay files');
  const artifacts = names.map(name => ({name,bytes:readFileSync('bundle/'+name)}));
  validate({...facts,manifest,artifacts,sums:readFileSync('bundle/SHA256SUMS.txt','utf8')},a);
  const {draft,publish} = plan(facts.tag);
  if (mode === 'plan') {
    check(!json('inventory.json').flat().some(r => r.tag_name === facts.tag),duplicate);
    writeFileSync('draft.json',JSON.stringify(draft));
    writeFileSync('names.txt',[...manifest.files.map(f => f.name),'SHA256SUMS.txt',''].join('\n'));
    return;
  }
  check(mode === 'assets','unknown command');
  const remote = json('remote.json');
  check(remote.draft === true && remote.prerelease === true && remote.tag_name === facts.tag &&
    remote.body.startsWith(draft.body) && remote.body.slice(draft.body.length).trim() &&
    digest(remote.body) === a.notesSha256,'draft or generated notes mismatch');
  verifyAssets(remote.assets,manifest);
  writeFileSync('publish.json',JSON.stringify(publish));
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const result = verdict(() => cli(process.argv[2]));
  console.log(JSON.stringify(result));
  process.exitCode = result.status === 'allow' ? 0 : 1;
}
