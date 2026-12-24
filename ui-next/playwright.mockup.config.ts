import { defineConfig } from '@playwright/test';

/** The tests of the mockup, as they are, on this folder. `scripts/mockup-suite.mjs` puts them into
 *  `.mockup-tests/`, where their `../src/` is ours. They name the address of the mockup (port 7492),
 *  so the browser is told to look for it at our port: no line of them changes, and 7492 stays free. */
const PORT = 7507;
export default defineConfig({
  testDir: './.mockup-tests',
  timeout: 20_000,
  fullyParallel: true,
  workers: 6,
  reporter: 'list',
  outputDir: './test-results-mockup',
  use: {
    baseURL: 'http://127.0.0.1:7492', viewport: { width: 390, height: 844 },
    launchOptions: { args: [`--host-resolver-rules=MAP 127.0.0.1:7492 127.0.0.1:${PORT}`] },
  },
  webServer: { command: 'node scripts/serve.mjs', env: { PORT: String(PORT) }, url: `http://127.0.0.1:${PORT}/`, reuseExistingServer: false },
});
