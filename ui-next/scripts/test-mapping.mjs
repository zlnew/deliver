import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Checks docs/ui-test-mapping.md against the tests of the old UI (`ui/e2e`, `ui/tests`) and against
 *  the tests that it names. `node scripts/test-mapping.mjs` prints what is wrong, and ends with 1. */
const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const DOC = 'docs/ui-test-mapping.md';
const VISUAL = 'visual/visual.spec.ts';
/** A file without a test in it still has to go somewhere. */
const WHOLE = '(the whole file)';

const TITLE = /(['"`])((?:\\.|(?!\1).)*)\1/.source;
const plain = (text) => text.replace(/\\(.)/g, '$1');
export function oldTests(name, source) {
  const calls = [...source.matchAll(/^[ \t]*(?:test|it)(?:\.(?:skip|only|fail|fixme))?\((.*)$/gm)].map(([, rest]) => rest);
  if (!calls.length) return [WHOLE];
  return calls.map((rest) => {
    const title = new RegExp(`^\\s*${TITLE}`).exec(rest)?.[2];
    if (title === undefined) throw new Error(`${name}: a test whose title is not a plain text`);
    return plain(title);
  });
}
const newTests = (source) => [...source.matchAll(new RegExp(`\\btest(?:\\.fail)?\\(\\s*${TITLE}`, 'g'))].map((m) => plain(m[2]));

export function readRepo() {
  const read = (path) => readFileSync(join(root, path), 'utf8');
  const files = (dir, deep = false) => readdirSync(join(root, dir), { recursive: deep }).filter((f) => /\.(ts|mjs|md)$/.test(f)).sort();
  const old = {};
  for (const dir of ['ui/e2e', 'ui/tests']) {
    if (!existsSync(join(root, dir))) throw new Error(`${dir} is gone. After the cut-over ${DOC} is history, and this check can go too.`);
    for (const file of files(dir)) old[`${dir}/${file}`] = oldTests(file, file.endsWith('.md') ? '' : read(`${dir}/${file}`));
  }
  const now = Object.fromEntries(files('ui-next/tests', true).filter((f) => f.endsWith('.spec.ts')).map((f) => [f, newTests(read(`ui-next/tests/${f}`))]));
  const text = read(DOC);
  const rust = Object.fromEntries([...new Set(text.match(/crates\/[\w/-]+\.rs/g))].filter((f) => existsSync(join(root, f))).map((f) => [f, [...read(f).matchAll(/\bfn (\w+)/g)].map((m) => m[1])]));
  return { old, now, rust, pictures: Object.keys(JSON.parse(read('ui-next/tests/visual/baselines.json')).pictures), text };
}

/** Everything that is wrong, in words. */
export function problems({ old, now, rust, pictures, text }) {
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
        if (part === 'Retired' || /^Card `[\w-]+`$/.test(part)) {
          if (note.length < 20) found.push(`${at} has no reason`);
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
  return found;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const repo = readRepo();
  const wrong = problems(repo);
  wrong.forEach((line) => console.error(line));
  if (wrong.length) process.exitCode = 1;
  else console.log(`${Object.values(repo.old).flat().length} old tests in ${Object.keys(repo.old).length} files, each with a place`);
}
