import { chooseCompany, expect, test, uniq } from './fixtures';
import { COMPANY } from './helpers';

/**
 * Meddelanden: förvaltaren sätter upp ett anslag på anslagstavlan och skriver ett brev
 * till hyresgästerna med en färdig mall. Brevet sparas och går att hämta som PDF.
 */
test.describe('Meddelanden', () => {
  test('anslag sätts upp och tas ner', async ({ page }) => {
    const title = `Robot städdag ${uniq()}`;
    await chooseCompany(page, COMPANY);
    await page.goto('/anslagstavla');
    await expect(page.getByRole('heading', { name: 'Anslagstavla' })).toBeVisible();
    await page.getByRole('button', { name: 'Nytt anslag' }).click();
    const dialog = page.getByRole('dialog', { name: 'Nytt anslag' });
    await dialog.getByLabel('Rubrik').fill(title);
    await dialog.getByLabel('Text').fill('Välkommen till städdag på gården.');
    await dialog.getByRole('button', { name: 'Sätt upp' }).click();
    const card = page.locator('div').filter({ has: page.getByRole('heading', { name: title }) }).last();
    await expect(card.getByText('Visas nu')).toBeVisible();
    await card.getByRole('button', { name: 'Ta ner' }).click();
    await expect(page.getByRole('heading', { name: title })).toBeHidden();
    await page.getByRole('button', { name: /^Avslutade/ }).click();
    await expect(page.getByRole('heading', { name: title })).toBeVisible();
  });

  test('brev med mall sparas och kan skrivas ut som PDF', async ({ page }) => {
    const name = `Robotbrev ${uniq()}`;
    await chooseCompany(page, COMPANY);
    await page.goto('/brev/ny');
    await page.getByLabel('Mall').selectOption({ label: 'Allmän information' });
    await page.getByLabel('Namn på brevet').fill(name);
    const create = page.getByRole('button', { name: /^Skapa \d+ brev$/ });
    await expect(create).toBeEnabled();
    await create.click();
    await page.getByRole('dialog', { name: 'Skapa brevet' }).getByRole('button', { name: 'Skapa brev' }).click();
    await page.waitForURL(/\/brev\/[0-9a-f-]{36}/);
    await expect(page.getByRole('heading', { name })).toBeVisible();
    const href = await page.getByRole('link', { name: /Skriv ut alla/ }).getAttribute('href');
    const pdf = await page.request.get(href!);
    expect(pdf.headers()['content-type']).toBe('application/pdf');
    await page.goto('/brev');
    await expect(page.getByRole('link', { name })).toBeVisible();
  });
});
