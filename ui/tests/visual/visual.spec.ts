import { expect, test } from '@playwright/test';
import type { Browser } from '@playwright/test';
import { JOBS, NEW, openShot, pictureName, redraw } from '../../scripts/shots.mjs';
import { DEVIATIONS, DROPPED } from './deviations.ts';
import { mockup, take } from './run.mjs';

for (const [shot, size] of JOBS.filter(([shot]) => !NEW.has(shot[0]))) {
  const name = pictureName(shot, size);
  if (DROPPED.has(name)) continue;
  const deviation = DEVIATIONS.find((d) => d.pictures.includes(name));
  test(name, async ({ browser, baseURL }: { browser: Browser; baseURL: string | undefined }) => {
    const errors: string[] = [];
    const page = await openShot(browser, baseURL!, shot, size, (message) => errors.push(message), { still: true });
    try {
      if (!deviation || mockup) await expect(page).toHaveScreenshot(`${name}.png`);
      if (deviation) {
        if (mockup) {
          await deviation.edit(page, name);
          await redraw(page);
        }
        await expect(page, deviation.why).toHaveScreenshot(`${name}-allowed.png`);
        // A deviation that is gone has to leave the table.
        if (!take) await expect(page, 'still different from the mockup').not.toHaveScreenshot(`${name}.png`);
      }
    } finally {
      await page.context().close();
    }
    expect(errors).toEqual([]);
  });
}
