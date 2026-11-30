import { chooseCompany, expect, fieldIn, test } from './fixtures';
import { COMPANY } from './helpers';

test('felaktigt bankgiro på bolaget ger ett synligt fel', async ({ page }) => {
  await chooseCompany(page, COMPANY);
  await page.goto('/bolag');
  await page.getByRole('link', { name: COMPANY }).first().click();
  await page.waitForURL(/\/bolag\/[0-9a-f-]{36}/);
  const main = page.locator('main');
  const bankgiro = fieldIn(main, 'Bankgiro');
  await bankgiro.fill('12');
  await main.getByRole('button', { name: 'Spara' }).first().click();
  await expect(main.getByRole('alert').first()).toContainText('Ogiltigt bankgironummer');
  await expect(page.getByText('Sparat')).toHaveCount(0);
  // Ett riktigt bankgiro (Bankgirots exempelnummer) går att spara
  await bankgiro.fill('5050-1055');
  await main.getByRole('button', { name: 'Spara' }).first().click();
  await expect(page.getByText('Sparat').first()).toBeVisible();
});
