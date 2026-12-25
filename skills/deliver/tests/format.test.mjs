// The skill as a package: frontmatter, size, links, plain content.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { basename, dirname, join, posix } from 'node:path';
import { test } from 'node:test';
import { blocks, pages, prose, read, references, skill } from './lib.mjs';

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

test('the never-do list comes first and names all six rules', () => {
  const [, first] = main().split(/^## /m);
  assert.match(first, /^Never\b/);
  const rules = first.split('\n').filter(line => line.startsWith('- '));
  assert.ok(rules.length >= 6);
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
  }
});

test('the old rule to keep your own name for a human decision is gone', () => {
  for (const [name, text] of pages) assert.doesNotMatch(text, /keep your own name/i, name);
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
  assert.ok(!existsSync(join(skill, 'skill-research.md')));
  for (const [name, text] of pages) assert.ok(!text.includes('skill-research'), name);
});
