import { expect, Page } from '@playwright/test';
import { chooseCompany, fieldIn, fillDialog, uniq } from './fixtures';

export const COMPANY = 'P Dahlqvist Förvaltning AB';

/** Skapar en egen fastighet med ett lokalobjekt, så att testet inte rör demodatan. */
export async function createPropertyWithObject(page: Page, opts: { type?: string; rent?: string; vat?: boolean } = {}) {
  const id = uniq();
  await chooseCompany(page, COMPANY);
  await page.goto('/fastigheter');
  await page.getByRole('button', { name: 'Ny fastighet' }).click();
  await fillDialog(
    page,
    /Ny fastighet/,
    { Namn: `Robot ${id}`, Fastighetsbeteckning: `Höör Robot ${id}`, Kategori: 'Kommersiell' },
    'Skapa fastighet',
  );
  await page.waitForURL(/\/fastigheter\/[0-9a-f-]{36}$/);
  await page.getByRole('button', { name: 'Nytt objekt' }).click();
  const objectNr = `R${id}`.slice(0, 12);
  const dialog = await fillDialog(page, /Nytt objekt/, {
    Objektsnummer: objectNr,
    Typ: opts.type ?? 'Lokal',
    'Area (m²)': '50',
    'Månadshyra (kr, exkl. moms)': opts.rent ?? '10000',
  });
  if (opts.vat ?? true) await dialog.locator('label').filter({ hasText: 'Momspliktig' }).getByRole('checkbox').check();
  await dialog.getByRole('button', { name: 'Skapa objekt' }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText(objectNr).first()).toBeVisible();
  return { propertyName: `Robot ${id}`, objectNr };
}

export async function createCustomer(page: Page, kind: 'person' | 'organization' = 'organization', email = 'robot@example.se') {
  const name = kind === 'organization' ? `Robotbolaget ${uniq()} AB` : `Robot Robotsson ${uniq()}`;
  await chooseCompany(page, COMPANY);
  await page.goto('/kunder');
  await page.getByRole('button', { name: 'Ny hyresgäst' }).click();
  await fillDialog(
    page,
    /Ny hyresgäst/,
    {
      Typ: kind === 'organization' ? 'Företag eller förening' : 'Privatperson',
      Namn: name,
      'E-post': email,
      Adress: 'Robotgatan 1',
      Postnummer: '243 30',
      Ort: 'Höör',
    },
    'Lägg till',
  );
  await page.waitForURL(/\/kunder\/[0-9a-f-]{36}$/);
  return name;
}

/** Nytt avtal via sidan Nytt avtal. Returnerar avtalets adress. */
export async function createDraftContract(page: Page, objectNr: string, customer: string, opts: { index?: boolean; kpi?: string; start?: string } = {}) {
  await page.goto('/avtal/nytt');
  await page.getByPlaceholder('Sök objekt eller fastighet').fill(objectNr);
  await page.locator('label').filter({ hasText: objectNr }).getByRole('checkbox').check();
  const customerSelect = fieldIn(page.locator('main'), 'Hyresgäst');
  const option = await customerSelect.locator('option').filter({ hasText: customer }).first().innerText();
  await customerSelect.selectOption({ label: option });
  if (opts.index !== undefined) await page.getByRole('checkbox', { name: /Indexklausul/ }).setChecked(opts.index);
  if (opts.start) await fieldIn(page.locator('main'), 'Avtalet börjar').fill(opts.start);
  if (opts.kpi) await page.getByPlaceholder('t.ex. 418,96').fill(opts.kpi);
  await page.getByRole('button', { name: 'Skapa utkast' }).click();
  await page.waitForURL(/\/avtal\/[0-9a-f-]{36}$/);
  await expect(page.getByText('Utkast').first()).toBeVisible();
  return page.url();
}

/** Aktiverar avtalet som visas. */
export async function activateContract(page: Page) {
  await page.getByRole('button', { name: 'Aktivera avtal' }).click();
  await fillDialog(page, 'Aktivera avtal', {}, 'Aktivera');
  await expect(page.getByRole('dialog')).toBeHidden();
  await expect(page.getByText(/^(Aktivt|Kommande)$/).first()).toBeVisible();
}

/** Ny aviseringskörning för första månaden i listan, bara för fastigheten propertyName. Godkänns. */
export async function runBilling(page: Page, propertyName: string) {
  await page.goto('/avisering');
  const cont = page.getByRole('button', { name: 'Fortsätt granska' });
  if (await cont.isVisible()) {
    // En tidigare körning ligger som utkast: makulera den så att en ny kan skapas
    await cont.click();
    await page.getByRole('button', { name: /Makulera/ }).first().click();
    await page.getByRole('dialog').getByRole('button', { name: /Makulera/ }).click();
    await page.waitForURL(/\/avisering$/);
  }
  await page.getByRole('button', { name: 'Ny aviseringskörning' }).click();
  const dialog = page.getByRole('dialog', { name: 'Ny aviseringskörning' });
  await dialog.locator('label').filter({ hasText: propertyName }).getByRole('checkbox').check();
  await dialog.getByRole('button', { name: 'Skapa underlag' }).click();
  await page.waitForURL(/\/avisering\/[0-9a-f-]{36}$/);
  await expect(page.getByText(propertyName).first()).toBeVisible();
  await page.getByRole('button', { name: /^Godkänn/ }).click();
  const approve = page.getByRole('dialog', { name: /Godkänn avisering/ });
  const ack = approve.getByRole('checkbox');
  if (await ack.isVisible()) await ack.check();
  await approve.getByRole('button', { name: /Godkänn/ }).click();
  await expect(approve).toBeHidden();
}
