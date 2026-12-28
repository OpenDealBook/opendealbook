import { defineConfig, devices } from '@playwright/test';

import { WEB_URL } from './tests/fixtures/stack';

// Global setup starts the web server itself, after it has minted the Novu and
// Documenso keys its env needs; see tests/global-setup.ts.
export default defineConfig({
  testDir: './tests',
  globalSetup: './tests/global-setup.ts',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  workers: Number(process.env.E2E_WORKERS ?? (process.env.CI ? 1 : 3)),
  reporter: process.env.CI ? [['list'], ['html']] : 'html',
  timeout: 60 * 1000,
  expect: {
    timeout: 10 * 1000,
  },
  use: {
    screenshot: 'only-on-failure',
    trace: 'retain-on-failure',
    navigationTimeout: 60 * 1000,
  },
  projects: [
    {
      name: 'chromium',
      testIgnore: ['**/full-deal.spec.ts', '**/gotenberg-down.spec.ts'],
      use: { ...devices['Desktop Chrome'], baseURL: WEB_URL },
    },
    {
      name: 'full-deal',
      testMatch: '**/full-deal.spec.ts',
      use: { ...devices['Desktop Chrome'], baseURL: WEB_URL },
    },
    {
      name: 'gotenberg-down',
      testMatch: '**/gotenberg-down.spec.ts',
      dependencies: ['chromium', 'full-deal'],
      fullyParallel: false,
      use: { ...devices['Desktop Chrome'], baseURL: WEB_URL },
    },
  ],
});
