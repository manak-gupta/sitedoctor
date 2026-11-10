import { defineConfig, devices } from '@playwright/test';

// Real browser against the real app (API + worker + web) with the offline agent, auditing a
// local fixture site. Needs Postgres on :5433 (npm run db:up) or the CI service container.
const API_PORT = 4101;
const WEB_PORT = 5176;
export const FIXTURE_URL = 'http://127.0.0.1:5180/';

export default defineConfig({
  testDir: 'e2e',
  timeout: 60_000,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['github'], ['html', { open: 'never' }]] : 'list',
  use: { baseURL: `http://localhost:${WEB_PORT}`, trace: 'retain-on-failure', screenshot: 'only-on-failure' },
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'] } },
    { name: 'mobile', use: { ...devices['Pixel 7'] }, grep: /@mobile/ },
  ],
  webServer: [
    { command: 'node e2e/fixture-site.mjs', url: FIXTURE_URL, reuseExistingServer: !process.env.CI },
    {
      command: 'node ../api/src/all-in-one.ts --demo',
      url: `http://localhost:${API_PORT}/health`,
      reuseExistingServer: !process.env.CI,
      env: {
        PORT: String(API_PORT),
        DATABASE_URL: process.env.E2E_DATABASE_URL ?? 'postgres://sitedoctor:sitedoctor@localhost:5433/sitedoctor_e2e',
        WEB_ORIGIN: `http://localhost:${WEB_PORT}`,
        ALLOW_LOOPBACK: 'true', // the fixture site is on 127.0.0.1 (never enabled in production)
        LOG_LEVEL: 'warn',
      },
    },
    { command: `npx vite --port ${WEB_PORT} --strictPort`, url: `http://localhost:${WEB_PORT}`, reuseExistingServer: !process.env.CI, env: { API_URL: `http://localhost:${API_PORT}` } },
  ],
});
