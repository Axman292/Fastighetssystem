import { chooseCompany, expect, test } from './fixtures';
import { COMPANY, createCustomer } from './helpers';

/**
 * Start från Hogia: en obetald avi ur rapporten "Fakturor med fakturarader"
 * läses in i importcentralen och blir ingående kundfordran.
 * Kunden, numret och beloppen är påhittade.
 */
test('importcentral: obetald avi från Hogia blir ingående kundfordran', async ({ page }) => {
  const customer = await createCustomer(page);
  const nr = 900_000_000 + Math.floor(Math.random() * 90_000_000);
  const headers = ['Fakturanummer', 'Företag', 'Fakturamottagare', 'Fakturamottagare, person/orgnr', 'Fakturatyp', 'Fakturadatum', 'Förfallodatum',
    'Fakturaperiod fr.o.m.', 'Fakturaperiod t.o.m.', 'Belopp exkl. moms', 'Moms', 'Öresavrundning', 'Fakturabelopp', 'Kvar att betala', 'OCR',
    'Kontraktsnummer', 'Objektnummer', 'Artikelnummer', 'Beskrivning', 'Belopp exkl. moms', 'Moms', 'Inkl. moms'];
  const row = (paid: boolean, n: number) =>
    [n, COMPANY, customer, '', 'Hyresavi', '2026-11-25', '2026-11-30', '2026-12-01', '2026-12-31', 1200, 0, 0, 1200, paid ? 0 : 1200, `25${n}01`, '', '', 'ART01', 'Hyra förråd', 1200, 0, 1200].join(';');
  const csv = [headers.join(';'), row(false, nr), row(true, nr + 1)].join('\r\n');

  await chooseCompany(page, COMPANY);
  await page.goto('/import');
  await page.getByRole('button', { name: 'Ny import' }).click();
  const dialog = page.getByRole('dialog', { name: /Ny import/ });
  await dialog.getByRole('textbox').first().fill(`Robot Hogia ${nr}`);
  await dialog.getByRole('combobox').selectOption({ label: 'Hogia DinHyresvärd' });
  await dialog.getByRole('button', { name: 'Skapa' }).click();
  await page.waitForURL(/\/import\/[0-9a-f-]{36}/);

  await page.locator('input[type=file]').setInputFiles({ name: 'Fakturor med fakturarader.csv', mimeType: 'text/csv', buffer: Buffer.from(csv, 'utf8') });
  await expect(page.getByText('Obetalda avier och fakturor, ingående kundfordran (DinHyresvärd)').first()).toBeVisible();
  await page.getByRole('button', { name: 'Nästa: mappning' }).click();
  await page.getByRole('button', { name: 'Nästa: kontrollera' }).click();
  await page.getByRole('button', { name: 'Nästa: testimport' }).click();
  await page.getByRole('button', { name: 'Kör testimport' }).click();
  await expect(page.getByText('Testet gick igenom utan fel. Importen kan genomföras.')).toBeVisible();
  await page.getByRole('button', { name: 'Nästa: genomför' }).click();
  await page.getByRole('button', { name: 'Genomför import' }).click();
  await page.getByRole('dialog', { name: 'Genomför import' }).getByRole('button', { name: 'Genomför import' }).click();
  await expect(page.getByRole('dialog', { name: 'Genomför import' })).toBeHidden();

  // Bara den obetalda avin finns, med Hogias nummer och märkt som ingående kundfordran
  await page.goto('/fakturor');
  await page.getByPlaceholder(/Sök/).first().fill(customer);
  const rows = page.getByRole('row').filter({ hasText: customer });
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText(String(nr));
  await rows.first().getByRole('link').first().click();
  await page.waitForURL(/\/fakturor\/[0-9a-f-]{36}$/);
  await expect(page.getByText(/Ingående kundfordran från tidigare system/)).toBeVisible();
});
