import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './e2e/local',
  globalSetup: './e2e/local/setup.ts',
  // Playing four videos at once needs a small CI machine to itself.
  workers: process.env.CI ? 1 : 3,
  timeout: 90_000,
  expect: { timeout: 15_000 },
  outputDir: 'test-results/local',
  reporter: [['list'], ['html', { outputFolder: 'playwright-report/local', open: 'never' }]],
  use: {
    baseURL: 'http://127.0.0.1:3101',
    viewport: { width: 1440, height: 1000 },
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  webServer: {
    command: 'npm start',
    // Without providers, a match list that slips past the mocks fails instead of coming from a real one.
    env: { PORT: '3101', PPV_BASE_URL: 'http://127.0.0.1:9/', STRMFREE_BASE_URL: 'http://127.0.0.1:9/' },
    url: 'http://127.0.0.1:3101',
    reuseExistingServer: false,
  },
});
