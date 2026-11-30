import { resolve } from 'node:path';
import { chooseCompany, expect, fieldIn, test, uniq } from './fixtures';
import { COMPANY } from './helpers';

const LOGO = resolve(__dirname, '../../api/test/fixtures/exempel-logotyp.png');

test('fakturans utseende: logotyp, färg och meddelande med förhandsvisning', async ({ page }) => {
  await chooseCompany(page, COMPANY);
  await page.goto('/bolag');
  await page.getByRole('link', { name: COMPANY }).first().click();
  await page.waitForURL(/\/bolag\/[0-9a-f-]{36}$/);
  await page.getByRole('link', { name: 'Anpassa utseendet' }).click();
  await page.waitForURL(/\/utseende$/);
  await expect(page.getByRole('heading', { name: 'Fakturans utseende' })).toBeVisible();

  // Förhandsvisningen är en PDF
  const preview = (kind?: string) =>
    page.waitForResponse((r) => r.url().includes('/invoice-preview') && r.request().method() === 'POST' && (!kind || (r.request().postData() ?? '').includes(kind)));
  const first = await preview();
  expect(first.status()).toBe(201);
  expect(first.headers()['content-type']).toContain('application/pdf');
  await expect(page.getByTestId('invoice-preview')).toBeVisible();

  // En SVG nekas med en förklaring
  await page.getByLabel('Välj logotyp').setInputFiles({ name: 'logo.svg', mimeType: 'image/svg+xml', buffer: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>') });
  await expect(page.getByRole('alert').filter({ hasText: 'PNG' })).toBeVisible();

  // Logotypen laddas upp och syns direkt
  const again = preview();
  await page.getByLabel('Välj logotyp').setInputFiles(LOGO);
  await expect(page.getByTestId('logo-preview').locator('img')).toBeVisible();
  await expect(page.getByText('exempel-logotyp.png')).toBeVisible();
  await again;

  // Färg och påminnelse i förhandsvisningen
  const color = preview('terrakotta');
  await page.getByRole('radio', { name: 'Terrakotta' }).click();
  expect((await color).status()).toBe(201);
  const reminder = preview('reminder');
  await page.getByRole('tab', { name: 'Påminnelse' }).click();
  expect((await reminder).status()).toBe(201);

  // Egen färg med fel kod ger ett synligt fel när man sparar
  await page.getByRole('radio', { name: 'Egen färg' }).click();
  await page.getByRole('textbox', { name: /Färgkod/ }).fill('#12');
  await page.getByRole('button', { name: 'Spara' }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'färgkod' })).toBeVisible();
  await page.getByRole('textbox', { name: /Färgkod/ }).fill('#1d6b74');

  // Meddelande och kontaktuppgifter sparas (unikt meddelande så att testet kan köras igen mot samma databas)
  const message = `Felanmälan gör du på www.exempel.se. ${uniq()}`;
  await fieldIn(page.locator('main'), 'Telefon').fill('040-12 34 56');
  await fieldIn(page.locator('main'), 'Meddelande').fill(message);
  await page.getByRole('button', { name: 'Spara' }).click();
  await expect(page.getByText('Sparat.')).toBeVisible();
  await page.reload();
  await expect(fieldIn(page.locator('main'), 'Meddelande')).toHaveValue(message);
  await expect(page.getByText('Vald: Egen färg #1d6b74')).toBeVisible();

  // Logotypen kan tas bort igen
  await page.getByRole('button', { name: 'Ta bort' }).click();
  await expect(page.getByText('Ingen logotyp ännu')).toBeVisible();
});
