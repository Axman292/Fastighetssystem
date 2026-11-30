import { chooseCompany, expect, fieldIn, fillDialog, test, today } from './fixtures';
import { activateContract, COMPANY, createCustomer, createDraftContract, createPropertyWithObject, runBilling } from './helpers';

test('avisering, betalning och kreditfaktura', async ({ page }) => {
  const { objectNr, propertyName } = await createPropertyWithObject(page, { rent: '8000' });
  const customer = await createCustomer(page);
  await createDraftContract(page, objectNr, customer, { index: false });
  await activateContract(page);

  await runBilling(page, propertyName);

  // Avin finns under Fakturor med rätt belopp (8 000 + 25 % moms)
  await page.goto('/fakturor');
  await page.getByPlaceholder(/Sök/).first().fill(customer);
  const row = page.getByRole('row').filter({ hasText: customer }).first();
  await expect(row).toContainText('10 000');
  await row.getByRole('link').first().click();
  await page.waitForURL(/\/fakturor\/[0-9a-f-]{36}$/);

  // Delbetalning
  await page.getByRole('button', { name: 'Registrera betalning' }).click();
  const pay = page.getByRole('dialog', { name: /Registrera betalning/ });
  await fieldIn(pay, 'Belopp (kr)').fill('4000');
  await fieldIn(pay, 'Betalningsdag').fill(today());
  await pay.getByRole('button', { name: 'Registrera' }).click();
  await expect(pay).toBeHidden();
  await expect(page.getByText('6 000,00').first()).toBeVisible();

  // Kreditera en rad med för stort belopp: ett fel ska synas
  await page.getByRole('button', { name: 'Kreditera' }).click();
  const credit = page.getByRole('dialog', { name: /Kreditera/ });
  await credit.getByText('Välj rader och belopp').click();
  await credit.getByPlaceholder('kr').first().fill('999999');
  await credit.getByRole('button', { name: /Kreditera|Skapa/ }).last().click();
  await expect(credit.getByRole('alert')).toBeVisible();

  // Kreditera resten
  await credit.getByText(/Hela det som återstår/).click();
  await fieldIn(credit, 'Orsak (visas på kreditfakturan)').fill('Robottest');
  await credit.getByRole('button', { name: /Kreditera|Skapa/ }).last().click();
  await expect(credit).toBeHidden();
});

test('betalning med orimligt belopp ger ett synligt fel', async ({ page }) => {
  await chooseCompany(page, COMPANY);
  await page.goto('/fakturor');
  await page.getByText('Obetalda', { exact: true }).click();
  const unpaid = page.getByRole('button', { name: /Registrera betalning på faktura/ }).first();
  await unpaid.click();
  const pay = page.getByRole('dialog', { name: /Registrera betalning/ });
  await fieldIn(pay, 'Belopp (kr)').fill('-5');
  await pay.getByRole('button', { name: 'Registrera' }).click();
  await expect(pay.getByRole('alert').first()).toBeVisible();
  await fillDialog(page, /Registrera betalning/, { 'Belopp (kr)': 'abc' }, 'Registrera');
  await expect(pay.getByRole('alert').first()).toBeVisible();
});
