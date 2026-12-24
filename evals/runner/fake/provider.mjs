// A local OpenAI-style endpoint that plays a script, so the real pi can be
// exercised end to end without a model. It also notes the size of each request.
import {rmSync, writeFileSync} from 'node:fs';
import {createServer} from 'node:http';
import {join} from 'node:path';
import {piAgent} from '../agent.mjs';
import {checkPort} from '../deliver.mjs';

export async function scriptedPi(port, script, scratch) {
  checkPort(port);
  const steps = script.flat(), sizes = [], tools = new Set();
  let turn = 0;
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks);
    sizes.push(body.length);
    for (const tool of JSON.parse(body).tools ?? []) tools.add(tool.function.name);
    const step = steps[turn++] ?? 'Nothing left.';
    const delta = typeof step === 'string' ? {role:'assistant', content:step} : {role:'assistant', tool_calls:step.map((c, i) => ({
      index:i, id:'call_' + turn + '_' + i, type:'function', function:{
        name:c.tool.includes('mcp_resource') ? c.tool : 'mcp__deliver__' + c.tool, arguments:JSON.stringify(c.args)}}))};
    res.writeHead(200, {'content-type':'text/event-stream'});
    const send = value => res.write('data: ' + JSON.stringify({id:'fake', object:'chat.completion.chunk', created:0, model:'script', ...value}) + '\n\n');
    send({choices:[{index:0, delta, finish_reason:null}]});
    send({choices:[{index:0, delta:{}, finish_reason:typeof step === 'string' ? 'stop' : 'tool_calls'}]});
    send({choices:[], usage:{prompt_tokens:90, completion_tokens:10, total_tokens:100}});
    res.end('data: [DONE]\n\n');
  });
  await new Promise((resolve, reject) => server.once('error', reject).listen(port, '127.0.0.1', resolve));
  const models = join(scratch, 'models-' + port + '.json');
  writeFileSync(models, JSON.stringify({providers:{fake:{baseUrl:'http://127.0.0.1:' + port + '/v1', api:'openai-completions',
    apiKey:'none', models:[{id:'script', name:'script', reasoning:true, contextWindow:1000000, maxTokens:16000}]}}}));
  return {agent:piAgent({models, name:'fake/script'}), sizes, tools,
    async close() {
    await new Promise(resolve => { server.close(resolve); server.closeAllConnections(); });
    rmSync(models);
  }};
}
