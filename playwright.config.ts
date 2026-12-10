import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: 'e2e',
  testMatch: '*.spec.ts',
  timeout: 10 * 60 * 1000,
  workers: 1,
  globalSetup: './e2e/setup.ts',
  globalTeardown: './e2e/teardown.ts',
  reporter: [['list'], ['json', { outputFile: 'test-results/e2e.json' }]],
});
