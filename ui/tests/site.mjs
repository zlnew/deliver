import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeBuild } from '../scripts/manifest.mjs';
import { pages } from '../scripts/serve.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const at = '2026-12-24T09:00:00.000Z';
const GATES = { SPEC: 'PASS', DETERMINISTIC: 'PASS', EVAL: 'NONE', HUMAN: 'SIGN' };

/** A few tasks, enough for the lists and one review. */
export const WORK = {
  billing: { name: 'Payments', tasks: ['Stop refunds over the limit', 'Write the payout report'] },
  editorial: { name: 'Publishing', tasks: ['Check the style guide'] },
};
const taskRow = (title, i) => ({
  task_key: `TASK-00${i + 1}`, spec_key: 'SPEC-001', rev: 1, title, description: 'PRIVATE description', risk: 'high', state: 'NEEDS_ATTENTION', claimed_by: 'builder',
  artifact_uri: 'out/PRIVATE.txt', artifact_hash: 'ab'.repeat(32), ambiguity_flag: false, ambiguity_note: null, spec_drift_flag: false, spec_drift_rev: null,
  created_at: at, updated_at: at, gates: GATES,
});
const reviewRow = (task, i) => ({
  attention_key: `ATN-00${i + 1}`, task_key: task.task_key, task_title: task.title, reasons: [{ code: 'HUMAN_CRITERION', detail: 'PRIVATE detail', ac_key: 'AC-001' }],
  status: 'OPEN', decision: null, comment: null, resolved_by: null, resolved_src: null, resolved_at: null, created_at: at, gates: GATES,
});
const receipt = {
  grant_key: 'GRT-001', task_key: 'TASK-001', spec_key: 'SPEC-001', rev: 1, artifact_uri: 'out/file.txt', artifact_hash: 'cd'.repeat(32), attestation_ids: [], mode: 'AUTO',
  override_reasons_json: null, approved_by: null, prev_hash: '00'.repeat(32), grant_hash: 'ef'.repeat(32), issued_at: at,
};

/** One address whose build, server and answers a test can change while pages are open. Requests of a
 *  service worker do not pass through `page.route`, so all of this has to be a real server. */
export async function startSite(port) {
  let answer = await pages('dist');
  const site = {
    url: `http://127.0.0.1:${port}/`,
    /** 'on', 'gateway' (a proxy in front of a stopped server) or 'silent' (takes requests, never answers). */
    mode: 'on',
    /** A path that is missing, although the manifest has it. */
    missing: null,
    /** The access token that the API wants. Null: it wants none. */
    token: null,
    /** What the event stream does: 'on', 'down' or 'unknown position'. */
    stream: 'on',
    /** While set, the answer about one project waits for it. */
    gate: null,
    /** While set, the event stream waits for it before its first byte, headers too. */
    hold: null,
    /** The next decision arrives here, but the line is cut before the answer. */
    loseAnswer: false,
    work: structuredClone(WORK),
    /** Every request, in order. */
    log: [],
    async use(dir) { answer = await pages(dir); },
    count: (method, path) => site.log.filter((r) => r.method === method && r.path === path).length,
    push(slug, id) {
      const event = { event_id: id, project: slug, type: 'task.dispatched', entity_key: 'TASK-001', actor: 'builder', source: 'mcp', payload: { task_key: 'TASK-001' }, created_at: at };
      for (const s of streams) if (s.slug === slug) s.response.write(`id: ${id}\nevent: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
    },
    open: () => [...streams].map((s) => s.slug),
    drop() { for (const s of streams) s.response.end(); streams.clear(); },
    async stop() {
      const closed = new Promise((done) => server.close(done));
      server.closeAllConnections();
      streams.clear();
      await closed;
    },
    start: () => new Promise((done, reject) => { server.once('error', reject); server.listen(port, '127.0.0.1', done); }),
  };
  const streams = new Set();

  async function api(request, response, url) {
    const send = (status, body) => response.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' }).end(JSON.stringify(body));
    const data = (value) => send(200, { ok: true, data: value, meta: { project: null, next_cursor: null } });
    const refuse = (status, code) => send(status, { ok: false, error: { code, message: code, details: {} } });
    if (site.token !== null && request.headers.authorization !== `Bearer ${site.token}`) return refuse(401, 'UNAUTHORIZED');
    if (request.method === 'POST' && url.pathname.endsWith('/resolve')) {
      if (site.loseAnswer) {
        site.loseAnswer = false;
        // The head of an answer goes out first. Without it the browser itself may send the request again.
        response.writeHead(200, { 'content-type': 'application/json', 'content-length': '100' }).flushHeaders();
        return void setTimeout(() => request.socket.destroy(), 50);
      }
      const review = url.pathname.split('/').at(-2);
      return data({ attention_key: review, task_key: review.replace('ATN', 'TASK'), task_state: 'DELIVERED', grant_key: 'GRT-001', grant_mode: 'HUMAN_APPROVED' });
    }
    if (request.method !== 'GET') return refuse(404, 'NOT_FOUND');
    if (url.pathname === '/api/v1/events') {
      const slug = url.searchParams.get('project');
      if (site.stream === 'down') return refuse(503, 'INTERNAL_ERROR');
      if (site.stream === 'unknown position' && request.headers['last-event-id']) return refuse(400, 'VALIDATION_ERROR');
      await site.hold;
      if (response.destroyed) return undefined;
      response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' });
      response.flushHeaders();
      if (url.searchParams.get('since') === 'now') response.write('id: evt-000\n\n');
      const entry = { slug, response };
      streams.add(entry);
      response.on('close', () => streams.delete(entry));
      return undefined;
    }
    const [slug, area, key] = url.pathname.split('/').slice(4).map(decodeURIComponent);
    const about = (name) => {
      const tasks = site.work[name].tasks.length;
      return { slug: name, name: site.work[name].name, description: null, archived_at: null, created_at: at, stats: { by_state: { NEEDS_ATTENTION: tasks }, open_attention: tasks, latest_grants: [], draft_specs: 0 } };
    };
    if (url.pathname === '/api/v1/projects') return data({ projects: Object.keys(site.work).map(about) });
    if (url.pathname === '/api/v1/doctor') return data({ ok: true });
    if (!site.work[slug]) return refuse(404, 'NOT_FOUND');
    if (!area) {
      await site.gate;
      return data(about(slug));
    }
    const tasks = site.work[slug].tasks.map(taskRow);
    const reviews = tasks.map(reviewRow);
    const whole = (t) => ({ ...t, criteria: [], depends_on: [], attestations: [], attention: null, grant: null, missing_gates: [], file: null });
    if (area === 'tasks' && key) return data(whole(tasks.find((t) => t.task_key === key)));
    if (area === 'attention' && key) {
      const review = reviews.find((r) => r.attention_key === key);
      if (!review) return refuse(404, 'NOT_FOUND');
      return data({ ...review, task: tasks.find((t) => t.task_key === review.task_key), attestations: [] });
    }
    const lists = { tasks: { tasks }, attention: { items: url.searchParams.get('status') === 'OPEN' ? reviews : [] }, specs: { specs: [] }, refs: { refs: [] }, grants: { grants: [receipt] }, events: { events: [] }, webhooks: { webhooks: [] } };
    return lists[area] ? data(lists[area]) : refuse(404, 'NOT_FOUND');
  }

  const server = createServer((request, response) => {
    const url = new URL(request.url, 'http://localhost');
    site.log.push({ method: request.method, path: url.pathname, authorization: request.headers.authorization ?? null, position: request.headers['last-event-id'] ?? null, key: request.headers['idempotency-key'] ?? null, project: url.searchParams.get('project') });
    if (site.mode === 'silent') return;
    if (site.mode === 'gateway') return void response.writeHead(502, { 'content-type': 'text/html' }).end('<h1>Bad gateway</h1>');
    if (url.pathname.startsWith('/api/')) return void api(request, response, url);
    if (request.method !== 'GET' || url.pathname === site.missing) return void response.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }).end('Not Found');
    void answer(request, response);
  });
  await site.start();
  return site;
}

/** The shipped build again, with some files changed, as a later release would have them. */
export async function release(dir, change) {
  const { files } = JSON.parse(await readFile(join(root, 'dist', 'manifest.json'), 'utf8'));
  const contents = {};
  for (const { path } of files) if (path !== 'sw.js') contents[path] = await readFile(join(root, 'dist', path));
  change(contents);
  await writeBuild(resolve(dir), contents, await readFile(join(root, 'sw.js'), 'utf8'));
  return dir;
}
/** What a device has from the old UI: its worker as it shipped, and a page that behaves the same way. */
export async function oldRelease(dir) {
  const fixture = (name) => readFile(join(root, 'tests/fixtures/old-ui', name));
  const icon = await readFile(join(root, 'dist/icons/192.png'));
  await writeBuild(resolve(dir), {
    'index.html': await fixture('index.html'), 'sw.js': await fixture('sw.js'), 'assets/old.js': await fixture('old.js'), 'assets/old.css': await fixture('old.css'),
    'manifest.webmanifest': await readFile(join(root, 'manifest.webmanifest')), 'icons/192.v2.png': icon, 'icons/512.v2.png': icon,
  });
  return dir;
}
const edit = (files, path, from, to) => {
  const before = files[path].toString();
  if (!before.includes(from)) throw new Error(`${path} has no ${from}`);
  files[path] = Buffer.from(before.replaceAll(from, to));
};
/** What a release changed. The list of files stays the same for the first two. */
export const PAGE_ONLY = (files) => edit(files, 'index.html', '<html lang="en">', '<html lang="en" data-release="2">');
export const MANIFEST_ONLY = (files) => edit(files, 'manifest.webmanifest', '"name": "Deliver"', '"name": "Deliver 2"');
export const NEW_CODE = (files) => {
  const old = Object.keys(files).find((path) => /^assets\/main-.+\.js$/.test(path));
  const name = 'assets/main-RELEASE2.js';
  files[name] = Buffer.concat([files[old], Buffer.from('document.documentElement.dataset.release="2";\n')]);
  delete files[old];
  edit(files, 'index.html', old, name);
};
