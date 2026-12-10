import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * QA: all e-post ska gå genom deliverEmail i billing/delivery.ts, där e-postspärren
 * (The More Hotels adress för digitala underlag med flera) kontrolleras före varje utskick.
 * Testet läser källkoden och larmar om någon annan fil börjar skicka e-post på egen hand.
 */
const SRC = join(__dirname, '..', 'src');
const files = (dir: string): string[] =>
  readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? files(p) : p.endsWith('.ts') ? [p] : [];
  });

const FORBIDDEN = [/from ['"]nodemailer['"]/, /require\(['"]nodemailer['"]\)/, /createTransport\(/, /smtp\/email/, /\.sendMail\(/, /from ['"]@getbrevo|sib-api-v3/];
const ALLOWED = new Set(['billing/delivery.ts']);

describe('e-post har bara en väg ut', () => {
  it('ingen fil utom billing/delivery.ts skickar e-post själv', () => {
    const hits: string[] = [];
    for (const f of files(SRC)) {
      const rel = relative(SRC, f).replace(/\\/g, '/');
      if (ALLOWED.has(rel)) continue;
      const text = readFileSync(f, 'utf8');
      for (const re of FORBIDDEN) if (re.test(text)) hits.push(`${rel}: ${re}`);
    }
    expect(hits).toEqual([]);
  });

  it('deliverEmail kontrollerar spärren innan något skickas', () => {
    const d = readFileSync(join(SRC, 'billing', 'delivery.ts'), 'utf8');
    const fn = d.slice(d.indexOf('export async function deliverEmail'));
    const guard = fn.indexOf('blockReason(');
    expect(guard).toBeGreaterThan(0);
    for (const send of ['sendBrevo(', 'sendMail(', 'writeFileSync(', 'saveTest']) {
      const i = fn.indexOf(send);
      if (i >= 0) expect([send, guard < i]).toEqual([send, true]);
    }
  });
});
