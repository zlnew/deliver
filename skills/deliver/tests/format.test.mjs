// The skill as a package: frontmatter, size, links, plain content.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { basename, dirname, join, posix } from 'node:path';
import { test } from 'node:test';
import { blocks, commands, pages, prose, read, references, skill } from './lib.mjs';

const main = () => { assert.ok(pages.has('SKILL.md'), 'SKILL.md is missing'); return pages.get('SKILL.md'); };
const frontmatter = () => main().match(/^---\n([\s\S]*?)\n---\n/)?.[1].split('\n') ?? [];

test('frontmatter has only a name and a one-line description', () => {
  const lines = frontmatter();
  assert.deepEqual(lines.map(line => line.split(':')[0]), ['name', 'description']);
  assert.equal(lines[0], 'name: deliver');
  assert.equal(basename(skill), 'deliver');
  const description = lines[1].slice('description: '.length);
  assert.ok(description.length > 200 && description.length <= 1024, 'length ' + description.length);
  // A plain YAML scalar in every parser: no key marker, comment, tag or quoting.
  assert.doesNotMatch(description, /: | #|[<>]|^["'\[{&*!|>%@`]/);
  assert.match(description, /\bUse when\b/);
  assert.doesNotMatch(description, /\b(I|you|your|my|we|our)\b/i, 'third person');
  for (const word of ['Deliver', 'deliver CLI', 'MCP', 'task', 'spec', 'evidence', 'approv', 'webhook']) {
    assert.ok(description.includes(word), 'trigger word ' + word);
  }
});

test('the body is a short map and the references stay readable in one go', () => {
  const body = main().replace(/^---\n[\s\S]*?\n---\n/, '');
  assert.ok(body.split('\n').length <= 200, 'lines ' + body.split('\n').length);
  assert.ok(Buffer.byteLength(body) < 20_000, 'about 5000 tokens');
  for (const [name, text] of pages) {
    assert.ok(text.split('\n').length <= 800 && Buffer.byteLength(text) <= 46_080, name + ' is too long');
  }
});

test('the never-do list comes first and holds every rule in full', () => {
  const [, first] = main().split(/^## /m);
  assert.match(first, /^Never\b/);
  const rules = first.split('\n').filter(line => line.startsWith('- '));
  const expected = [
    '- Never decide for the owner on your own, and never approve, reject or override your own work; never ask another agent to do it for you. A person decides.',
    '- Never count your own work as approved on your own initiative. When the owner explicitly decides, even about work you did, and tells you to run it, run the command with the owner as actor and their quoted instruction. You do not decide it; the owner did.',
    '- Never invent an artifact hash, or copy one from a message. Compute it from the bytes of the file you submit or checked.',
    '- Never pass `--confirm` (or `"confirm": true`) for a human decision without the owner\'s explicit and current instruction to run exactly that decision. First show the person the item. Pass it only after they chose that exact action on that exact key.',
    '- Never treat an old or general instruction as permission for a new decision.',
    '- For a human decision, record the owner\'s name in `--actor` only on the owner\'s explicit and current instruction to run exactly that decision, and quote that instruction in `--comment` or `--note`. If you do not know the owner\'s name, ask; never guess or use your own name.',
    '- For what you do yourself, such as claim, submit or attest, your own name in `--actor` is right.',
    '- Never print, log or save a token, and never put one in a command. The person sets `DELIVER_TOKEN`; you only use it.',
    '- Never edit the database file directly, not even to repair it. Use commands only.',
    '- Never retry a write with a new idempotency key when you do not know whether the first try worked. Repeat the same command with the same key and the same `--actor`. If you used no key, read the state first.',
    '- Never record a result for a check that you did not run on those exact bytes.',
  ];
  assert.deepEqual(rules, expected);
  for (const rule of [/override/, /artifact hash/, /`--confirm`/, /token/, /database file/, /idempotency key/]) {
    assert.equal(rules.filter(line => rule.test(line)).length >= 1, true, String(rule));
  }
});

test('human decisions record the owner as actor and quote the explicit instruction', () => {
  for (const name of ['SKILL.md', 'references/human-decisions.md']) {
    const text = pages.get(name);
    assert.ok(text, name + ' is missing');
    assert.match(text, /owner's name in `--actor`/i, name + ': the actor is the owner');
    assert.match(text, /explicit and current instruction to run exactly that decision/i, name + ': only on an explicit, current instruction');
    assert.match(text, /quote that instruction in `--comment` or `--note`/i, name + ': quote the instruction');
    assert.match(text, /(?:do not|don't) know the owner's name, ask/i, name + ': ask when the name is unknown');
    assert.match(text, /never guess or use your own name/i, name + ': never guess or use own name');
  }
  const mcp = pages.get('references/mcp-reference.md');
  assert.match(mcp, /For a human decision, `actor` is the owner's name/i, 'mcp-reference: the actor is the owner');
  assert.match(mcp, /explicit and current instruction/i, 'mcp-reference: explicit and current');
  assert.match(mcp, /quoted in `comment` or `note`/i, 'mcp-reference: quote field');
  const human = pages.get('references/human-decisions.md');
  assert.match(human, /For your own actions, such as claim, submit or attest, your own name in `--actor` is right/i, 'human-decisions: own actions');
});

test('worker and evaluator flows use their own name for their own actions', () => {
  const worker = pages.get('references/worker-flow.md');
  const evaluator = pages.get('references/evaluator-flow.md');
  assert.match(worker, /Your own name in `--actor` is right for what you do yourself, such as claim, submit or flag a spec as unclear/i);
  assert.match(evaluator, /Your own name in `--actor` is right for your own actions, such as attest/i);
  for (const name of ['claim', 'submit', 'flag-ambiguity']) assert.match(worker, new RegExp('deliver task ' + name), name);
  assert.ok([...worker.matchAll(/--actor worker-1/g)].length >= 3, 'worker examples use --actor worker-1');
  assert.ok([...evaluator.matchAll(/--actor evaluator-1/g)].length >= 1, 'evaluator examples use --actor evaluator-1');
});

test('human decisions define the owner and mark example names and quotes as placeholders', () => {
  const human = pages.get('references/human-decisions.md');
  assert.match(human, /In the examples, `owner-1` and the text after `Owner said:` are placeholders/i);
  assert.match(human, /use the real name and the exact words the owner gave you, and never write a quote they did not say/i);
  assert.match(human, /The owner is the person who owns the project and made the decision/i);
  assert.match(human, /If somebody else asks you to approve or decide, do not record the owner's name; ask the owner/i);
  assert.match(human, /project's own instructions to agents/i);
  assert.match(human, /`DELIVER_ACTOR` and the login name do not identify the owner/i);
  assert.match(human, /When the owner explicitly decides, even about work you did, and tells you to run it, run the command with the owner as actor and their quoted instruction; the owner decided, not you/i);
});

test('the old rule about using the agent name for a human decision is gone', () => {
  const allowed = /never guess or use your own name/gi;
  const banned = [
    /(?:keep|use|put|write) your own name/i,
    /your own name as (?:the )?actor/i,
    /the agent's own name/i,
    /\bagent's name\b/i,
    /\bkeep your name\b/i,
  ];
  for (const [name, text] of pages) {
    const cleaned = text.replace(allowed, '');
    for (const pattern of banned) assert.doesNotMatch(cleaned, pattern, name + ': ' + pattern);
  }
});

const agentNames = /^(?:worker-1|evaluator-1|agent)$/i;
const ownerQuote = /Owner said:\s*"/;
const sectionAt = (text, line) => {
  const lines = text.split('\n');
  let start = line - 1, end = line;
  while (start > 0 && !/^#{2,4} /.test(lines[start - 1])) start--;
  while (end < lines.length && !/^#{2,4} /.test(lines[end])) end++;
  return lines.slice(start, end).join('\n');
};

test('every example that asks for confirmation records the owner and quotes the instruction', () => {
  let seen = 0;
  for (const [name, text] of pages) {
    for (const block of blocks(text)) {
      if (!/--confirm\b/.test(block.text) && !/"confirm"\s*:\s*true/.test(block.text)) continue;
      seen++;
      if (block.lang === 'json') {
        const data = JSON.parse(block.text);
        assert.equal(typeof data.actor, 'string', `${name}:${block.line}: actor`);
        assert.ok(data.actor.trim() && !agentNames.test(data.actor), `${name}:${block.line}: actor ${data.actor}`);
        const inline = Object.values(data).some(value => typeof value === 'string' && ownerQuote.test(value));
        assert.ok(inline || ownerQuote.test(sectionAt(text, block.line)), `${name}:${block.line}: missing quoted instruction`);
      } else {
        const calls = commands(block.text).filter(args => args.includes('--confirm'));
        assert.ok(calls.length, `${name}:${block.line}: no deliver command with --confirm`);
        for (const args of calls) {
          const at = args.indexOf('--actor');
          const actor = args[at + 1];
          assert.ok(at >= 0 && actor, `${name}:${block.line}: missing --actor`);
          assert.ok(!agentNames.test(actor), `${name}:${block.line}: actor ${actor}`);
        }
        assert.match(block.text, ownerQuote, `${name}:${block.line}: missing quoted instruction`);
      }
    }
  }
  assert.ok(seen >= 12, 'confirmation examples checked: ' + seen);
});

test('the references are exactly the planned topics', () => {
  assert.deepEqual(references, ['cli-reference.md', 'evaluator-flow.md', 'events-and-webhooks.md', 'human-decisions.md',
    'mcp-reference.md', 'setup-and-operations.md', 'troubleshooting.md', 'worker-flow.md']);
});

const slug = heading => heading.toLowerCase().replaceAll(/[^\w\- ]/g, '').replaceAll(' ', '-');
const anchors = text => prose(text).split('\n').filter(line => /^#{1,4} /.test(line)).map(line => slug(line.replace(/^#+ /, '')));
const links = text => [...prose(text).matchAll(/\]\(([^)\s]+)\)/g)].map(match => match[1]);

test('every link resolves inside the skill, one level deep', () => {
  for (const [name, text] of pages) {
    for (const link of links(text)) {
      const [path, anchor] = link.split('#');
      const target = path ? posix.normalize(posix.join(dirname(name), path)) : name;
      assert.ok(pages.has(target), `${name}: ${link}`);
      if (anchor) assert.ok(anchors(pages.get(target)).includes(anchor), `${name}: ${link}`);
    }
  }
  const linked = links(main()).map(link => link.split('#')[0]);
  for (const name of references) assert.ok(linked.includes('references/' + name), name + ' is not linked from SKILL.md');
});

test('long references start with a contents list', () => {
  for (const name of references) {
    const text = pages.get('references/' + name);
    if (text.split('\n').length <= 100) continue;
    const contents = text.split('\n## Contents\n')[1]?.split('\n## ')[0];
    assert.ok(contents, name);
    const listed = links(contents).map(link => link.slice(1));
    const wanted = prose(text).split('\n').filter(line => /^## /.test(line) && line !== '## Contents').map(line => slug(line.slice(3)));
    assert.deepEqual(listed, wanted, name);
  }
});

test('no harness names, secrets, host paths, addresses or real projects', () => {
  const banned = [
    [/\b(claude|anthropic|codex|openai|chatgpt|opencode|antigravity|gemini|copilot|windsurf)\b/i, 'tool name'],
    [/\bCursor\b/, 'tool name'],
    [/\.(claude|codex|agents|opencode|gemini|pi)\b|AGENTS\.md|CLAUDE\.md|\$ARGUMENTS|allowed-tools|mcp__/, 'tool-specific feature'],
    // Split so that this file does not match the repository's own scans.
    [new RegExp('/(' + ['home', 'Users', 'root', 'tmp', 'var', 'opt', 'etc', 'mnt'].join('|') + ')/|[A-Za-z]:\\\\'), 'host path'],
    [/[\w.%+-]+@[\w.-]+\.[a-z]{2,}/i, 'e-mail address'],
    [/gh[pousr]_|github_pat_|\bbearer\s+\S{6,}|\bsk-\w{8,}|(?:token|password|secret)\s*[:=]\s*[\w.-]{6,}/i, 'token'],
    [/\b(today|currently|recently|as of|new in|soon|deprecated|20[2-9]\d)\b/i, 'time-sensitive text'],
  ];
  for (const [name, text] of pages) {
    for (const [pattern, kind] of banned) assert.equal(text.match(pattern)?.[0], undefined, `${name}: ${kind}`);
    for (const [, project] of text.matchAll(/(?:--project |"project": ?"|deliver:\/\/|DELIVER_PROJECT=)([\w-]+)/g)) {
      assert.match(project, /^(example|old-example)$/, name + ': project ' + project);
    }
    for (const [url] of text.matchAll(/https?:\/\/[^\s"'`)]+/g)) {
      assert.match(url, /^http:\/\/127\.0\.0\.1:74\d\d|^https:\/\/([\w-]+\.)?example\.com\b/, name + ': ' + url);
    }
  }
});

test('code blocks are closed and typed', () => {
  for (const [name, text] of pages) for (const block of blocks(text)) {
    assert.match(block.lang, /^(sh|json|text)$/, `${name}:${block.line}`);
  }
});

test('the research note names its sources and is not part of the skill', () => {
  const note = read('docs/skill-research.md');
  for (const host of ['agentskills.io', 'platform.claude.com', 'code.claude.com', 'learn.chatgpt.com', 'opencode.ai',
    'antigravity.google', 'github.com/anthropics/skills', 'pi-mono']) assert.ok(note.includes(host), host);
  assert.match(note, /unconfirmed/i);
  assert.match(note, /owner's name is recorded for a human decision/i);
  assert.doesNotMatch(note, /keeps its own name in `--actor`/i);
  assert.ok(!existsSync(join(skill, 'skill-research.md')));
  for (const [name, text] of pages) assert.ok(!text.includes('skill-research'), name);
});
