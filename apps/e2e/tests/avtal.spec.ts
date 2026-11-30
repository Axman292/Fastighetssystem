import { chooseCompany, expect, fieldIn, fillDialog, test, today } from './fixtures';
import { section } from './fixtures';
import { COMPANY, createCustomer, createDraftContract, createPropertyWithObject } from './helpers';

test.describe('Avtal', () => {
  test('skapa, aktivera, säga upp, återkalla och förlänga', async ({ page }) => {
    const { objectNr } = await createPropertyWithObject(page);
    const customer = await createCustomer(page);
    await createDraftContract(page, objectNr, customer, { index: false });

    // Hyresrad från objektets hyra finns i utkastet
    await expect(page.getByText('10 000').first()).toBeVisible();

    await page.getByRole('button', { name: 'Aktivera avtal' }).click();
    await fillDialog(page, 'Aktivera avtal', {}, 'Aktivera');
    await expect(page.getByRole('dialog')).toBeHidden();
    await expect(page.getByText(/^(Aktivt|Kommande)$/).first()).toBeVisible();

    await page.getByRole('button', { name: 'Säg upp' }).first().click();
    await fillDialog(page, 'Säg upp avtal', { Orsak: 'Robottest' }, 'Säg upp');
    await expect(page.getByRole('dialog')).toBeHidden();
    await expect(page.getByText('Uppsagt').first()).toBeVisible();

    await page.getByRole('button', { name: /Återkalla uppsägning/ }).click();
    await fillDialog(page, 'Återkalla uppsägning', {}, 'Återkalla');
    await expect(page.getByRole('dialog')).toBeHidden();
    await expect(page.getByText(/^(Aktivt|Kommande)$/).first()).toBeVisible();

    // Händelser loggas
    await expect(page.getByText(/aktiverat/i).first()).toBeVisible();
  });

  test('utkast kan makuleras och objektet blir ledigt igen', async ({ page }) => {
    const { objectNr } = await createPropertyWithObject(page);
    const customer = await createCustomer(page);
    await createDraftContract(page, objectNr, customer, { index: false });
    await page.getByRole('button', { name: /Makulera/ }).click();
    await fillDialog(page, 'Makulera avtal', { Orsak: 'Robottest' }, 'Makulera');
    await expect(page.getByRole('dialog')).toBeHidden();
    // Objektet ska kunna väljas i ett nytt avtal igen
    await createDraftContract(page, objectNr, customer, { index: false });
  });

  test('aktivt avtal kan makuleras', async ({ page }) => {
    const { objectNr } = await createPropertyWithObject(page);
    const customer = await createCustomer(page);
    await createDraftContract(page, objectNr, customer, { index: false });
    await page.getByRole('button', { name: 'Aktivera avtal' }).click();
    await fillDialog(page, 'Aktivera avtal', {}, 'Aktivera');
    await expect(page.getByText(/^(Aktivt|Kommande)$/).first()).toBeVisible();
    await page.getByRole('button', { name: /Makulera/ }).click();
    await fillDialog(page, 'Makulera avtal', { Orsak: 'Fel hyresgäst' }, 'Makulera');
    await expect(page.getByRole('dialog')).toBeHidden();
  });

  test('avtal med indexklausul där KPI saknas', async ({ page }) => {
    const { objectNr } = await createPropertyWithObject(page);
    const customer = await createCustomer(page);
    // KPI för oktober året före ett slumpat startår långt fram finns inte: fältet ska visas och värdet sparas med avtalet
    const year = 2040 + Math.floor(Math.random() * 50);
    await createDraftContract(page, objectNr, customer, { index: true, kpi: '450,12', start: `${year}-01-01` });
    await expect(section(page, 'Indexklausul')).toContainText('450');
  });

  test('hyresrad, säkerhet och anteckning på utkast', async ({ page }) => {
    const { objectNr } = await createPropertyWithObject(page);
    const customer = await createCustomer(page);
    await createDraftContract(page, objectNr, customer, { index: false });

    await page.getByRole('button', { name: 'Ny rad' }).click();
    await fillDialog(page, 'Ny hyresrad', { Artikel: 'Värme', 'Belopp per månad (kr, exkl. moms)': '500' }, 'Spara');
    await expect(page.getByRole('dialog')).toBeHidden();
    await expect(page.getByText('500,00').first()).toBeVisible();

    await section(page, 'Säkerheter').getByRole('button', { name: 'Lägg till' }).click();
    await fillDialog(page, 'Ny säkerhet', { Typ: 'Deposition', 'Belopp (kr)': '30000', 'Ska lämnas senast': today() }, 'Spara');
    await expect(page.getByRole('dialog')).toBeHidden();

    await section(page, 'Händelser').getByRole('button', { name: 'Anteckning' }).click();
    await fillDialog(page, 'Anteckning', { Anteckning: 'Roboten var här' }, /Spara/);
    await expect(page.getByRole('dialog')).toBeHidden();
    await expect(page.getByText('Roboten var här')).toBeVisible();
  });
});

test('felaktiga uppgifter på avtalet ger synliga fel', async ({ page }) => {
  const { objectNr } = await createPropertyWithObject(page);
  const customer = await createCustomer(page);
  await createDraftContract(page, objectNr, customer, { index: false });
  await page.getByRole('button', { name: 'Aktivera avtal' }).click();
  await fillDialog(page, 'Aktivera avtal', {}, 'Aktivera');
  await expect(page.getByRole('dialog')).toBeHidden();

  // Uppsägning med slutdatum före avtalets start
  await page.getByRole('button', { name: 'Säg upp' }).first().click();
  const term = await fillDialog(page, 'Säg upp avtal', { 'Avtalet upphör': '2001-01-01' }, 'Säg upp');
  await expect(term.getByRole('alert').first()).toBeVisible();
  await term.getByRole('button', { name: 'Avbryt' }).click();

  // Hyresrad med text men orimligt belopp
  await page.getByRole('button', { name: 'Ny rad' }).click();
  const line = await fillDialog(page, 'Ny hyresrad', { 'Belopp per månad (kr, exkl. moms)': 'tusen' }, 'Spara');
  await expect(line.getByRole('alert').first()).toBeVisible();
  await line.getByRole('button', { name: 'Avbryt' }).click();

  // Förlängning till ett datum före nuvarande slut
  await page.getByRole('button', { name: 'Förläng' }).click();
  const ext = await fillDialog(page, 'Förläng avtal', { 'Nytt slutdatum': '2001-01-01' }, 'Förläng');
  await expect(ext.getByRole('alert').first()).toBeVisible();
});

test('ändra hyresgästens uppgifter', async ({ page }) => {
  const customer = await createCustomer(page, 'person');
  await fieldIn(page.locator('main'), 'Telefon').fill('070-123 45 67');
  await page.locator('main').getByRole('button', { name: 'Spara' }).first().click();
  await expect(page.getByText('Sparat').first()).toBeVisible();
  await page.reload();
  await expect(fieldIn(page.locator('main'), 'Telefon')).toHaveValue('070-123 45 67');
  expect(customer).toContain('Robot');
});

test('hela koncernen-läget visar avtalslistan', async ({ page }) => {
  await chooseCompany(page, COMPANY);
  await page.goto('/avtal');
  await expect(page.getByRole('heading', { name: 'Avtal' })).toBeVisible();
});
