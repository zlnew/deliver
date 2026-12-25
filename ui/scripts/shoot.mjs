import { mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { availableParallelism } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';
import { serve } from './serve.mjs';
import { JOBS, openShot, pictureName } from './shots.mjs';

/** Every screen and state on a phone and a computer, plus the narrow, sideways, tablet and large-text
 *  cases. `npm run shoot -- help` keeps only the names that contain "help". */
const OUT = process.env.SHOOT_DIR ?? join(dirname(fileURLToPath(import.meta.url)), '..', 'test-results', 'shots');
const PORT = Number(process.env.PORT ?? 7503);
const only = process.argv[2] ?? '';
const axePath = createRequire(import.meta.url).resolve('axe-core/axe.min.js');

// Mostly waiting, so more pages than one per two cores is fine, up to a limit.
const PARALLEL = Math.max(4, Math.min(14, availableParallelism() - 2));
const server = await serve(PORT);
const browser = await chromium.launch();
const shots = join(OUT, 'shots');
if (!only) await rm(shots, { recursive: true, force: true });
await mkdir(shots, { recursive: true });
const rows = [];
const axeRows = [];
const problems = [];

async function shoot(shot, size) {
  const [, screen, state] = shot;
  const [width, height, mode] = size;
  const name = pictureName(shot, size);
  let page;
  try {
    page = await openShot(browser, `http://127.0.0.1:${PORT}`, shot, size, (message) => problems.push(`${name}: ${message}`));
    const file = `${name}.png`;
    await page.screenshot({ path: join(shots, file) });
    const overflow = await page.evaluate(() => [document.documentElement, ...document.querySelectorAll('main, dialog, nav, header')].some((e) => e.scrollWidth > e.clientWidth + 1));
    if (overflow) problems.push(`${name}: horizontal overflow`);
    rows.push({ file, screen, state: mode === 'text200' ? `${state}, 200% text` : state, width: `${width}x${height}` });
    if ((width === 390 || width === 1280) && !mode) {
      await page.addScriptTag({ path: axePath });
      const violations = await page.evaluate(async () => (await window.axe.run(document, { resultTypes: ['violations'] })).violations.map((v) => `${v.id} (${v.impact}): ${v.nodes.map((n) => n.target.join(' ')).slice(0, 3).join(' | ')}`));
      axeRows.push({ name, violations });
    }
  } catch (e) {
    problems.push(`${name}: ${String(e).split('\n')[0]}`);
  }
  await page?.context().close();
}

const jobs = JOBS.filter(([shot]) => shot[0].includes(only));
let next = 0;
await Promise.all(Array.from({ length: PARALLEL }, async () => {
  while (next < jobs.length) {
    const [shot, size] = jobs[next++];
    await shoot(shot, size);
  }
}));
await browser.close();
server.close();

const found = axeRows.filter((r) => r.violations.length);
if (!only) {
  rows.sort((a, b) => a.screen.localeCompare(b.screen) || a.file.localeCompare(b.file));
  const table = rows.map((r) => `| [${r.file}](shots/${r.file}) | ${r.screen} | ${r.state} | ${r.width} |`);
  await writeFile(join(OUT, 'index.md'), [
    '# Deliver UI: screenshots', '', `${rows.length} files. Made by \`npm run shoot\` in \`ui/\`.`, '',
    `axe-core 4.14.1: ${axeRows.length} pages checked at 390 and 1280, ${found.length} with violations. Details: [axe.json](axe.json).`, '',
    problems.length ? `Problems:\n${problems.map((p) => `- ${p}`).join('\n')}` : 'No page errors and no horizontal overflow.', '',
    '| File | Screen | State | Size |', '|---|---|---|---|', ...table, '',
  ].join('\n'));
  await writeFile(join(OUT, 'axe.json'), `${JSON.stringify(axeRows, null, 2)}\n`);
}
console.log(`${rows.length} screenshots in ${shots} (${(await readdir(shots)).length} files there)`);
console.log(`axe: ${axeRows.length} pages, ${found.length} with violations`);
found.forEach((r) => console.log(`  ${r.name}: ${r.violations.join('; ')}`));
problems.forEach((p) => console.log(`  PROBLEM ${p}`));
if (problems.length || found.length) process.exitCode = 1;
