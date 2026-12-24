import { defineConfig } from '@playwright/test';
import { mockup, take, workers } from './tests/visual/run.mjs';

/** The pictures of the mockup against the pictures of this folder. See "Conformance" in README.md. */
const port = mockup ? 7506 : 7505;
export default defineConfig({
  testDir: './tests/visual',
  timeout: 30_000,
  fullyParallel: true,
  workers,
  // The browser now and then rounds a layer of text to the next pixel. A new page settles that; a real
  // difference is still there. What needed a second page is reported as flaky.
  retries: take ? 0 : 1,
  reporter: 'dot',
  outputDir: `./test-results-visual/${mockup ? 'mockup' : 'next'}`,
  snapshotPathTemplate: 'visual-baselines/{arg}{ext}',
  updateSnapshots: take ? 'all' : 'none',
  // Not one pixel, and no other shade of a colour either.
  expect: { toHaveScreenshot: { maxDiffPixels: 0, threshold: 0, animations: 'disabled', caret: 'hide', scale: 'css' } },
  use: {
    baseURL: `http://127.0.0.1:${port}`,
    // The browser draws every picture whole and in one order, so the same page gives the same pixels.
    launchOptions: { args: ['--disable-partial-raster', '--num-raster-threads=1', '--disable-lcd-text'] },
  },
  webServer: {
    command: mockup ? `node -e "import('../ui-mockup/scripts/serve.mjs').then((m) => m.serve(${port}))"` : 'node scripts/serve.mjs',
    env: { PORT: String(port) },
    url: `http://127.0.0.1:${port}/`,
    reuseExistingServer: false,
  },
});
