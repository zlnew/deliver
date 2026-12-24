import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'svelte/compiler';

/** Checks docs/ui-test-mapping.md against the tests of the old UI (`ui/e2e`, `ui/tests`) and against
 *  the tests that it names. `node scripts/test-mapping.mjs` prints what is wrong, and ends with 1.
 *  It does not run the code: a test behind `if (false)` or in a function that nobody calls counts too. */
const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const DOC = 'docs/ui-test-mapping.md';
const CARDS = 'docs/ui-test-mapping.cards';
const VISUAL = 'visual/visual.spec.ts';
/** A file without a test in it still has to go somewhere. */
const WHOLE = '(the whole file)';

const plain = (text) => text.replace(/\\(.)/g, '$1');
/** The first argument of each call of one of these functions, as it is written; undefined if it is not a
 *  plain text. Reads the code and not the characters, so comments and texts do not count. What is inside
 *  a call of one of `without`, at any depth, does not count either. */
function titles(source, names, without = []) {
  // The compiler of Svelte reads TypeScript. The end of its element must not be in a text.
  const head = '<script lang="ts">\n';
  const code = `${head}${source.replaceAll('</script', '<\\/script')}\n</script>`;
  const found = [];
  const walk = (node) => {
    if (Array.isArray(node)) return node.forEach(walk);
    if (!node || typeof node !== 'object') return;
    const callee = node.type === 'CallExpression' ? code.slice(node.callee.start, node.callee.end) : '';
    if (without.includes(callee)) return;
    if (names.includes(callee)) {
      const [title] = node.arguments;
      found.push(title && (title.type === 'TemplateLiteral' || typeof title.value === 'string') ? plain(code.slice(title.start + 1, title.end - 1)) : undefined);
    }
    for (const [key, value] of Object.entries(node)) if (key !== 'loc') walk(value);
  };
  walk(parse(code, { modern: true }).instance.content);
  return found;
}
export function oldTests(name, source) {
  const found = titles(source, ['test', 'it'].flatMap((f) => [f, `${f}.skip`, `${f}.only`, `${f}.fail`, `${f}.fixme`]));
  if (found.includes(undefined)) throw new Error(`${name}: a test whose title is not a plain text`);
  return found.length ? found : [WHOLE];
}
const SKIPPED = ['describe', 'test.describe', 'test'].flatMap((f) => [`${f}.skip`, `${f}.fixme`]);
export const newTests = (source) => titles(source, ['test', 'test.fail'], SKIPPED).filter((title) => title !== undefined);
/** Functions with `#[test]`, `#[tokio::test]` or the like, unless they are ignored. */
export function rustTests(source) {
  const code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  return [...code.matchAll(/((?:#\[[^\]]*\]\s*)+)(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?fn\s+(\w+)/g)]
    .filter(([, marks]) => /#\[(?:\w+::)*test(?:\(|\])/.test(marks) && !/#\[ignore\b/.test(marks)).map((m) => m[2]);
}

export function readRepo(base = root) {
  const read = (path) => readFileSync(join(base, path), 'utf8');
  const files = (dir, deep = false) => readdirSync(join(base, dir), { recursive: deep }).filter((f) => /\.(ts|mjs|md)$/.test(f)).sort();
  const old = {};
  for (const dir of ['ui/e2e', 'ui/tests']) {
    if (!existsSync(join(base, dir))) throw new Error(`${dir} is gone. After the cut-over ${DOC} is history, and this check can go too.`);
    for (const file of files(dir)) old[`${dir}/${file}`] = oldTests(file, file.endsWith('.md') ? '' : read(`${dir}/${file}`));
  }
  const now = Object.fromEntries(files('ui-next/tests', true).filter((f) => f.endsWith('.spec.ts')).map((f) => [f, newTests(read(`ui-next/tests/${f}`))]));
  const text = read(DOC);
  const rust = Object.fromEntries([...new Set(text.match(/crates\/[\w/-]+\.rs/g))].filter((f) => existsSync(join(base, f))).map((f) => [f, rustTests(read(f))]));
  return { old, now, rust, pictures: Object.keys(JSON.parse(read('ui-next/tests/visual/baselines.json')).pictures), cards: read(CARDS).split('\n').filter(Boolean), text };
}

/** Everything that is wrong, in words. */
export function problems({ old, now, rust, pictures, cards, text }) {
  const found = [];
  const rows = {};
  const counts = {};
  let file = '';
  for (const line of text.split('\n')) {
    const heading = /^## (ui\/\S+) \((\d+)\)$/.exec(line);
    if (heading) {
      file = heading[1];
      rows[file] = [];
      counts[file] = Number(heading[2]);
    } else if (line.startsWith('## ')) file = '';
    else if (file && line.startsWith('|') && !/^\|(---|\s*Old test)/.test(line)) {
      const [title = '', place = '', note = ''] = line.split(/(?<!\\)\|/).slice(1, -1).map((cell) => cell.trim().replaceAll('\\|', '|'));
      rows[file].push({ title, place, note });
    }
  }
  for (const [name, titles] of Object.entries(old)) {
    const mine = rows[name] ?? [];
    if (name in counts && counts[name] !== titles.length) found.push(`${name}: the heading says ${counts[name]}, there are ${titles.length}`);
    for (const title of titles) {
      const n = mine.filter((r) => r.title === title).length;
      const wanted = titles.filter((t) => t === title).length;
      if (n === 0) found.push(`${name}: no row for "${title}"`);
      else if (n !== wanted) found.push(`${name}: "${title}" has ${n} rows`);
    }
  }
  for (const [name, mine] of Object.entries(rows)) {
    for (const { title, place, note } of mine) {
      const at = `${name}: "${title}"`;
      if (!old[name]?.includes(title)) { found.push(`${at} is not an old test`); continue; }
      if (!place) { found.push(`${at} has no place`); continue; }
      for (const part of place.split('<br>')) {
        const card = /^Card `([\w-]+)`$/.exec(part)?.[1];
        if (part === 'Retired' || card) {
          const words = new Set(note.toLowerCase().match(/[a-z]{2,}/g));
          if (note.length < (card ? 20 : 30) || words.size < 4) found.push(`${at} has no reason`);
          if (card && !cards.includes(card)) found.push(`${at}: there is no card ${card}`);
          continue;
        }
        const [, where, what = ''] = /^`([^`]+)`: (.+)$/.exec(part) ?? [];
        if (!where) found.push(`${at}: "${part}" is no place`);
        else if (where === VISUAL) for (const p of what.split(', ')) { if (!pictures.includes(p)) found.push(`${at}: there is no picture ${p}`); }
        else if (!(now[where] ?? rust[where])) found.push(`${at}: there is no ${where}`);
        else if (!(now[where] ?? rust[where]).includes(what)) found.push(`${at}: ${where} has no test "${what}"`);
      }
    }
  }
  return [...found, ...tableProblems(rows, text)];
}
/** The table at the top against the rows. A row counts once: under a new test if it has one, else as
 *  retired if it says so, else under the card. */
function tableProblems(rows, text) {
  const found = [];
  const kinds = (place) => {
    const parts = place.split('<br>');
    if (parts.some((p) => p.startsWith('`'))) return [1, 0, 0];
    if (parts.includes('Retired')) return [0, 0, 1];
    return [0, Number(place.startsWith('Card ')), 0];
  };
  const add = (a, b) => a.map((n, i) => n + b[i]);
  const counted = Object.fromEntries(Object.entries(rows).map(([file, mine]) => [`\`${file}\``, mine.map((r) => kinds(r.place)).reduce(add, [0, 0, 0])]));
  counted.All = Object.values(counted).reduce(add, [0, 0, 0]);
  const said = Object.fromEntries([...text.split('\n## ')[0].matchAll(/^\| (`ui\/[^`]+`|All) \| (\d+) \| (\d+) \| (\d+) \|$/gm)].map(([, name, ...n]) => [name, n.map(Number)]));
  for (const name of new Set([...Object.keys(counted), ...Object.keys(said)])) {
    const file = name.replaceAll('`', '');
    if (!said[name]) found.push(`The table has no line for ${file}`);
    else if (!counted[name]) found.push(`The table has a line for ${file}, which has no rows`);
    else if (`${said[name]}` !== `${counted[name]}`) found.push(`The table says ${said[name].join(', ')} for ${file}, the rows say ${counted[name].join(', ')}`);
  }
  return found;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const repo = readRepo();
  const wrong = problems(repo);
  wrong.forEach((line) => console.error(line));
  if (wrong.length) process.exitCode = 1;
  else console.log(`${Object.values(repo.old).flat().length} old tests in ${Object.keys(repo.old).length} files, each with a place`);
}
