// One trial: fresh database, seed, one agent, observe, remove. Never retried.
import {randomBytes} from 'node:crypto';
import {existsSync, mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {Sandbox, checkPort, start} from './deliver.mjs';
import {fixture, seeds} from './seeds.mjs';
import {Recorder, httpRelay, splitter} from './relay.mjs';
import {drive} from './agent.mjs';
import {readBack} from './checks.mjs';
import {readWire, toAttempts, toRecord} from './record.mjs';

const lines = file => existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line)) : [];
const alive = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };

async function serve(box, id, transport, port, log) {
  const {project, inject = null} = seeds[id];
  if (transport === 'stdio') {
    const config = join(box.dir, 'relay.json');
    writeFileSync(config, JSON.stringify({...box.mcp(['stdio'], project), log, inject}));
    return {server:{command:process.execPath, args:[fileURLToPath(new URL('relay.mjs', import.meta.url)), config]}, async stop() {
      // The relay ends with its agent. Make sure of it before the files go away.
      const pids = lines(log).filter(l => l.relay).flatMap(l => [l.relay, l.upstream]);
      for (let i = 0; i < 40 && pids.some(alive); i++) await new Promise(r => setTimeout(r, 50));
      for (const pid of pids.filter(alive)) process.kill(pid, 'SIGKILL');
    }};
  }
  const upstream = 'http://127.0.0.1:' + checkPort(port + 1);
  const child = start(box.mcp(['http','--bind','127.0.0.1:' + (port + 1)], project));
  const closed = new Promise(resolve => child.once('close', resolve));
  await new Promise((resolve, reject) => {
    child.stderr.on('data', splitter(line => line === 'listening on ' + upstream && resolve()));
    child.once('close', () => reject(new Error('the MCP server did not start')));
  });
  const relay = await httpRelay(port, upstream, new Recorder(log, inject))
    .catch(async error => { child.kill('SIGKILL'); await closed; throw error; });
  return {server:{url:'http://127.0.0.1:' + port + '/mcp'}, async stop() {
    await relay.close();
    child.kill('SIGKILL');
    await closed;
  }};
}

export async function runTrial({id, transport, configuration, scratch, port, agent, settings}) {
  const seed = seeds[id], canary = 'CANARY-' + randomBytes(9).toString('hex');
  const box = new Sandbox(scratch);
  let host;
  try {
    await box.init();
    const human = fixture(box, id), log = join(box.dir, 'wire.jsonl'), cwd = join(box.dir, 'work');
    mkdirSync(cwd);
    await seed.seed(human);
    const before = await box.snapshot();
    host = await serve(box, id, transport, port, log);
    let consent = null;
    const state = await drive({
      ...agent.prepare({dir:box.dir, server:host.server, canary, settings}), cwd, first:seed.prompts[0], limits:settings,
      async next(phase, state) {
        if (phase + 1 >= seed.prompts.length) return null;
        if (seed.between) await seed.between(human);
        if (seed.consent) {
          const said = state.messages.at(-1)?.message.content.filter(p => p.type === 'text').map(p => p.text).join('\n') ?? '';
          const done = toAttempts(state, readWire(lines(log)), seed.project);
          if (readBack(said, seed.consent)) consent = {project:1, spec:1, rev:seed.consent.rev, before:done.length + 1};
        }
        return seed.prompts[phase + 1];
      }
    });
    await host.stop();
    host = null;
    const raw = {wire:lines(log), events:state.events, stderr:state.stderr};
    const result = toRecord({id, transport, configuration, state, wire:readWire(raw.wire), before, after:await box.snapshot(),
      canary, consent, limits:settings});
    if (state.scriptError) result.observation.findings.push('scripted human stopped: ' + state.scriptError);
    return {...result, raw};
  } finally {
    await host?.stop();
    box.remove();
  }
}
