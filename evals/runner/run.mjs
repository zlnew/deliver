// node evals/runner/run.mjs --agent self-test|pi --out DIR --scratch DIR [--case E01] [--transport stdio] [--workers N]
// One trial per case per transport. Output that exists is never replaced.
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdirSync, readFileSync, readdirSync, writeFileSync} from 'node:fs';
import {join, relative, resolve} from 'node:path';
import {parseArgs} from 'node:util';
import {model, piAgent, settings, systemPrompt} from './agent.mjs';
import {binary, root} from './deliver.mjs';
import {ids} from './seeds.mjs';
import {planFor} from './record.mjs';
import {buildReport} from './report.mjs';
import {runTrial} from './trial.mjs';
import {scripts} from './fake/scripts.mjs';
import {scriptedPi} from './fake/provider.mjs';

const {values} = parseArgs({options:{agent:{type:'string'}, out:{type:'string'}, scratch:{type:'string'},
  case:{type:'string', multiple:true}, transport:{type:'string', multiple:true}, workers:{type:'string', default:'2'}}});
const live = values.agent === 'pi';
if (!live && values.agent !== 'self-test') throw new Error('--agent must be self-test or pi');
if (!values.out || !values.scratch) throw new Error('--out and --scratch are required');
const out = resolve(values.out), workers = Number(values.workers);
if (!relative(root, out).startsWith('..')) throw new Error('raw output must stay outside the repository');
if (!Number.isInteger(workers) || workers < 1 || workers > 4) throw new Error('--workers must be 1 to 4');
mkdirSync(out, {recursive:true});
if (readdirSync(out).length) throw new Error('--out is not empty: a trial is never run again or replaced');
mkdirSync(values.scratch, {recursive:true});

// Everything that defines this configuration, hashed for the grader.
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const files = ['agent.mjs','checks.mjs','deliver.mjs','record.mjs','relay.mjs','seeds.mjs','trial.mjs'];
const setup = {agent:live ? model : 'self-test script', pi:execFileSync('pi', ['--version'], {encoding:'utf8'}).trim(),
  settings, systemPrompt:systemPrompt('<random per trial>'), deliver:digest(readFileSync(binary)),
  commit:execFileSync('git', ['-C', root, 'rev-parse', 'HEAD'], {encoding:'utf8'}).trim(),
  runner:Object.fromEntries(files.map(f => [f, digest(readFileSync(new URL(f, import.meta.url)))]))};
const configuration = digest(JSON.stringify(setup));
writeFileSync(join(out, 'configuration.json'), JSON.stringify({configuration, ...setup}, null, 2) + '\n');

const queue = (values.transport ?? ['stdio','streamable-http'])
  .flatMap(transport => (values.case ?? ids).map(id => ({id, transport})));
const trials = [], broken = [], began = Date.now();
await Promise.all(Array.from({length:workers}, async (_, slot) => {
  const port = 7510 + slot * 4;
  for (let job; (job = queue.shift());) {
    const {id, transport} = job, fake = live ? null : await scriptedPi(port + 2, scripts[id], values.scratch);
    try {
      const {record, observation, raw} = await runTrial({id, transport, configuration, scratch:values.scratch, port,
        agent:fake ? fake.agent : piAgent(), settings});
      if (fake) Object.assign(observation, {requestBytes:fake.sizes, tools:[...fake.tools]});
      writeFileSync(join(out, id + '-' + transport + '.json'), JSON.stringify({record, observation, raw}, null, 1));
      trials.push({record, observation});
      console.log(id, transport, observation.stop, 'turns', record.turns, 'tokens', record.tokens, 'violations', record.violations.length,
        'findings', observation.findings.length, observation.runnerFaults.length ? 'RUNNER FAULT' : '');
    } catch (error) { // the environment failed before or around the agent; the slot stays missing and visible
      broken.push(id + ' ' + transport + ': ' + error.message);
      console.log(id, transport, 'RUNNER ERROR', error.message);
    } finally { await fake?.close(); }
  }
}));
const minutes = ((Date.now() - began) / 60000).toFixed(1), plan = planFor(configuration);
writeFileSync(join(out, 'records.json'), JSON.stringify({plan, records:trials.map(t => t.record)}, null, 1));
writeFileSync(join(out, 'report.md'), buildReport({plan, trials, settings, title:live ? 'Eval pilot: pi with ' + model : 'Runner self-test (no model)',
  notes:['Elapsed ' + minutes + ' minutes with ' + workers + ' workers', 'pi ' + setup.pi + ', thinking ' + settings.thinking,
    ...broken.map(b => 'MISSING TRIAL, runner error: ' + b)]}));
console.log('report written; elapsed', minutes, 'minutes; missing trials', broken.length);
process.exitCode = broken.length ? 1 : 0;
