import { chooseCompany, expect, test } from './fixtures';
import { COMPANY } from './helpers';

/**
 * Roboten går runt på alla sidor den hittar via menyn och länkarna (högst två sidor av varje sort,
 * till exempel två avtal och två hyresgäster). Ingen sida får krascha eller ge serverfel,
 * och ingen sida får visa "undefined", "NaN" eller "[object Object]".
 */
for (const mode of ['bolag', 'koncern'] as const) {
  test(`alla sidor går att öppna (${mode === 'bolag' ? COMPANY : 'hela koncernen'})`, async ({ page }) => {
    test.setTimeout(10 * 60_000);
    await chooseCompany(page, mode === 'bolag' ? COMPANY : 'Hela koncernen');
    const seen = new Set<string>();
    const queue = ['/'];
    const kind = (p: string) => p.replace(/\/[0-9a-f-]{36}/g, '/:id').replace(/\?.*/, '');
    const bad: string[] = [];
    while (queue.length && seen.size < 300) {
      const path = queue.shift()!;
      if (seen.has(path)) continue;
      seen.add(path);
      await page.goto(path, { waitUntil: 'networkidle' });
      const text = await page.locator('main').innerText().catch(() => '');
      const m = text.match(/.{0,40}\b(undefined|NaN|\[object Object\]|Invalid Date)\b.{0,40}/);
      if (m) bad.push(`${path}: "${m[0].trim()}"`);
      const links = await page.$$eval('a[href^="/"]', (as) => as.map((a) => a.getAttribute('href') ?? ''));
      for (const l of links) {
        const p = l.split('#')[0];
        if (!p || p.startsWith('/api') || /\.(pdf|xlsx|xml|zip|se)$|download|export/i.test(p)) continue;
        if ([...seen, ...queue].filter((x) => kind(x) === kind(p)).length < 2) queue.push(p);
      }
    }
    expect(seen.size).toBeGreaterThan(30);
    expect(bad, 'Sidor som visar trasiga värden').toEqual([]);
  });
}
