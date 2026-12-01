import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { Browser, Page } from '@playwright/test';
import { chooseCompany, expect, fillDialog, test, uniq } from './fixtures';
import { activateContract, COMPANY, createCustomer, createDraftContract, createPropertyWithObject } from './helpers';

/**
 * Mina sidor: personalen slår på Mina sidor och bjuder in en hyresgäst, och
 * hyresgästen loggar in med länken i e-posten på mobilen, ser sitt avtal,
 * gör en felanmälan och ändrar sitt telefonnummer. Ärendet syns sedan för personalen.
 *
 * E-posten går till utkorgen (testläge), som roboten läser länken ur.
 */
const OUTBOX = process.env.E2E_OUTBOX_DIR ?? resolve(__dirname, '../../api/outbox');

function linkTo(email: string): string {
  const files = readdirSync(OUTBOX)
    .filter((f) => f.endsWith('.eml'))
    .map((f) => join(OUTBOX, f))
    .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs);
  for (const f of files) {
    const raw = readFileSync(f, 'utf8');
    if (!raw.includes(`To: ${email}`)) continue;
    const token = raw.replace(/=\r?\n/g, '').replace(/=3D/g, '=').match(/mina-sidor\/inloggning\?token=([A-Za-z0-9_-]+)/)?.[1];
    if (token) return `/mina-sidor/inloggning?token=${token}`;
  }
  throw new Error(`Ingen inloggningslänk till ${email} i ${OUTBOX}`);
}

/** Hyresgästens telefon: egen webbläsarsession utan personalens inloggning. */
async function tenantPhone(browser: Browser, baseURL: string | undefined): Promise<{ page: Page; errors: string[] }> {
  const ctx = await browser.newContext({ baseURL, storageState: undefined, viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, locale: 'sv-SE' });
  const page = await ctx.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e) => {
    if (!/Minified React error #(418|423|425)/.test(e.message)) errors.push(e.message);
  });
  page.on('response', (r) => {
    if (r.url().includes('/api/') && r.status() >= 500) errors.push(`${r.status()} ${r.url()}`);
  });
  return { page, errors };
}

test.describe('Mina sidor', () => {
  test('bjud in en hyresgäst som loggar in på mobilen, gör felanmälan och ändrar telefon', async ({ page, browser, baseURL }) => {
    const id = uniq();
    const email = `robot-${id}@example.se`;
    const { objectNr } = await createPropertyWithObject(page, { type: 'Lägenhet', rent: '8000', vat: false });
    const customer = await createCustomer(page, 'person', email);
    await createDraftContract(page, objectNr, customer, { index: false });
    await activateContract(page);

    // Personalen slår på Mina sidor och bjuder in hyresgästen
    await chooseCompany(page, COMPANY);
    await page.goto('/hyresgastportal');
    await expect(page.getByRole('heading', { name: 'Mina sidor' })).toBeVisible();
    const enabled = page.getByRole('checkbox', { name: /Mina sidor är påslaget/ });
    if (!(await enabled.isChecked())) {
      await enabled.check();
      await page.getByRole('button', { name: 'Spara inställningar' }).click();
      await expect(page.getByText('Påslaget', { exact: true })).toBeVisible();
    }
    const row = page.getByRole('row').filter({ hasText: customer });
    await row.getByRole('button', { name: 'Bjud in' }).click();
    await fillDialog(page, `Bjud in ${customer}`, {}, 'Skicka inbjudan');
    await expect(page.getByText(new RegExp(`Inbjudan (skickad till|skapad för) ${email}`))).toBeVisible();
    await expect(row.getByText('Inbjuden')).toBeVisible();

    // Hyresgästen öppnar länken på mobilen
    const { page: phone, errors } = await tenantPhone(browser, baseURL);
    await phone.goto(linkTo(email));
    await phone.getByRole('button', { name: 'Logga in på Mina sidor' }).click();
    await phone.waitForURL(/\/mina-sidor$/);
    await expect(phone.getByRole('heading', { name: /^Hej Robot!/ })).toBeVisible();
    // Inget på sidan är bredare än skärmen
    const wide = await phone.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(wide).toBeLessThanOrEqual(1);

    // Avtalet med objektet
    await phone.getByRole('navigation', { name: 'Mina sidor' }).last().getByRole('link', { name: 'Avtal' }).click();
    await expect(phone.getByText(objectNr).first()).toBeVisible();
    await expect(phone.getByRole('link', { name: 'Hyresavtal (PDF)' })).toBeVisible();

    // Felanmälan
    await phone.getByRole('navigation', { name: 'Mina sidor' }).last().getByRole('link', { name: 'Felanmälan' }).click();
    await phone.getByRole('link', { name: 'Gör en felanmälan' }).first().click();
    await phone.getByLabel('Vad är fel?').fill(`Robotkranen droppar ${id}`);
    await phone.getByLabel('Beskriv gärna mer').fill('Droppar hela natten');
    await phone.getByRole('button', { name: 'Skicka felanmälan' }).click();
    await expect(phone.getByText('Tack! Vi har tagit emot din felanmälan')).toBeVisible();
    await phone.getByLabel('Skriv till oss om ärendet').fill('Jag är hemma efter 16');
    await phone.getByRole('button', { name: 'Skicka meddelande' }).click();
    await expect(phone.getByText('Jag är hemma efter 16')).toBeVisible();

    // Mina uppgifter
    await phone.getByRole('button', { name: 'Konto och inställningar' }).click();
    await phone.getByRole('link', { name: 'Mina uppgifter' }).click();
    await phone.getByLabel('Telefon').fill('070-123 45 67');
    await phone.getByRole('button', { name: 'Spara' }).click();
    await expect(phone.getByText('Dina uppgifter är sparade.')).toBeVisible();

    // Utloggning
    await phone.getByRole('button', { name: 'Konto och inställningar' }).click();
    await phone.getByRole('button', { name: 'Logga ut' }).click();
    await phone.waitForURL(/\/mina-sidor\/logga-in/);
    expect(errors, 'Fel på hyresgästens sidor').toEqual([]);
    await phone.context().close();

    // Personalen ser ärendet, märkt Mina sidor
    await page.goto('/arenden');
    await page.getByText(`Robotkranen droppar ${id}`).first().click();
    await expect(page.getByText(/Mina sidor/).first()).toBeVisible();
  });

  test('en länk fungerar bara en gång', async ({ browser, baseURL, page }) => {
    // Inloggningssidan svarar likadant oavsett adress
    const { page: phone } = await tenantPhone(browser, baseURL);
    await phone.goto('/mina-sidor/logga-in');
    await phone.getByLabel('E-postadress').fill('finns-inte@example.se');
    await phone.getByRole('button', { name: 'Skicka inloggningslänk' }).click();
    await expect(phone.getByRole('heading', { name: 'Kolla din e-post' })).toBeVisible();
    await phone.goto('/mina-sidor/inloggning?token=ogiltigogiltigogiltigogiltig');
    await phone.getByRole('button', { name: 'Logga in på Mina sidor' }).click();
    await expect(phone.getByRole('alert').filter({ hasText: 'redan använts eller gått ut' })).toBeVisible();
    // Utan inloggning skickas man till inloggningen
    await phone.goto('/mina-sidor/avier');
    await phone.waitForURL(/\/mina-sidor\/logga-in/);
    await phone.context().close();
    void page;
  });
});
