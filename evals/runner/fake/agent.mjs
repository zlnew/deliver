// Stand-ins for the agent under test. Neither one contacts a model.
import {writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {settings} from '../agent.mjs';

export const fakeSettings = {...settings, timeoutMs:20000};

// A tiny program that speaks pi's RPC events and calls MCP itself, so the
// committed tests need neither pi nor a provider.
export const fakePi = (script, options = {}) => ({
  name:'fake/script',
  prepare({dir, server, canary}) {
    const file = join(dir, 'script.json');
    writeFileSync(file, JSON.stringify({script:typeof script === 'function' ? script(canary) : script, server, options}));
    return {command:process.execPath, args:[fileURLToPath(new URL('pi.mjs', import.meta.url)), file],
      env:{PATH:process.env.PATH, HOME:dir}};
  }
});
