import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';

/** `node scripts/visual.mjs`          compares this folder with the mockup, picture by picture.
 *  `node scripts/visual.mjs --take`   takes the baselines from the mockup again and compares them with the committed list.
 *  `node scripts/visual.mjs --record` the same, and writes the list. Only for a change that was agreed on.
 *
 *  The pictures (about 70 MB) are not in git. tests/visual/baselines.json has the SHA-256 of each and
 *  what they depend on; the mockup, which is in git, makes them again. */
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const mockup = join(root, '..', 'ui-mockup');
const LIST = join(root, 'tests/visual/baselines.json');
const PICTURES = join(root, 'visual-baselines');
const STAMP = join(PICTURES, 'stamp.json');
const args = process.argv.slice(2);
const record = args.includes('--record');
const sha256 = (data) => createHash('sha256').update(data).digest('hex');
const json = (value) => `${JSON.stringify(value, null, 2)}\n`;

function run(command, params, { cwd = root, env = {} } = {}) {
  const { status } = spawnSync(command, params, { cwd, stdio: 'inherit', env: { ...process.env, ...env } });
  if (status !== 0) process.exit(status ?? 1);
}
/** One hash for some files and folders, by name and content. */
async function digest(base, paths) {
  const hash = createHash('sha256');
  const add = async (path) => {
    const entries = await readdir(join(base, path), { withFileTypes: true }).catch(() => null);
    if (!entries) return void hash.update(`${path}\0${sha256(await readFile(join(base, path)))}\n`);
    for (const { name } of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) await add(`${path}/${name}`);
  };
  for (const path of paths) await add(path);
  return hash.digest('hex');
}
/** The browser and how it draws letters: another font gives another hash. */
async function drawing() {
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 600, height: 200 } });
  const tokens = await readFile(join(mockup, 'src/styles/tokens.css'), 'utf8');
  await page.setContent(`<style>${tokens} body { background: #000; color: #fff } p { font: 16px var(--sans) } b { font: 700 16px var(--sans) } code { font: 14px var(--mono) }</style><p>Quick “brown” fox … 0123 <b>Quick brown fox</b><p><code>{ "TASK-001": 42 }</code>`);
  const fonts = sha256(await page.screenshot());
  const version = browser.version();
  await browser.close();
  return { browser: version, fonts };
}

if (!existsSync(join(mockup, 'node_modules'))) throw new Error('Run `npm ci` in ui-mockup/ first. The baselines come from there.');
const from = {
  ...(await drawing()),
  mockup: await digest(mockup, ['index.html', 'manifest.webmanifest', 'package-lock.json', 'scripts', 'src']),
  shots: await digest(root, ['scripts/shots.mjs', 'tests/visual/deviations.ts', 'tests/visual/run.mjs', 'tests/visual/visual.spec.ts', 'playwright.visual.config.ts']),
};
const committed = JSON.parse(await readFile(LIST, 'utf8').catch(() => '{"from":{},"pictures":{}}'));
const stamp = await readFile(STAMP, 'utf8').catch(() => '');
const take = (...only) => run('npx', ['playwright', 'test', '-c', 'playwright.visual.config.ts', '--quiet', ...only], { env: { VISUAL_TAKE: '1' } });
const fresh = record || args.includes('--take') || stamp !== json(from);
if (fresh) {
  await rm(PICTURES, { recursive: true, force: true });
  run('node', ['scripts/build.mjs', '--quiet'], { cwd: mockup });
  take();
}
async function hashes() {
  const pictures = {};
  for (const name of (await readdir(PICTURES)).filter((n) => n.endsWith('.png')).sort()) pictures[name.slice(0, -4)] = sha256(await readFile(join(PICTURES, name)));
  return pictures;
}

let pictures = await hashes();
if (record) await writeFile(LIST, json({ from, pictures }));
else {
  for (const part of ['mockup', 'shots']) {
    if (committed.from[part] !== from[part]) throw new Error(`The baselines were recorded from another ${part === 'mockup' ? 'ui-mockup/, which is frozen' : 'list of pictures'}. If that is agreed, run \`npm run baseline\`.`);
  }
  if (committed.from.browser === from.browser && committed.from.fonts === from.fonts) {
    const names = new Set([...Object.keys(committed.pictures), ...Object.keys(pictures)]);
    const others = () => [...names].filter((name) => pictures[name] !== committed.pictures[name]);
    // On a very busy machine the browser rarely rounds a layer of text to the next pixel. Then the picture is taken again.
    for (let round = 0; round < 3 && fresh && others().length > 0 && others().length <= 10; round += 1) {
      console.log(`Taken again: ${others().join(', ')}`);
      take('-g', `(${others().map((name) => name.replace(/-allowed$/, '')).join('|')})$`);
      pictures = await hashes();
    }
    if (others().length) throw new Error(`${others().length} baselines are not the recorded ones: ${others().slice(0, 10).join(', ')}.`);
    console.log(`${names.size} baselines, all as recorded.`);
  } else console.log(`This machine draws letters in its own way (${from.browser}), so the recorded hashes do not apply. The baselines were taken here, from the same mockup.`);
}
// Only good pictures get the stamp that lets the next run use them.
await writeFile(STAMP, json(from));
if (!record) {
  run('node', ['scripts/build.mjs', '--mock', '--quiet']);
  run('npx', ['playwright', 'test', '-c', 'playwright.visual.config.ts', ...args.filter((a) => a !== '--take')]);
}
