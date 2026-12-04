import { chooseCompany, expect, test, uniq } from './fixtures';
import { COMPANY } from './helpers';

/**
 * Uppgifter: förvaltaren lägger upp en återkommande uppgift och ger den till
 * vaktmästaren. Vaktmästaren loggar in på mobilen, ser bara Mina uppgifter,
 * bockar av uppgiften och får nästa datum. Övriga sidor är stängda för hen.
 *
 * Demodatan har vaktmästaren Valter (vaktmastare@example.se) med samma lösenord som admin.
 */
const CARETAKER = 'vaktmastare@example.se';
const PASSWORD = process.env.E2E_PASSWORD ?? process.env.SEED_ADMIN_PASSWORD ?? '';

test.describe('Uppgifter', () => {
  test('förvaltaren lägger upp en uppgift som vaktmästaren bockar av på mobilen', async ({ page, browser, baseURL }) => {
    const title = `Robot byt batterier ${uniq()}`;
    await chooseCompany(page, COMPANY);
    await page.goto('/uppgifter');
    await expect(page.getByRole('heading', { name: 'Uppgifter' })).toBeVisible();
    await page.getByRole('button', { name: 'Ny uppgift' }).click();
    const dialog = page.getByRole('dialog', { name: 'Ny uppgift' });
    await dialog.getByLabel('Vad ska göras').fill(title);
    await dialog.getByLabel('Utförs av').selectOption({ label: 'Valter Vaktmästare (fastighetsskötare)' });
    await dialog.getByRole('button', { name: 'Återkommande' }).click();
    await dialog.getByLabel('Antal').fill('10');
    await dialog.getByLabel('Enhet').selectOption('month');
    await dialog.getByLabel('Checklista').fill('Port 1\nPort 2');
    await dialog.getByRole('button', { name: 'Lägg upp uppgiften' }).click();
    await page.waitForURL(/\/uppgifter\/[0-9a-f-]{36}$/);
    await expect(page.getByRole('heading', { name: title })).toBeVisible();
    await expect(page.getByText('Var 10:e månad', { exact: false })).toBeVisible();

    // Vaktmästaren på mobilen
    const ctx = await browser.newContext({ baseURL, storageState: undefined, viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, locale: 'sv-SE' });
    const phone = await ctx.newPage();
    const errors: string[] = [];
    phone.on('pageerror', (e) => {
      if (!/Minified React error #(418|423|425)/.test(e.message)) errors.push(e.message);
    });
    phone.on('response', (r) => {
      if (r.url().includes('/api/') && r.status() >= 500) errors.push(`${r.status()} ${r.url()}`);
    });
    await phone.goto('/login');
    await phone.getByLabel('E-post').fill(CARETAKER);
    await phone.getByLabel('Lösenord').fill(PASSWORD);
    await phone.getByRole('button', { name: /logga in/i }).click();
    await phone.waitForURL(/\/mina-uppgifter$/);
    await expect(phone.getByRole('heading', { name: /^Hej Valter/ })).toBeVisible();

    // Menyn har bara Mina uppgifter
    await phone.getByRole('button', { name: 'Öppna menyn' }).click();
    const nav = phone.getByRole('navigation', { name: 'Huvudmeny' });
    await expect(nav.getByRole('link')).toHaveCount(1);
    await expect(nav.getByRole('link', { name: 'Mina uppgifter' })).toBeVisible();
    await phone.keyboard.press('Escape');

    // Inget är bredare än skärmen
    expect(await phone.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(1);

    // Bocka av uppgiften
    await phone.getByRole('button', { name: `Markera ${title} som gjord` }).click();
    const done = phone.getByRole('dialog', { name: 'Markera som gjord' });
    await expect(done.getByRole('checkbox', { name: 'Port 1' })).toBeChecked();
    await done.getByRole('checkbox', { name: 'Port 2' }).uncheck();
    await done.getByLabel('Anteckning').fill('Port 2 saknade batteri, köper fler');
    await done.getByRole('button', { name: 'Klart' }).click();
    await expect(phone.getByRole('status')).toContainText(`${title} är gjord. Nästa gång:`);
    await expect(phone.getByText('Gjort senaste två veckorna')).toBeVisible();

    // Andra sidor är stängda
    await phone.goto('/fakturor');
    await phone.waitForURL(/\/mina-uppgifter$/);
    expect(errors).toEqual([]);
    await ctx.close();

    // Förvaltaren ser historiken
    await page.reload();
    await expect(page.getByText('Port 2 saknade batteri, köper fler')).toBeVisible();
    await expect(page.getByText('Inte gjort: Port 2')).toBeVisible();
  });
});
