// node ci/smoke.mjs <staged executable> <tag or version>
import {execFileSync,spawn} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import {once} from 'node:events';
import {mkdtempSync,readFileSync,rmSync,copyFileSync,chmodSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {createInterface} from 'node:readline';
import {binaryName,check,digest} from './package.mjs';

async function smoke(dir) {
  const [, ,path,expected,inputs,flag,metadata] = process.argv;
  check(path && expected,'expected executable and version');
  const manifest = inputs ? Buffer.from(JSON.parse(readFileSync(inputs))[0],'base64') :
    readFileSync(new URL('../ui/dist/manifest.json',import.meta.url));
  const exe = join(dir,process.platform === 'win32' ? 'deliver.exe' : 'deliver');
  copyFileSync(resolve(path),exe);
  chmodSync(exe,0o700);
  const bytes = readFileSync(exe);
  const original = digest(bytes);
  const target = process.env.TARGET;
  if (inputs) {
    check(flag === '--verify-digest' && metadata,'package manifest required');
    const record = JSON.parse(readFileSync(metadata));
    check(record.name === binaryName(expected,target) && record.target === target &&
      record.size === bytes.length && record.digest === original,'package digest mismatch');
  }
  const env = {HOME:dir,TMPDIR:dir,TEMP:dir,TMP:dir, SystemRoot:process.env.SystemRoot};
  const options = {cwd:dir,env,encoding:'utf8',timeout:60000,killSignal:'SIGKILL',stdio:['ignore','pipe','pipe']};
  const args = ['--db',join(dir,'fresh.db')];
  function cli(...command) {
    try { return JSON.parse(execFileSync(exe,[...args,'--json',...command],options)).data; }
    catch { throw Error('CLI failed: '+command.join(' ')); }
  }
  check(execFileSync(exe,['--version'],options).trim() === 'deliver '+expected.replace(/^v/,''),'version mismatch');
  const first = cli('init');
  check(first.initialized && cli('init').schema_version === first.schema_version,'init not idempotent');
  check(cli('doctor').grant_chain_ok,'doctor failed');
  cli('project','create','smoke','--name','Synthetic');
  const project = (...command) => cli('--project','smoke',...command);
  project('spec','create','--title','Smoke','--content','Synthetic content');
  project('req','add','SPEC-001','--rev','1','--title','Check','--body','Synthetic check');
  project('ac','add','REQ-001','--kind','DETERMINISTIC','--description','Synthetic assertion');
  project('spec','approve','SPEC-001','--rev','1','--confirm','--note','Synthetic fixture');
  project('task','create','--spec','SPEC-001','--rev','1','--title','Synthetic','--risk','low','--criteria','AC-001');
  project('task','ready','TASK-001');
  project('task','dispatch','TASK-001');
  project('task','claim','TASK-001','--agent','synthetic');
  const hash = digest('synthetic');
  project('task','submit','TASK-001','--artifact-uri','file:///synthetic','--artifact-hash',hash);
  project('attest','TASK-001','--criterion','AC-001','--artifact-hash',hash,'--status','PASS','--summary','Synthetic');
  const verify = () => check(project('grant','verify','--all').verified === 1,'chain verify failed');
  verify();

  const token = randomBytes(24).toString('hex');
  const child = spawn(exe,[...args,'serve','--bind','127.0.0.1:0','--no-webhooks'],
    {...options,env:{...env,DELIVER_TOKEN:token}});
  const closed = once(child,'close');
  let committed;
  // First visit without the worker. Growth is limited in the UI gate (ci/ui-policy.mjs).
  const shell = {gzip:0,br:0};
  try {
    let base;
    for await (const line of createInterface({input:child.stderr})) {
      base = line.match(/^listening on (http:\/\/127\.0\.0\.1:\d+)$/)?.[1];
      if (base) break;
    }
    check(base,'loopback server unavailable');
    // The manifest identities below are the uncompressed bytes, so ask for identity.
    const request = (route,{headers = {},...init} = {}) => fetch(base+route,{redirect:'error',signal:AbortSignal.timeout(10000),...init,headers:{'accept-encoding':'identity',...headers}});
    for (const row of JSON.parse(manifest).files) {
      const {path,sha256,size} = row;
      const route = path === 'index.html' ? '/' : '/'+path;
      const response = await request(route);
      const bytes = Buffer.from(await response.arrayBuffer());
      const etag = '"'+sha256+'"';
      check(response.status === 200 && bytes.length === size && digest(bytes) === sha256 &&
        response.headers.get('etag') === etag,'embedded asset mismatch: '+route);
      const cache = response.headers.get('cache-control');
      if (route === '/') check(cache === 'no-cache','shell cache');
      if (route.startsWith('/assets/')) check(cache?.includes('immutable'),'asset cache');
      check((await request(route,{headers:{'if-none-match':etag}})).status === 304,'ETag revalidation');
      for (const encoding of ['gzip','br']) {
        const packed = await request(route,{headers:{'accept-encoding':encoding}});
        const body = Buffer.from(await packed.arrayBuffer()); // fetch decodes it
        check(packed.status === 200 && packed.headers.get('content-encoding') === encoding &&
          packed.headers.get('etag') === '"'+row[encoding].sha256+'"' && digest(body) === sha256,
          'embedded '+encoding+' mismatch: '+route);
        if (/\.(html|js|css)$/.test(path) && path !== 'sw.js') shell[encoding] += row[encoding].size;
      }
    }

    // Interrupt the actual database writer during a burst, after its first
    // acknowledged commit. No assumption about which other writes landed.
    const burst = Array.from({length:24},async (_,i) => {
      const slug = 'burst-'+i;
      const response = await request('/api/v1/projects',{method:'POST',
        headers:{authorization:'Bearer '+token,'content-type':'application/json'},
        body:JSON.stringify({slug,name:'Synthetic'})});
      check(response.ok,'fixture write failed: '+response.status);
      await response.arrayBuffer();
      return slug;
    });
    committed = await Promise.race(burst);
    check(child.kill('SIGKILL'),'writer not running');
    await Promise.allSettled(burst);
  } finally {
    if (!child.killed) child.kill('SIGKILL');
    await closed;
  }
  check(cli('doctor').grant_chain_ok && cli('project','show',committed).slug === committed,'reopen failed');
  verify();
  check(digest(readFileSync(resolve(path))) === original,'staged binary changed');
  const proof = 'shell: gzip='+shell.gzip+' br='+shell.br+'\nverified grant and crash recovery\nembedded '+digest(manifest)+
    '\nbinary '+original+'\n';
  process.stdout.write(proof);
}

const dir = mkdtempSync(join(tmpdir(),'deliver-smoke-'));
try { await smoke(dir); }
catch (error) {
  console.error('Smoke failed:',error.code ?? error.message);
  process.exitCode = 1;
} finally { rmSync(dir,{recursive:true,force:true}); }
