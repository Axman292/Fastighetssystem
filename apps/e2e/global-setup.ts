import { chromium, FullConfig } from '@playwright/test';

/** Loggar in en gång och sparar inloggningen, så att varje test börjar inloggat. */
export default async function globalSetup(config: FullConfig) {
  const { baseURL } = config.projects[0].use;
  const browser = await chromium.launch();
  const page = await browser.newPage({ baseURL });
  await page.goto('/login');
  await page.getByLabel('E-post').fill(process.env.E2E_EMAIL ?? 'admin@example.se');
  await page.getByLabel('Lösenord').fill(process.env.E2E_PASSWORD ?? process.env.SEED_ADMIN_PASSWORD ?? '');
  await page.getByRole('button', { name: /logga in/i }).click();
  await page.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 20_000 });
  await page.context().storageState({ path: '.auth/admin.json' });
  await browser.close();
}
