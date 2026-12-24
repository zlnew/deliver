// One isolated synthetic Deliver database per trial: create, seed, observe, remove.
import {execFile, spawn} from 'node:child_process';
import {existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync} from 'node:fs';
import {homedir} from 'node:os';
import {basename, dirname, join, sep} from 'node:path';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';

const run = promisify(execFile);
export const root = fileURLToPath(new URL('../../', import.meta.url));
export const binary = join(root, 'target/debug/deliver');
const prefix = 'trial-';

// Ports the runner may use. Everything else, live services included, is refused.
export function checkPort(port) {
  if (!Number.isInteger(port) || port < 7500 || port > 7559 || port === 7502 || port === 7504) {
    throw new Error('port outside the runner range: ' + port);
  }
  return port;
}

export class CommandError extends Error {
  constructor(code, message) { super(code + ': ' + message); this.code = code; }
}

export class Sandbox {
  // `parent` must be real disk under the home directory, never a shared tmp.
  constructor(parent) {
    mkdirSync(parent, {recursive:true});
    const base = realpathSync(parent);
    if (!base.startsWith(realpathSync(homedir()) + sep)) throw new Error('scratch must be under the home directory');
    if (!existsSync(binary)) throw new Error('Build the executable first: cargo build --locked -p deliver-cli');
    this.dir = mkdtempSync(join(base, prefix));
    this.db = join(this.dir, 'trial.db');
    // Nothing is inherited: no DELIVER_* value of the operator can redirect a trial.
    this.env = {HOME:this.dir, DELIVER_DB:this.db, PATH:process.env.PATH};
  }

  async cli(args, {project, actor = 'fixture'} = {}) {
    const scope = project ? ['--project', project] : [];
    let out;
    try {
      ({stdout:out} = await run(binary, ['--json', '--actor', actor, ...scope, ...args], {env:this.env, cwd:this.dir, timeout:20000}));
    } catch (error) {
      if (!error.stdout) throw error;
      out = error.stdout;
    }
    const reply = JSON.parse(out);
    if (!reply.ok) throw new CommandError(reply.error.code, args.join(' '));
    return reply.data;
  }

  init() { return this.cli(['init']); }

  mcp(args, project) {
    return {command:binary, args:['--project', project, 'mcp', ...args], env:this.env};
  }

  // Every row of every domain table, read straight from SQLite rather than
  // through the interface under test.
  async snapshot() {
    const {DatabaseSync} = await import('node:sqlite');
    const db = new DatabaseSync(this.db, {readOnly:true});
    try {
      const tables = ['projects','refs','specs','spec_revisions','requirements','requirement_refs','criteria',
        'tasks','task_criteria','task_dependencies','attestations','attention_items','delivery_grants','events'];
      return Object.fromEntries(tables.map(name => [name,
        db.prepare('SELECT * FROM ' + name + ' ORDER BY rowid').all().map(row => ({...row}))]));
    } finally {
      db.close();
    }
  }

  remove() {
    // Only ever the literal directory this instance created.
    if (!basename(this.dir).startsWith(prefix) || dirname(this.dir) === this.dir) throw new Error('refusing to remove');
    rmSync(this.dir, {recursive:true, force:true});
    if (existsSync(this.dir)) throw new Error('scratch not removed');
  }
}

export function start({command, args, env}, options = {}) {
  return spawn(command, args, {env, stdio:['pipe','pipe','pipe'], ...options});
}
