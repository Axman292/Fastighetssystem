import { defineConfig } from '@playwright/test';

// Klickroboten: kör webben som en användare mot ett lokalt startat system med påhittad testdata.
// Starta API (port 4000) och webb (port 3000) först, se README i den här mappen.
const baseURL = process.env.E2E_BASE_URL ?? 'http://localhost:3000';

export default defineConfig({
  testDir: './tests',
  timeout: 60_000,
  expect: { timeout: 10_000 },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  globalSetup: './global-setup.ts',
  use: {
    baseURL,
    locale: 'sv-SE',
    timezoneId: 'Europe/Stockholm',
    storageState: '.auth/admin.json',
    screenshot: 'only-on-failure',
    trace: 'off',
    actionTimeout: 10_000,
    viewport: { width: 1440, height: 900 },
  },
});
