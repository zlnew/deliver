import { defineConfig } from '@playwright/test';

/** The real client against a real `novalit serve`. See "Contract tests" in README.md. */
export default defineConfig({
  testDir: './tests/server',
  timeout: 30_000,
  fullyParallel: true,
  workers: 4,
  reporter: 'list',
  outputDir: './test-results-server',
  use: { viewport: { width: 390, height: 844 } },
});
