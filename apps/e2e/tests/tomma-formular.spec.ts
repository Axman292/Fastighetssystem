import { chooseCompany, expect, test } from './fixtures';
import { COMPANY } from './helpers';

/**
 * Roboten öppnar varje "Ny …"-dialog på sidorna nedan och trycker på spara utan att fylla i något.
 * Då ska ett begripligt fel synas, sidan får inte krascha och inget tomt ska sparas.
 */
const PAGES = [
  '/bolag',
  '/fastigheter',
  '/kunder',
  '/leverantorer',
  '/leverantorsfakturor',
  '/arenden',
  '/nycklar',
  '/myndighetskrav',
  '/intresse',
  '/lediga',
  '/artiklar',
  '/kontoplan',
  '/anvandare',
  '/inkasso',
  '/autogiro',
  '/avtal/gransdragning',
  '/utskick',
];

for (const path of PAGES) {
  test(`tomt formulär på ${path}`, async ({ page }) => {
    await chooseCompany(page, COMPANY);
    await page.goto(path);
    await page.waitForLoadState('networkidle');
    const header = page.locator('main').getByRole('button', { name: /^(Ny|Nytt|Lägg till|Registrera)\b/ });
    const count = await header.count();
    test.skip(count === 0, 'Ingen knapp för att lägga till');
    for (let i = 0; i < count; i++) {
      await page.goto(path);
      await page.waitForLoadState('networkidle');
      const button = header.nth(i);
      if (!(await button.isVisible()) || !(await button.isEnabled())) continue;
      const name = (await button.innerText()).trim();
      await button.click();
      const dialog = page.getByRole('dialog');
      if (!(await dialog.isVisible().catch(() => false))) continue; // knappen ledde till en egen sida
      const submit = dialog.locator('button[type="submit"], button').filter({ hasNotText: /^(Avbryt|Stäng)$/ }).last();
      if (!(await submit.isEnabled())) continue; // spara är spärrad tills något fyllts i: bra
      const before = page.url();
      await submit.click();
      await page.waitForTimeout(1200);
      const stillOpen = await dialog.isVisible().catch(() => false);
      if (stillOpen) {
        // Webbläsarens egen markering av obligatoriska fält ("Fyll i det här fältet") räknas också
        const invalid = await dialog.locator('input:invalid, select:invalid, textarea:invalid').count();
        if (!invalid) await expect(dialog.getByRole('alert').first(), `"${name}" på ${path}: tomt formulär gav inget felmeddelande`).toBeVisible();
        if (invalid) {
          // Fyll bara i de obligatoriska fälten med rimliga värden och spara igen.
          // Nekar servern något annat ska det också synas (det kontrolleras av robotens ögon i fixtures).
          for (const el of await dialog.locator('input:invalid, select:invalid, textarea:invalid').elementHandles()) {
            const tag = await el.evaluate((e) => (e as Element).tagName);
            const type = await el.getAttribute('type');
            const mode = await el.getAttribute('inputmode');
            if (tag === 'SELECT') await el.selectOption({ index: 1 });
            else if (type === 'date') await el.fill(new Date().toISOString().slice(0, 10));
            else if (type === 'email') await el.fill('robot@example.se');
            else if (mode === 'decimal' || mode === 'numeric' || type === 'number') await el.fill('1');
            else await el.fill(`Robot ${Date.now().toString(36)}`);
          }
          await submit.click();
          await page.waitForTimeout(1500);
          if (await dialog.isVisible().catch(() => false)) {
            await expect(dialog.getByRole('alert').first(), `"${name}" på ${path}: sparade inte och visade inget fel`).toBeVisible();
          }
        }
      } else {
        expect.soft(page.url(), `"${name}" på ${path}: ett tomt formulär sparades`).toBe(before);
      }
    }
  });
}
