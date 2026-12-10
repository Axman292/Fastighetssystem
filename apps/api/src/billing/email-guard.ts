import { getPool } from '../db/db';

/**
 * Spärrlista för e-post. Kontrolleras i backend före VARJE e-postmeddelande, i alla lägen
 * (Brevo, SMTP och testläge), och har alltid företräde framför tillåtelselistan (EMAIL_ALLOWLIST).
 *
 * En adress spärras om något av följande gäller:
 *  0. Den står i PERMANENT_BLOCKLIST nedan (kan inte tas bort utan kodändring).
 *  1. Den finns i miljövariabeln EMAIL_BLOCKLIST (kommaseparerad, "@domän.se" spärrar en hel domän).
 *  2. Den finns i tabellen email_blocklist (Administration → Användare → E-postspärr).
 *  3. Namnspärren: adressen är registrerad på en kund, kundkontakt eller ett bolag vars namn
 *     innehåller något av mönstren i EMAIL_BLOCK_NAMES (standard "more hotel"). Det skyddar
 *     The More Hotels adress för digitala underlag även innan den exakta adressen är inlagd.
 *     EMAIL_BLOCK_NAMES=off stänger namnspärren.
 *
 * Kan spärrkontrollen mot databasen inte köras stoppas utskicket (fail closed).
 * Ett meddelande med flera mottagare (to, cc, bcc) stoppas helt om någon av dem är spärrad.
 */

/**
 * Adresser som är spärrade i koden och inte kan tas bort i appen eller i inställningarna.
 * The More Hotels adress för digitala underlag (bekräftad av ägaren 2026-12-10): den tar emot
 * hotellets ekonomiska underlag och får aldrig få något från TerraMetry.
 */
export const PERMANENT_BLOCKLIST: readonly string[] = ['digitalaunderlag@themorehotel.se'];

const EMAIL_RE = /[^\s<>,;:"'()[\]]+@[^\s<>,;:"'()[\]]+/g;

/** Plockar ut alla e-postadresser ur en eller flera fält, i gemener och utan "mailto:". */
export function extractAddresses(...fields: (string | string[] | null | undefined)[]): string[] {
  const out = new Set<string>();
  for (const f of fields) {
    for (const part of Array.isArray(f) ? f : [f]) {
      if (!part) continue;
      const text = part.normalize('NFKC').replace(/mailto:/gi, ' ');
      for (const m of text.match(EMAIL_RE) ?? []) out.add(m.toLowerCase().replace(/\.+$/, ''));
    }
  }
  return [...out];
}

function listFromEnv(name: string): string[] {
  return (process.env[name] ?? '')
    .split(/[,;\s]+/)
    .map((x) => x.trim().toLowerCase())
    .filter(Boolean);
}

/** Sant om adressen träffar ett mönster: exakt adress eller "@domän" (även underdomäner). */
export function matchesPattern(addr: string, pattern: string): boolean {
  const p = pattern.trim().toLowerCase();
  if (!p) return false;
  if (p.startsWith('@')) return addr.endsWith(p) || addr.endsWith(`.${p.slice(1)}`);
  return addr === p;
}

export function namePatterns(): string[] {
  const raw = process.env.EMAIL_BLOCK_NAMES;
  if (raw?.trim().toLowerCase() === 'off') return [];
  const list = (raw ?? 'more hotel')
    .split(/[,;]+/)
    .map((x) => x.trim().toLowerCase())
    .filter((x) => x.length >= 3);
  return list;
}

/** Spärr enligt EMAIL_BLOCKLIST. Ingen databas behövs. */
export function envBlock(addresses: string[]): string | null {
  const list = [...PERMANENT_BLOCKLIST, ...listFromEnv('EMAIL_BLOCKLIST')];
  for (const a of addresses) {
    if (list.some((p) => matchesPattern(a, p))) return a;
  }
  return null;
}

/** Spärr enligt tabellen email_blocklist och namnspärren. Kastar om databasen inte svarar. */
async function dbBlock(addresses: string[]): Promise<{ address: string; why: string } | null> {
  if (!process.env.DATABASE_URL || !addresses.length) return null;
  const pool = getPool();
  // Listan är liten (några adresser och domäner), så den läses hel och jämförs här.
  const { rows: listed } = await pool.query<{ pattern: string }>(`select pattern from email_blocklist`);
  for (const a of addresses) {
    if (listed.some((r) => matchesPattern(a, r.pattern))) return { address: a, why: 'spärrlistan' };
  }
  const names = namePatterns();
  if (!names.length) return null;
  const likes = names.map((n) => `%${n.replace(/[%_\\]/g, (c) => `\\${c}`)}%`);
  const { rows } = await pool.query<{ email: string; name: string }>(
    `select lower(trim(c.email)) as email, c.name from customer c
       where lower(trim(c.email)) = any($1::text[]) and c.name ilike any($2::text[])
     union all
     select lower(trim(k.email)), coalesce(cu.name, k.name) from customer_contact k left join customer cu on cu.id = k.customer_id
       where lower(trim(k.email)) = any($1::text[]) and (k.name ilike any($2::text[]) or cu.name ilike any($2::text[]))
     union all
     select lower(trim(co.invoice_email)), co.name from company co
       where lower(trim(co.invoice_email)) = any($1::text[]) and co.name ilike any($2::text[])
     limit 1`,
    [addresses, likes],
  );
  if (rows[0]) return { address: rows[0].email, why: `namnspärren (${rows[0].name})` };
  return null;
}

/**
 * Null om meddelandet får skickas, annars en förklaring. Kontrollerar alla mottagare.
 * Fel vid kontrollen räknas som spärrat, så att inget går iväg om spärren inte kan kontrolleras.
 */
export async function blockReason(recipients: { to: string; cc?: string[]; bcc?: string[] }): Promise<string | null> {
  const addresses = extractAddresses(recipients.to, recipients.cc, recipients.bcc);
  if (!addresses.length) return 'Spärrad: ingen giltig mottagaradress.';
  const env = envBlock(addresses);
  if (env) return `Spärrad: ${env} finns på spärrlistan och får aldrig ta emot e-post från systemet.`;
  try {
    const hit = await dbBlock(addresses);
    if (hit) return `Spärrad: ${hit.address} stoppas av ${hit.why} och får aldrig ta emot e-post från systemet.`;
  } catch (err) {
    return `Spärrad: spärrlistan kunde inte kontrolleras (${(err as Error).message.slice(0, 120)}). Inget skickades.`;
  }
  return null;
}

/**
 * Spärrade adresser bland många mottagare, med två databasfrågor totalt.
 * Används av förhandsgranskningen i Utskick så att spärrade mottagare syns innan något skickas.
 */
export async function blockedAmong(addresses: string[]): Promise<Map<string, string>> {
  const all = extractAddresses(addresses);
  const out = new Map<string, string>();
  const env = [...PERMANENT_BLOCKLIST, ...listFromEnv('EMAIL_BLOCKLIST')];
  for (const a of all) if (env.some((p) => matchesPattern(a, p))) out.set(a, 'Spärrad: finns på spärrlistan.');
  const rest = all.filter((a) => !out.has(a));
  if (!rest.length || !process.env.DATABASE_URL) return out;
  try {
    const pool = getPool();
    const { rows: listed } = await pool.query<{ pattern: string }>(`select pattern from email_blocklist`);
    for (const a of rest) if (listed.some((r) => matchesPattern(a, r.pattern))) out.set(a, 'Spärrad: finns på spärrlistan.');
    const names = namePatterns();
    if (names.length) {
      const likes = names.map((n) => `%${n.replace(/[%_\\]/g, (c) => `\\${c}`)}%`);
      const { rows } = await pool.query<{ email: string }>(
        `select lower(trim(email)) as email from customer where lower(trim(email)) = any($1::text[]) and name ilike any($2::text[])
         union select lower(trim(k.email)) from customer_contact k left join customer cu on cu.id = k.customer_id
           where lower(trim(k.email)) = any($1::text[]) and (k.name ilike any($2::text[]) or cu.name ilike any($2::text[]))
         union select lower(trim(invoice_email)) from company where lower(trim(invoice_email)) = any($1::text[]) and name ilike any($2::text[])`,
        [rest, likes],
      );
      for (const r of rows) out.set(r.email, 'Spärrad: namnspärren.');
    }
  } catch {
    for (const a of rest) if (!out.has(a)) out.set(a, 'Spärrad: spärrlistan kunde inte kontrolleras.');
  }
  return out;
}

/** Spärrorsak för en enskild adress ur resultatet från blockedAmong. */
export function reasonFor(map: Map<string, string>, raw: string): string | null {
  for (const a of extractAddresses(raw)) {
    const r = map.get(a);
    if (r) return r;
  }
  return null;
}
