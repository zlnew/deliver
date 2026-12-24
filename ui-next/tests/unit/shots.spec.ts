import { expect, test } from '@playwright/test';
import { JOBS, NEW, PLACE, SHOTS, openShot, pictureName } from '../../scripts/shots.mjs';
import { DEVIATIONS, DROPPED } from '../visual/deviations.ts';
import { text } from '../visual/run.mjs';

/** Keeps the list of pictures honest. The comparison itself is `npm run test:visual`. */
const mockup = text('ui-mockup/scripts/shoot.mjs');
const ours = text('ui-next/scripts/shots.mjs');
const list = JSON.parse(text('ui-next/tests/visual/baselines.json')) as { from: Record<string, string>; pictures: Record<string, string> };
const recorded = Object.keys(list.pictures);
const compared = JOBS.filter(([shot]) => !NEW.has(shot[0])).map(([shot, size]) => pictureName(shot, size)).filter((name) => !DROPPED.has(name));
const between = (source: string, from: string, to: string): string[] => source.slice(source.indexOf(from) + from.length, source.indexOf(to)).trim().split('\n').map((line) => line.trim());

test('every picture of the mockup is in the list, reached by the same steps', () => {
  const rows = between(mockup, 'const SHOTS = [', '\n];').filter((line) => line.startsWith("['"));
  expect(rows.length).toBe(SHOTS.length - NEW.size);
  const mine = between(ours, 'export const SHOTS = [', '\n];').filter((line) => line.startsWith("['"));
  expect(mine.filter((row) => !rows.includes(row)).map((row) => /'([^']+)'/.exec(row)?.[1]).sort()).toEqual([...NEW].sort());
  expect(rows.filter((row) => !mine.includes(row))).toEqual([]);
  // What the steps and the sizes are made of.
  const helpers = [...between(mockup, "resolve('axe-core/axe.min.js');", '\nconst SHOTS'), ...between(mockup, 'const MAIN', '\n// Mostly')].filter((line) => /[a-z]/i.test(line) && !/^(\/|\*)/.test(line));
  expect(helpers.length).toBeGreaterThan(30);
  expect(helpers.filter((line) => !ours.includes(line))).toEqual([]);
  expect(ours).toContain(/const WIDTHS = .*/.exec(mockup)![0]);
});

test('the pictures are taken in one time zone and one language, whatever the machine has', async ({ browser, baseURL }) => {
  expect(list.from).toMatchObject(PLACE);
  const page = await openShot(browser, baseURL!, ...JOBS[0]!, () => {}, { still: true });
  expect(await page.evaluate(() => {
    const { timeZone, locale } = Intl.DateTimeFormat().resolvedOptions();
    return { timezoneId: timeZone, locale };
  })).toEqual(PLACE);
  await page.context().close();
});

test('every picture has a recorded baseline, and nothing else has one', () => {
  const allowed = DEVIATIONS.flatMap((d) => d.pictures.map((name) => `${name}-allowed`));
  expect(new Set(compared).size).toBe(compared.length);
  expect(allowed.filter((name) => !compared.includes(name.replace(/-allowed$/, '')))).toEqual([]);
  expect(new Set(allowed).size).toBe(allowed.length);
  expect([...DROPPED]).toEqual(['review-override-1440']);
  expect(recorded.sort()).toEqual([...compared, ...allowed].sort());
});
