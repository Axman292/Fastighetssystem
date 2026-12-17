import { Page } from '@playwright/test';
import { expect, test } from './fixtures';
import { COMPANY } from './helpers';

/**
 * Mobilen: systemet ska gå att använda på en iPhone. Menyn ligger bakom en knapp,
 * innehållet tar hela bredden och ingen sida får bli bredare än skärmen
 * (tabeller rullar i sidled inuti sin ruta i stället).
 */
test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

const PAGES = [
  '/',
  '/rapporter',
  '/bolag',
  '/fastigheter',
  '/objekt',
  '/lediga',
  '/arenden',
  '/uppgifter',
  '/mina-uppgifter',
  '/myndighetskrav',
  '/nycklar',
  '/kunder',
  '/avtal',
  '/avtal/bevakning',
  '/avtal/gransdragning',
  '/intresse',
  '/utskick',
  '/hyresgastportal',
  '/avisering',
  '/fakturor',
  '/inbetalningar',
  '/autogiro',
  '/paminnelser',
  '/inkasso',
  '/reskontra',
  '/ekonomi',
  '/leverantorer',
  '/leverantorsfakturor',
  '/bokforing',
  '/kontoplan',
  '/artiklar',
  '/import',
  '/anvandare',
  '/dataskydd',
  '/automation',
  '/logg',
  '/konto',
];

/** Sidan får inte gå att dra i sidled: inget innehåll sticker ut utanför skärmen. */
async function expectNoSideways(page: Page, path: string) {
  const r = await page.evaluate(() => {
    const w = document.documentElement.clientWidth;
    const out: string[] = [];
    document.querySelectorAll('main *').forEach((el) => {
      const rc = el.getBoundingClientRect();
      if (rc.width === 0 || rc.right <= w + 1) return;
      for (let a = el.parentElement; a; a = a.parentElement) {
        const o = getComputedStyle(a).overflowX;
        if (o === 'auto' || o === 'scroll') return;
      }
      out.push(`${el.tagName.toLowerCase()} "${(el.textContent ?? '').trim().slice(0, 40)}"`);
    });
    return { scroll: document.documentElement.scrollWidth, w, out: out.slice(0, 3) };
  });
  expect(r.out, `${path}: innehåll som sticker ut till höger`).toEqual([]);
  expect(r.scroll, `${path}: sidan är bredare än skärmen`).toBeLessThanOrEqual(r.w);
}

async function openMenu(page: Page) {
  await page.getByRole('button', { name: 'Öppna menyn' }).click();
  await expect(page.getByRole('navigation', { name: 'Huvudmeny' })).toBeVisible();
}

async function chooseCompanyMobile(page: Page, name: string) {
  await page.goto('/');
  await openMenu(page);
  const picker = page.locator('#huvudmeny').getByRole('button', { expanded: false }).filter({ has: page.locator('div.truncate') }).first();
  if (!(await picker.innerText()).includes(name)) {
    await picker.click();
    await page.getByRole('option', { name }).click();
  }
  await expect(picker).toContainText(name);
  await page.getByRole('button', { name: 'Stäng menyn' }).click();
}

test('menyn ligger bakom en knapp och stängs när man väljer en sida', async ({ page }) => {
  await page.goto('/');
  const nav = page.getByRole('navigation', { name: 'Huvudmeny' });
  await expect(nav).toBeHidden();
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();

  // Översikten: nyckeltalen får hela bredden (förr pressades de till en smal kolumn).
  const main = await page.locator('main').boundingBox();
  expect(main!.width).toBeGreaterThan(380);

  await openMenu(page);
  await expect(page.locator('#huvudmeny').getByRole('radiogroup', { name: 'Utseende' })).toBeVisible();
  await expect(page.locator('#huvudmeny').getByRole('link', { name: /Mitt konto/ })).toBeVisible();
  await nav.getByRole('link', { name: 'Fakturor', exact: true }).click();
  await expect(page).toHaveURL(/\/fakturor$/);
  await expect(nav).toBeHidden();

  // Esc och ett tryck utanför stänger också.
  await openMenu(page);
  await page.keyboard.press('Escape');
  await expect(nav).toBeHidden();
  await openMenu(page);
  await page.mouse.click(380, 400);
  await expect(nav).toBeHidden();
});

for (const mode of ['bolag', 'koncern'] as const) {
  test(`inga sidor är bredare än mobilen (${mode === 'bolag' ? COMPANY : 'hela koncernen'})`, async ({ page }) => {
    test.setTimeout(5 * 60_000);
    if (mode === 'bolag') await chooseCompanyMobile(page, COMPANY);
    const details: string[] = [];
    for (const path of PAGES) {
      await page.goto(path, { waitUntil: 'networkidle' });
      await expectNoSideways(page, path);
      // Första posten av varje sort öppnas också (fastighet, avtal, faktura och så vidare).
      const link = await page
        .locator(`main a[href^="${path === '/' ? '/x' : path}/"]`)
        .evaluateAll((as) => as.map((a) => a.getAttribute('href') ?? '').find((h) => /\/[0-9a-f-]{36}$/.test(h)));
      if (link) details.push(link);
    }
    expect(details.length).toBeGreaterThan(5);
    for (const path of details) {
      await page.goto(path, { waitUntil: 'networkidle' });
      await expectNoSideways(page, path);
    }
  });
}

test('dialoger får plats på mobilen', async ({ page }) => {
  await chooseCompanyMobile(page, COMPANY);
  await page.goto('/fastigheter');
  await page.getByRole('button', { name: 'Ny fastighet' }).click();
  const dialog = page.getByRole('dialog', { name: /Ny fastighet/ });
  await expect(dialog).toBeVisible();
  const box = await dialog.boundingBox();
  expect(box!.x).toBeGreaterThanOrEqual(0);
  expect(box!.x + box!.width).toBeLessThanOrEqual(390);
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
});
