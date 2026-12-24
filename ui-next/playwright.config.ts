import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './tests',
  timeout: 20_000,
  fullyParallel: true,
  workers: 6,
  reporter: 'list',
  outputDir: './test-results',
  use: { baseURL: 'http://127.0.0.1:7502', viewport: { width: 390, height: 844 } },
  webServer: { command: 'node scripts/serve.mjs', env: { PORT: '7502' }, url: 'http://127.0.0.1:7502/', reuseExistingServer: false },
});
