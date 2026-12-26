import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeBuild } from '../scripts/manifest.mjs';
import { pages } from '../scripts/serve.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const at = '2026-12-24T09:00:00.000Z';

/** The projects: address and name. */
export const PROJECTS = { billing: 'Payments', editorial: 'Publishing' };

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
    /** While set, the list of projects waits for it. */
    gate: null,
    /** While set, the event stream waits for it before its first byte, headers too. */
    hold: null,
    projects: { ...PROJECTS },
    /** Every request, in order. */
    log: [],
    async use(dir) { answer = await pages(dir); },
    count: (method, path) => site.log.filter((r) => r.method === method && r.path === path).length,
    push(slug, id) {
      const event = { event_id: id, project: slug, type: 'project.updated', entity_key: slug, actor: 'builder', source: 'mcp', payload: {}, created_at: at };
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
    if (url.pathname === '/api/v1/projects') {
      // The names of now, also when the answer has to wait.
      const projects = Object.entries(site.projects).map(([slug, name]) => (
        { slug, name, description: null, archived_at: null, created_at: at, stats: { by_state: {}, open_attention: 0, latest_grants: [], draft_specs: 0 } }));
      await site.gate;
      return data({ projects });
    }
    // Nothing is in the projects. These lists are what the pages ask for.
    const list = /^\/api\/v1\/projects\/[^/]+\/(events|specs|tasks|grants|webhooks|webhooks\/outbox|attention)$/.exec(url.pathname)?.[1].split('/').at(-1);
    if (list === 'attention') return data({ items: [], plans: [] });
    if (list) return data({ [list]: [] });
    return refuse(404, 'NOT_FOUND');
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
export async function release(dir, change, worker = (source) => source) {
  const { files } = JSON.parse(await readFile(join(root, 'dist', 'manifest.json'), 'utf8'));
  const contents = {};
  for (const { path } of files) if (path !== 'sw.js') contents[path] = await readFile(join(root, 'dist', path));
  change(contents);
  await writeBuild(resolve(dir), contents, worker(await readFile(join(root, 'sw.js'), 'utf8')));
  return dir;
}
/** The worker of 0.2.0-beta.3: the same but for the name of its cache, and it knows no other name. */
export const BETA_3 = (source) => [['"__CACHE__"', '"__CACHE__".replace("novalit", "deliver")'], ['(novalit|deliver)', 'deliver']].reduce((text, [from, to]) => {
  if (!text.includes(from)) throw new Error(`sw.js has no ${from}`);
  return text.replace(from, to);
}, source);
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
export const MANIFEST_ONLY = (files) => edit(files, 'manifest.webmanifest', '"name": "NovaLit"', '"name": "NovaLit 2"');
export const NEW_CODE = (files) => {
  const old = Object.keys(files).find((path) => /^assets\/main-.+\.js$/.test(path));
  const name = 'assets/main-RELEASE2.js';
  files[name] = Buffer.concat([files[old], Buffer.from('document.documentElement.dataset.release="2";\n')]);
  delete files[old];
  edit(files, 'index.html', old, name);
};
