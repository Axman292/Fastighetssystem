import { expect, Locator, Page, test as base } from '@playwright/test';

/**
 * Robotens "ögon". Under varje test noteras:
 * - JavaScript-fel i webbläsaren (sidan kraschar),
 * - innehåll som säkerhetsrubrikerna (CSP) stoppar, t.ex. ett skript eller en bild från en annan adress,
 * - serverfel (5xx) från API:et,
 * - tysta fel: en ändring (POST/PUT/PATCH/DELETE) som API:et nekar
 *   utan att användaren får se något felmeddelande på skärmen.
 * Testet blir rött om något av det händer, även om stegen i övrigt gick igenom.
 */
export interface Problem {
  kind: string;
  detail: string;
}

export const test = base.extend<{ problems: Problem[]; allowApiErrors: (pattern: RegExp) => void }>({
  problems: [
    async ({ page }, use) => {
      const problems: Problem[] = [];
      const allowed: RegExp[] = [];
      (page as Page & { __allowed?: RegExp[] }).__allowed = allowed;
      page.on('pageerror', (e) => {
        // React varnar ibland för att sidan ritades om när roboten byter sida mitt i laddningen
        // (fel 418/423/425). Det märks inte för användaren och går inte att återskapa för hand.
        if (/Minified React error #(418|423|425)/.test(e.message)) {
          console.warn(`Varning (räknas inte som fel): ${e.message.slice(0, 120)}`);
          return;
        }
        problems.push({ kind: 'JavaScript-fel', detail: e.message });
      });
      page.on('console', (msg) => {
        // Säkerhetsrubrikerna i next.config.ts får inte stoppa något som sidan själv behöver.
        if (msg.type() === 'error' && /Content Security Policy/i.test(msg.text())) {
          problems.push({ kind: 'Stoppat av säkerhetsrubrik (CSP)', detail: msg.text().slice(0, 300) });
        }
      });
      page.on('response', async (res) => {
        const url = res.url();
        if (!url.includes('/api/')) return;
        const status = res.status();
        if (status < 400) return;
        const method = res.request().method();
        const path = url.replace(/^https?:\/\/[^/]+/, '');
        if (allowed.some((a) => a.test(path))) return;
        let message = '';
        try {
          message = ((await res.json()) as { message?: string }).message ?? '';
        } catch {
          /* inget svar */
        }
        if (status >= 500) {
          problems.push({ kind: `Serverfel ${status}`, detail: `${method} ${path} ${message}` });
          return;
        }
        if (method === 'GET' || status === 401) return;
        // Ge sidan en stund att visa felet, kontrollera sedan att något felmeddelande syns.
        await page.waitForTimeout(800).catch(() => undefined);
        const visible = await page
          .getByRole('alert')
          .filter({ visible: true })
          .count()
          .catch(() => 1);
        if (!visible) problems.push({ kind: 'Tyst fel', detail: `${method} ${path} nekades (${status}: ${message}) men inget fel visades` });
      });
      await use(problems);
      expect(problems, 'Roboten hittade fel under testet').toEqual([]);
    },
    { auto: true },
  ],
  allowApiErrors: async ({ page }, use) => {
    await use((pattern) => (page as Page & { __allowed?: RegExp[] }).__allowed!.push(pattern));
  },
});

export { expect };

/** Unikt suffix så att testerna kan köras många gånger mot samma databas. */
export const uniq = () => `${Date.now().toString(36)}${Math.floor(Math.random() * 1000)}`;

/** Väljer bolag i bolagsväljaren uppe till vänster. */
export async function chooseCompany(page: Page, name: string | RegExp) {
  await page.goto('/');
  const picker = page.getByRole('button', { expanded: false }).filter({ has: page.locator('div.truncate') }).first();
  if ((await picker.innerText()).match(name)) return;
  await picker.click();
  await page.getByRole('option', { name }).click();
  await expect(picker).toContainText(name);
}

export const today = () => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Stockholm' }).format(new Date());

/** Fältet vars rubrik är exakt label (rubriken ligger i en <span> i samma <label> som fältet). */
export function fieldIn(scope: Locator, label: string) {
  return scope
    .locator('label')
    .filter({ has: scope.page().locator(':scope > span', { hasText: new RegExp(`^${label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`) }) })
    .locator('input, select, textarea')
    .first();
}

/** Fyller i och skickar en dialog. Värden: text för fält, true/false för kryssrutor. */
export async function fillDialog(page: Page, title: string | RegExp, values: Record<string, string | boolean>, submit?: string | RegExp) {
  const dialog = page.getByRole('dialog', { name: title });
  await expect(dialog).toBeVisible();
  for (const [label, value] of Object.entries(values)) {
    if (typeof value === 'boolean') {
      await dialog.locator('label').filter({ hasText: label }).getByRole('checkbox').setChecked(value);
      continue;
    }
    const field = fieldIn(dialog, label);
    if ((await field.evaluate((e) => e.tagName)) === 'SELECT') await field.selectOption({ label: value });
    else await field.fill(value);
  }
  if (submit) await dialog.getByRole('button', { name: submit }).click();
  return dialog;
}

/** Avsnitt på en sida med rubriken title (rubrik + knappar ligger i samma rad). */
export function section(page: Page, title: string) {
  return page.locator('section').filter({ has: page.getByText(title, { exact: true }) }).last();
}
