// Plays a script through real MCP and reports it as pi --mode rpc would.
import {spawn} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {argv, env, exit, stdin, stdout} from 'node:process';
import {splitter} from '../relay.mjs';

const {script, server, options} = JSON.parse(readFileSync(argv[2], 'utf8'));
const {tokensPerTurn = 100, delayMs = 0, crash = false} = options;
const emit = event => stdout.write(JSON.stringify(event) + '\n');
let id = 0, send;

if (server.url) {
  const headers = {'Content-Type':'application/json', Accept:'application/json, text/event-stream'};
  send = async message => {
    const answer = await fetch(server.url, {method:'POST', headers, body:JSON.stringify(message)});
    const session = answer.headers.get('mcp-session-id');
    if (session) headers['Mcp-Session-Id'] = session;
    headers['MCP-Protocol-Version'] = '2025-11-25';
    const text = await answer.text();
    if (message.id === undefined) return;
    return JSON.parse((answer.headers.get('content-type') ?? '').includes('event-stream')
      ? text.split('\n').find(line => /^data:\s*\{/.test(line)).slice(5) : text);
  };
} else {
  const child = spawn(server.command, server.args, {env, stdio:['pipe','pipe','inherit']}), waiting = new Map();
  child.stdout.on('data', splitter(line => { const m = JSON.parse(line); waiting.get(m.id)?.(m); }));
  send = message => new Promise(resolve => {
    if (message.id === undefined) resolve(); else waiting.set(message.id, resolve);
    child.stdin.write(JSON.stringify(message) + '\n');
  });
}
const rpc = (method, params) => send({jsonrpc:'2.0', id:++id, method, params});
const ready = (async () => {
  await rpc('initialize', {protocolVersion:'2025-11-25', capabilities:{}, clientInfo:{name:'fake-agent', version:'1'}});
  await send({jsonrpc:'2.0', method:'notifications/initialized'});
})();

async function play(steps) {
  await ready;
  for (const step of steps) {
    emit({type:'turn_start'});
    if (delayMs) await new Promise(r => setTimeout(r, delayMs));
    const calls = typeof step === 'string' ? [] : step.map((c, i) => ({type:'toolCall', id:'call-' + id + '-' + i,
      name:c.tool.includes('mcp_resource') ? c.tool : 'mcp__deliver__' + c.tool, arguments:c.args}));
    emit({type:'message_end', message:{role:'assistant', stopReason:calls.length ? 'toolUse' : 'stop',
      content:calls.length ? calls : [{type:'text', text:step}], usage:{input:tokensPerTurn, output:0, totalTokens:tokensPerTurn}}});
    for (const {id:toolCallId, name:toolName, arguments:args} of calls) {
      const reply = toolName === 'read_mcp_resource' ? await rpc('resources/read', {uri:args.uri})
        : await rpc('tools/call', {name:toolName.replace('mcp__deliver__', ''), arguments:args});
      emit({type:'tool_execution_end', toolCallId, toolName, result:reply.result ?? reply.error, isError:!reply.result || reply.result.isError === true});
    }
    emit({type:'turn_end'});
  }
  emit({type:'agent_settled', aborted:false});
}

let phase = 0;
stdin.on('data', splitter(line => {
  if (crash) exit(3);
  if (JSON.parse(line).type === 'prompt') play(script[phase++] ?? ['Nothing left.']);
}));
stdin.on('end', () => exit(0));
