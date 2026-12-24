import { defineConfig } from '@playwright/test';
import { MOCK_SITE, PORT, SHIPPED_SITE } from './tests/node.mjs';

export default defineConfig({
  testDir: './tests',
  testIgnore: ['server/**', 'visual/**'],
  timeout: 20_000,
  fullyParallel: true,
  workers: 6,
  reporter: 'list',
  outputDir: './test-results',
  use: { baseURL: MOCK_SITE, viewport: { width: 390, height: 844 } },
  webServer: [
    { command: 'node scripts/serve.mjs', env: { PORT: String(PORT) }, url: `${MOCK_SITE}/`, reuseExistingServer: false },
    { command: 'node scripts/serve.mjs', env: { PORT: String(PORT + 2), DIR: 'dist' }, url: `${SHIPPED_SITE}/`, reuseExistingServer: false },
  ],
});
