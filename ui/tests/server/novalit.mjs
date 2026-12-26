import { spawn, spawnSync } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { request as forward } from 'node:http';
import { createServer } from 'node:http';
import { dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { setTimeout as wait } from 'node:timers/promises';

/** A real `novalit serve` for the contract tests: its own folder, database, token and port, gone
 *  afterwards. It never looks at the settings or the database of the person who runs the tests. */
const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const BIN = resolve(process.env.NOVALIT_BIN ?? join(root, '..', 'target', 'debug', 'novalit'));
export const sha256 = (text) => createHash('sha256').update(text).digest('hex');

export async function startNovaLit(port) {
  if (port < 7500 || port > 7599) throw new Error('Use a scratch port from 7500 to 7599');
  if (!existsSync(BIN)) throw new Error('There is no novalit binary. Run `cargo build -p novalit-cli` in the repository, or set NOVALIT_BIN.');
  await mkdir(join(root, 'server-data'), { recursive: true });
  const dir = await mkdtemp(join(root, 'server-data', 'run-'));
  const token = randomBytes(24).toString('hex');
  const env = { PATH: process.env.PATH, HOME: dir, XDG_CONFIG_HOME: dir, XDG_DATA_HOME: dir, NOVALIT_TOKEN: token };
  const db = join(dir, 'test.db');
  const made = spawnSync(BIN, ['init', '--db', db], { env, encoding: 'utf8' });
  if (made.status !== 0) throw new Error(`novalit init failed: ${made.stderr}`);
  const base = `http://127.0.0.1:${port}`;
  let running = null;

  async function start() {
    const process_ = spawn(BIN, ['serve', '--bind', `127.0.0.1:${port}`, '--db', db], { env, stdio: ['ignore', 'ignore', 'pipe'] });
    let said = '';
    process_.stderr.on('data', (part) => { said = (said + part).slice(-2000); });
    running = process_;
    for (let i = 0; i < 100; i += 1) {
      if (process_.exitCode !== null) throw new Error(`novalit serve ended: ${said}`);
      if (await fetch(`${base}/api/v1/health`, { headers: { authorization: `Bearer ${token}` } }).then(() => true, () => false)) return;
      await wait(50);
    }
    throw new Error(`novalit serve did not answer: ${said}`);
  }
  async function stop() {
    const process_ = running;
    running = null;
    if (!process_ || process_.exitCode !== null) return;
    const ended = new Promise((done) => process_.once('exit', done));
    process_.kill('SIGTERM');
    // An open event stream may hold a polite stop back.
    const force = setTimeout(() => process_.kill('SIGKILL'), 1500);
    await ended;
    clearTimeout(force);
  }

  /** What agents and the command line do, which the web client does not. */
  async function call(method, path, body) {
    const response = await fetch(`${base}/api/v1${path}`, {
      method,
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', 'idempotency-key': randomUUID(), 'x-novalit-source': 'mcp', 'x-novalit-actor': 'writer' },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const answer = await response.json();
    if (!response.ok) throw new Error(`${method} ${path}: ${response.status} ${JSON.stringify(answer.error)}`);
    return answer.data;
  }
  /** Changes a stored copy behind the back of the server, which refuses to do that itself. */
  function breakCopy(slug, taskKey, content) {
    const file = new DatabaseSync(db, { timeout: 5000 });
    try {
      const { sql } = file.prepare("SELECT sql FROM sqlite_master WHERE name = 'artifact_copies_no_UPDATE'").get();
      file.exec('BEGIN IMMEDIATE; DROP TRIGGER artifact_copies_no_UPDATE');
      const { changes } = file.prepare(`UPDATE artifact_copies SET content = ? WHERE task_id =
        (SELECT t.id FROM tasks t JOIN projects p ON p.id = t.project_id WHERE p.slug = ? AND t.task_key = ?)`).run(content, slug, taskKey);
      file.exec(sql);
      file.exec('COMMIT');
      if (changes !== 1) throw new Error(`${taskKey} has no copy`);
    } finally {
      file.close();
    }
  }
  const listeners = [];
  /** A real `novalit listen`. Its command writes each event to a file, one on a line. */
  async function listen(slug, name, events) {
    const file = join(dir, `${slug}-${name}.jsonl`);
    const process_ = spawn(BIN, ['--server', base, '--project', slug, 'listen', '--name', name, '--on', events.join(','), '--', process.execPath, '-e', "require('fs').appendFileSync(process.argv[1], require('fs').readFileSync(0))", file], { env, stdio: ['ignore', 'ignore', 'pipe'] });
    listeners.push(process_);
    await new Promise((done, failed) => {
      let said = '';
      process_.stderr.on('data', (part) => { said += part; if (said.includes('Listening as')) done(); });
      process_.once('exit', () => failed(new Error(`novalit listen ended: ${said}`)));
    });
    return {
      heard: () => (existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n').map((line) => JSON.parse(line)) : []),
      stop: async () => {
        const ended = new Promise((done) => process_.once('exit', done));
        process_.kill('SIGTERM');
        await ended;
      },
    };
  }
  /** A pulse that a listener lost. It would take twelve minutes of real tries, so this says over the same line that they failed. */
  async function lose(slug, name, events, happen) {
    const say = (body) => call('POST', `/projects/${slug}/listeners/${name}/session`, body);
    const { lease } = await say({ action: 'start', events, limit: 30 });
    await happen();
    const { event } = await say({ action: 'poll', lease });
    await say({ action: 'finish', lease, event_id: event.event_id, reason: { exit: 1 } });
    await say({ action: 'release', lease });
    return event;
  }
  await start();
  return {
    base, token, call, start, stop, breakCopy, listen, lose,
    remove: async () => {
      for (const l of listeners) if (l.exitCode === null) l.kill('SIGKILL');
      await stop();
      await rm(dir, { recursive: true, force: true });
    },
  };
}

/** The finished build and the real API behind one address, as they will be in the product. The
 *  request looks to the server as if the page came from it. */
export async function startSite(port, base, { serve, pagePort = port + 1 }) {
  const page = await serve(pagePort, { dir: 'dist' });
  const api = new URL(base);
  const site = createServer((request, response) => {
    const target = request.url.startsWith('/api/') ? { port: api.port, headers: { ...request.headers, host: api.host, ...(request.headers.origin ? { origin: api.origin } : {}) } } : { port: pagePort, headers: request.headers };
    const outgoing = forward({ host: '127.0.0.1', path: request.url, method: request.method, ...target }, (answer) => {
      response.writeHead(answer.statusCode, answer.headers);
      response.flushHeaders();
      answer.pipe(response);
      // A server that is gone in the middle of an answer: the browser has to notice.
      answer.on('close', () => { if (!answer.complete) response.destroy(); });
    });
    outgoing.on('error', () => response.destroy());
    response.on('close', () => outgoing.destroy());
    request.pipe(outgoing);
  });
  await new Promise((done) => site.listen(port, '127.0.0.1', done));
  return {
    url: `http://127.0.0.1:${port}/`,
    close: () => { site.closeAllConnections(); site.close(); page.closeAllConnections(); page.close(); },
  };
}

export { serve } from '../../scripts/serve.mjs';
