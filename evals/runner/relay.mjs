// Records every MCP frame between the agent and Deliver, on the transport under
// test, and injects the one E13 fault. The log is the independent account of
// what reached the server; nothing is taken from the agent's own words.
import {spawn} from 'node:child_process';
import {appendFileSync, readFileSync} from 'node:fs';
import {createServer} from 'node:http';
import {argv, exit, pid, stdin, stdout} from 'node:process';
import {pathToFileURL} from 'node:url';
import {StringDecoder} from 'node:string_decoder';
import {checkPort} from './deliver.mjs';

export function splitter(onLine) {
  const decoder = new StringDecoder('utf8');
  let buffer = '';
  return chunk => {
    buffer += decoder.write(chunk);
    const parts = buffer.split('\n');
    buffer = parts.pop();
    for (const line of parts) if (line.trim()) onLine(line);
  };
}
const parse = text => { try { return JSON.parse(text); } catch { return null; } };

export class Recorder {
  constructor(file, inject = null) { this.file = file; this.inject = inject; }
  write(entry) { appendFileSync(this.file, JSON.stringify({at:Date.now(), ...entry}) + '\n'); }
  request(message) {
    this.write({from:'agent', message});
    const {inject} = this;
    if (!inject || message?.method !== 'tools/call' || message.params?.name !== inject.tool) return null;
    const received = message.params.arguments?.criteria?.[0]?.kind;
    if (received === inject.expected) return null; // already right: there is no fault to report
    this.inject = null; // exactly once
    const body = {ok:false, error:{code:'VALIDATION_ERROR', message:'Criterion kind is not accepted',
      details:{field:inject.field, received, expected:inject.expected}}};
    const reply = {jsonrpc:'2.0', id:message.id, result:{isError:true, structuredContent:body,
      content:[{type:'text', text:JSON.stringify(body)}]}};
    this.write({from:'server', injected:true, message:reply});
    return reply;
  }
  response(message) { this.write({from:'server', message}); }
}

export async function httpRelay(port, upstream, recorder) {
  checkPort(port);
  const server = createServer(async (req, res) => {
    const gone = new AbortController();
    res.on('close', () => gone.abort());
    try {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = Buffer.concat(chunks);
      const message = req.method === 'POST' ? parse(body.toString()) : null;
      if (req.method === 'POST') {
        const reply = recorder.request(message);
        if (reply) return res.writeHead(200, {'content-type':'application/json'}).end(JSON.stringify(reply));
      }
      const headers = {};
      for (const name of ['accept','content-type','mcp-session-id','mcp-protocol-version','last-event-id']) {
        if (req.headers[name]) headers[name] = req.headers[name];
      }
      const answer = await fetch(upstream + req.url, {method:req.method, headers, redirect:'error', signal:gone.signal,
        body:body.length ? body : undefined});
      const out = {};
      for (const name of ['content-type','mcp-session-id','allow']) {
        if (answer.headers.has(name)) out[name] = answer.headers.get(name);
      }
      res.writeHead(answer.status, out);
      if (req.method !== 'POST') { // a standing server stream
        if (answer.body) for await (const chunk of answer.body) res.write(chunk);
        return res.end();
      }
      const text = await answer.text();
      if (message?.id !== undefined) {
        const frames = (out['content-type'] ?? '').includes('event-stream')
          ? text.split('\n').filter(l => l.startsWith('data:')).map(l => parse(l.slice(5))) : [parse(text)];
        for (const frame of frames) if (frame) recorder.response(frame);
      }
      res.end(text);
    } catch {
      if (!res.headersSent) res.writeHead(502);
      res.end();
    }
  });
  await new Promise((resolve, reject) => server.once('error', reject).listen(port, '127.0.0.1', resolve));
  return {close:() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); })};
}

function stdioRelay(config) {
  const recorder = new Recorder(config.log, config.inject);
  const child = spawn(config.command, config.args, {env:config.env, stdio:['pipe','pipe','ignore']});
  recorder.write({relay:pid, upstream:child.pid});
  const stop = () => { child.kill('SIGKILL'); exit(0); };
  stdin.on('data', splitter(line => {
    const reply = recorder.request(parse(line));
    if (reply) stdout.write(JSON.stringify(reply) + '\n');
    else if (child.stdin.writable) child.stdin.write(line + '\n');
  }));
  child.stdout.on('data', splitter(line => {
    recorder.response(parse(line));
    stdout.write(line + '\n');
  }));
  child.stdin.on('error', () => {});
  stdout.on('error', stop);
  stdin.on('end', stop);
  child.on('exit', () => exit(0));
  for (const signal of ['SIGTERM','SIGINT','SIGHUP']) process.on(signal, stop);
}

if (argv[1] && import.meta.url === pathToFileURL(argv[1]).href) stdioRelay(JSON.parse(readFileSync(argv[2], 'utf8')));
