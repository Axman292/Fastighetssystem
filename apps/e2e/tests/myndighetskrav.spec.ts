import { expect, test } from './fixtures';
import { createPropertyWithObject } from './helpers';

test.describe('myndighetskrav', () => {
  test('en signerad kontroll makuleras med orsak i stället för att tas bort', async ({ page }) => {
    await createPropertyWithObject(page);
    const propertyId = page.url().split('/').pop()!;
    const item = await page.request.post('/api/compliance/items', {
      data: { propertyId, name: 'Robot OVK', category: 'ventilation', kind: 'external', intervalMonths: 36 },
    });
    expect(item.ok()).toBeTruthy();
    const itemId = (await item.json()).id as string;
    const performedDate = new Date(Date.now() - 86400000).toLocaleDateString('sv-SE', { timeZone: 'Europe/Stockholm' });
    const insp = await page.request.post(`/api/compliance/items/${itemId}/inspections`, { data: { performedDate, result: 'approved' } });
    expect(insp.ok()).toBeTruthy();

    await page.goto(`/myndighetskrav/${itemId}`);
    await expect(page.getByText(/Signerad av/)).toBeVisible();
    // Ta bort finns bara för osignerade kontroller.
    const footer = page.locator('li').filter({ hasText: /Signerad av/ });
    await expect(footer.getByRole('button', { name: 'Ta bort' })).toHaveCount(0);
    await footer.getByRole('button', { name: 'Makulera' }).click();
    const dialog = page.getByRole('dialog', { name: /Makulera kontroll/ });
    await expect(dialog.getByRole('button', { name: 'Makulera' })).toBeDisabled();
    await dialog.getByRole('textbox').fill('Registrerad på fel anläggning');
    await dialog.getByRole('button', { name: 'Makulera' }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByText('Makulerad', { exact: true })).toBeVisible();
    await expect(page.getByText(/Registrerad på fel anläggning/)).toBeVisible();
    await expect(footer.getByRole('button', { name: 'Makulera' })).toHaveCount(0);
  });
});
