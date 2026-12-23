import type { INestApplication } from '@nestjs/common';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { login, startApp } from './helpers';

/**
 * Granskning inför drift 2026-12-23: slumpade händelseförlopp mot ett oberoende facit.
 *
 * Facit räknas här i testet, per avtal, hyresrad och kalendermånad, utan att använda någon av
 * systemets funktioner. Slumpen är styrd av ett frö, så ett fel går att köra om exakt (SIM_SEED).
 */
let app: INestApplication;
let stop: () => Promise<void>;
let agent: Awaited<ReturnType<typeof login>>;
let db: Client;
let company: string;
let propertyId: string;
let seed = Number(process.env.SIM_SEED ?? 20261223);
const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
const int = (a: number, b: number) => a + Math.floor(rnd() * (b - a + 1));
const one = <T>(xs: T[]) => xs[int(0, xs.length - 1)];

// ------------------------------------------------------------------ eget kalenderfacit
const pad = (n: number) => String(n).padStart(2, '0');
const daysIn = (y: number, m: number) => [31, y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][m - 1];
/** Månad som löpnummer: 0 = januari 2026 */
const label = (i: number) => `${2026 + Math.floor(i / 12)}-${pad((i % 12) + 1)}`;
interface Line { ore: number; from: string; to: string | null }
interface K { id: string; customerId: string; lineId: string; lines: Line[]; vat: number; billed: Set<number>; end: string | null }

/** Hyran för en rad i en månad: hela beloppet, annars andelen dagar. */
function monthRent(l: Line, i: number): number {
  const [y, m] = label(i).split('-').map(Number);
  const n = daysIn(y, m);
  let days = 0;
  for (let d = 1; d <= n; d++) {
    const iso = `${y}-${pad(m)}-${pad(d)}`;
    if (iso >= l.from && (!l.to || iso <= l.to)) days += 1;
  }
  return (l.ore * days) / n;
}

beforeAll(async () => {
  process.env.OUTBOX_DIR = mkdtempSync(join(tmpdir(), 'gr-sim-'));
  for (const k of ['BREVO_API_KEY', 'SMTP_HOST']) delete process.env[k];
  ({ app, stop } = await startApp('fastighet_test_granskning_sim' + (process.env.SIM_SEED ?? '')));
  db = new Client({ connectionString: process.env.DATABASE_URL });
  await db.connect();
  agent = await login(app);
  const me = await agent.get('/auth/me').expect(200);
  company = me.body.companies.find((c: { companyName: string }) => c.companyName === 'Fastighet AB Hemporten K').companyId;
  await agent.patch(`/companies/${company}`).send({ bankgiro: '5050-1055', vatNr: 'SE559000002201', invoiceEmail: 'hyror@qa.test' }).expect(200);
  await agent.post('/auth/switch-company').send({ companyId: company }).expect(200);
  propertyId = (await agent.post('/properties').send({ name: 'Simulering', designation: 'Malmö S 1', category: 'mixed' }).expect(201)).body.id;
}, 60_000);
afterAll(async () => {
  await db.end();
  await stop();
});

let n = 0;
async function contract(): Promise<K> {
  n += 1;
  const commercial = rnd() < 0.4;
  const vat = commercial ? 2500 : 0;
  const kr = int(300000, 2500000) / 100;
  const from = `${label(int(0, 8))}-${pad(rnd() < 0.5 ? 1 : int(2, 28))}`;
  const objectId = (await agent.post('/objects').send({ propertyId, objectNr: `S${n}`, type: commercial ? 'commercial' : 'apartment', areaM2: 50, monthlyRent: kr, rentValidFrom: '2020-01-01', ...(commercial ? { vatLiable: true } : {}) }).expect(201)).body.id;
  const customerId = (await agent.post('/customers').send({ kind: 'person', name: `Sim Nr${n}`, email: `sim${n}@qa.test` }).expect(201)).body.id;
  const k = await agent.post('/contracts').send({ type: commercial ? 'commercial' : 'residential', customerId, startDate: from, objectIds: [objectId] });
  expect(k.status, JSON.stringify(k.body)).toBe(201);
  await agent.post(`/contracts/${k.body.id}/activate`).send({}).expect(201);
  const l = (await db.query('select id, amount_ore::float a, vat_rate_bp from contract_line where contract_id = $1', [k.body.id])).rows;
  expect(l).toHaveLength(1);
  expect(l[0].a).toBe(Math.round(kr * 100));
  expect(l[0].vat_rate_bp).toBe(vat);
  return { id: k.body.id, customerId, lineId: l[0].id, lines: [{ ore: l[0].a, from, to: null }], vat, billed: new Set(), end: null };
}

async function bill(k: K, from: number, months: number, combined: boolean): Promise<void> {
  const body = months === 1
    ? { periodMonth: label(from) }
    : { periodKind: 'custom', periodMonth: label(from), periodEndMonth: label(from + months - 1), invoiceMode: combined ? 'combined' : 'separate' };
  const r = await agent.post('/billing-runs').send({ invoiceDate: '2026-12-23', customerIds: [k.customerId], ...body });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  const run = (await agent.get(`/billing-runs/${r.body.id}`).expect(200)).body;
  if (!run.invoices.length) return void (await agent.delete(`/billing-runs/${r.body.id}`).expect(204));
  const a = await agent.post(`/billing-runs/${r.body.id}/approve`).send({ fingerprint: run.fingerprint, acknowledgeWarnings: true });
  expect(a.body.ok, JSON.stringify([a.body, run.issues])).toBe(true);
}

const sums = async (k: K) => {
  const r = (await db.query(`select coalesce(sum(net_ore),0)::float net, coalesce(sum(vat_ore),0)::float vat, count(*)::int n from invoice where contract_id = $1 and status = 'issued'`, [k.id])).rows[0];
  return r as { net: number; vat: number; n: number };
};

describe('slumpade avtal, ändringar och aviseringar', () => {
  it('summan av alla avier är exakt hyran för de aviserade månaderna, varken mer eller mindre', async () => {
    const wrong: string[] = [];
    let invoices = 0;
    for (let i = 0; i < 30; i++) {
      const k = await contract();
      const log: string[] = [`rad ${k.lines[0].ore} från ${k.lines[0].from}`];
      let cursor = Number(k.lines[0].from.slice(5, 7)) - 1;
      const steps = int(4, 9);
      for (let s = 0; s < steps && cursor < 23; s++) {
        const what = rnd();
        if (what < 0.62 || s === 0) {
          const months = one([1, 1, 1, 2, 3, 3, 6, 12]);
          // Ibland överlappar perioden månader som redan aviserats
          const start = rnd() < 0.25 && cursor > Number(k.lines[0].from.slice(5, 7)) ? cursor - 1 : cursor;
          const len = Math.min(months, 23 - start);
          const combined = rnd() < 0.5;
          await bill(k, start, len, combined);
          for (let m = start; m < start + len; m++) k.billed.add(m);
          cursor = Math.max(cursor, start + len);
          log.push(`avi ${label(start)} ${len} mån ${combined ? 'samlad' : 'separat'}`);
        } else if (what < 0.92 && !k.end) {
          // Ändrad hyra, ofta bakåt i tiden
          const last = k.lines[k.lines.length - 1];
          const from = `${label(int(Number(last.from.slice(5, 7)) - 1 + (last.from.startsWith('2027') ? 12 : 0), Math.min(22, cursor + 1)))}-${pad(rnd() < 0.7 ? 1 : int(2, 28))}`;
          if (from <= last.from) continue;
          const ore = Math.max(100000, last.ore + int(-90000, 90000));
          const r = await agent.post(`/contracts/${k.id}/lines/${k.lineId}/change`).send({ validFrom: from, amount: ore / 100 });
          expect(r.status, JSON.stringify(r.body)).toBeLessThan(300);
          k.lineId = r.body.id;
          const [y, m, d] = from.split('-').map(Number);
          last.to = new Date(Date.UTC(y, m - 1, d - 1)).toISOString().slice(0, 10);
          k.lines.push({ ore, from, to: null });
          log.push(`ny hyra ${ore} från ${from}`);
        } else if (!k.end && s > 1) {
          const last = k.lines[k.lines.length - 1];
          const end = `${label(int(Math.max(0, cursor - 3), Math.min(22, cursor + 1)))}-${pad(int(1, 28))}`;
          if (end < last.from) continue;
          const r = await agent.post(`/contracts/${k.id}/terminate`).send({ terminationReceived: '2026-01-01', terminatedBy: 'mutual', endDate: end });
          expect(r.status, JSON.stringify(r.body)).toBe(201);
          k.end = end;
          last.to = end;
          log.push(`upphör ${end}`);
        }
      }
      // En sista månad hämtar in alla ändringar bakåt
      await bill(k, cursor, 1, false);
      k.billed.add(cursor);
      const got = await sums(k);
      invoices += got.n;
      const months = [...k.billed];
      const want = k.lines.reduce((s, l) => s + months.reduce((t, m) => t + monthRent(l, m), 0), 0);
      // Avrundning till öre görs per rad och period, så några enstaka öre kan skilja
      if (Math.abs(got.net - want) > 12) wrong.push(`avtal ${i}: aviserat ${got.net}, facit ${want.toFixed(1)}: ${log.join(' | ')}`);
      if (Math.abs(got.vat - (got.net * k.vat) / 10000) > 12) wrong.push(`avtal ${i}: moms ${got.vat} på ${got.net}`);
      const bad = (await db.query(`select i.invoice_nr, b.balance_ore from invoice i join invoice_balance b on b.invoice_id = i.id where i.contract_id = $1 and b.balance_ore < 0`, [k.id])).rows;
      if (bad.length) wrong.push(`avtal ${i}: negativt saldo ${JSON.stringify(bad)}: ${log.join(' | ')}`);
      // En körning till ska inte ge några justeringar
      const again = await agent.post('/billing-runs').send({ invoiceDate: '2026-12-23', customerIds: [k.customerId], periodMonth: label(cursor) }).expect(201);
      const run = (await agent.get(`/billing-runs/${again.body.id}`).expect(200)).body;
      if (run.invoices.length) wrong.push(`avtal ${i}: extra avi vid omkörning ${JSON.stringify(run.invoices.map((x: { totalOre: number }) => x.totalOre))}: ${log.join(' | ')}`);
      await agent.delete(`/billing-runs/${again.body.id}`).expect(204);
    }
    console.log(`30 avtal, ${invoices} avier`);
    expect(wrong).toEqual([]);
  }, 120_000);
});

describe('slumpade betalningar, krediteringar, omfördelningar och återbetalningar', () => {
  it('reskontran, tillgodohavanden och bokföringen stämmer med varandra efter varje kund', async () => {
    const wrong: string[] = [];
    const customers = (await db.query(`select distinct customer_id id from invoice where status = 'issued' order by 1 limit 25`)).rows.map((r) => r.id as string);
    let ops = 0;
    for (const c of customers) {
      const log: string[] = [];
      for (let s = 0; s < 8; s++) {
        ops += 1;
        const what = rnd();
        const inv = (await db.query(`select i.id, b.balance_ore::float b, i.total_ore::float t from invoice i join invoice_balance b on b.invoice_id = i.id where i.customer_id = $1 and i.status = 'issued' and i.kind <> 'credit_note' order by i.invoice_nr`, [c])).rows;
        const pays = (await db.query(`select id, amount_ore::float a from payment where customer_id = $1 order by created_at`, [c])).rows;
        let r: { status: number; body: unknown } | undefined;
        if (what < 0.45) {
          const target = one(inv);
          const kr = Math.max(1, one([target.b, target.t, target.t * 1.5, target.t * 0.3, target.t * 2])) / 100;
          r = await agent.post('/payments').send({ customerId: c, amount: Math.round(kr * 100) / 100 + s / 100, paymentDate: `2026-12-${pad(int(1, 22))}`, allocate: rnd() < 0.8 });
          log.push(`betalning ${kr}`);
        } else if (what < 0.65) {
          const target = one(inv);
          const lines = (await db.query('select id, net_ore::float a from invoice_line where invoice_id = $1', [target.id])).rows;
          const partial = rnd() < 0.5;
          r = await agent.post(`/invoices/${target.id}/credit`).send({ reason: 'sim', ...(partial ? { lines: [{ lineId: lines[0].id, amount: Math.round(Math.abs(lines[0].a) * rnd() * 0.6) / 100 + 0.01 }] } : {}) });
          log.push(`kredit ${partial ? 'del' : 'hel'}`);
        } else if (what < 0.8 && pays.length) {
          r = await agent.post(`/payments/${one(pays).id}/allocate`).send({});
          log.push('fördela');
        } else if (what < 0.88 && pays.length) {
          r = await agent.delete(`/payments/${one(pays).id}/allocations`);
          log.push('ångra fördelning');
        } else if (what < 0.95 && pays.length) {
          r = await agent.post(`/payments/${one(pays).id}/refunds`).send({ amount: int(1, 50000) / 100, refundDate: '2026-12-22' });
          log.push('återbetalning');
        } else if (pays.length) {
          r = await agent.delete(`/payments/${one(pays).id}`);
          log.push('ta bort betalning');
        }
        if (r && r.status >= 500) wrong.push(`${log.join(' | ')}: ${r.status}`);
      }
      const q = async (sql: string) => Number((await db.query(sql, [c])).rows[0].s ?? 0);
      const invoiced = await q(`select sum(total_ore) s from invoice where customer_id = $1 and status = 'issued'`);
      const paid = await q('select sum(amount_ore) s from payment where customer_id = $1');
      const refunded = await q('select sum(r.amount_ore) s from payment_refund r join payment p on p.id = r.payment_id where p.customer_id = $1');
      const balance = await q(`select sum(b.balance_ore) s from invoice i join invoice_balance b on b.invoice_id = i.id where i.customer_id = $1 and i.kind <> 'credit_note' and i.status = 'issued'`);
      const free = await q('select sum(unallocated_ore) s from payment_balance where customer_id = $1');
      if (balance - free !== invoiced - paid + refunded) wrong.push(`reskontra: ${balance} - ${free} <> ${invoiced} - ${paid} + ${refunded}: ${log.join(' | ')}`);
      const neg = await q(`select count(*) s from invoice i join invoice_balance b on b.invoice_id = i.id where i.customer_id = $1 and b.balance_ore < 0`);
      const negFree = await q('select count(*) s from payment_balance where customer_id = $1 and unallocated_ore < 0');
      if (neg || negFree) wrong.push(`negativt saldo (${neg} fakturor, ${negFree} betalningar): ${log.join(' | ')}`);
    }
    // Hela bolaget: bokföringen ska ge samma kundfordran och samma förskott som reskontran
    const settings = (await agent.get('/accounting/settings').expect(200)).body;
    const p = (await agent.get('/accounting/sie/preview?from=2026-01-01&to=2026-12-31').expect(200)).body;
    const account = new Map<string, number>();
    for (const v of p.vouchers) {
      let sum = 0;
      for (const row of v.rows) {
        const ore = row.debitOre - row.creditOre;
        sum += ore;
        account.set(row.account, (account.get(row.account) ?? 0) + ore);
      }
      if (sum !== 0) wrong.push(`verifikation går inte jämnt ut: ${v.text} ${sum}`);
    }
    const total = async (sql: string) => Number((await db.query(sql, [company])).rows[0].s ?? 0);
    const receivable = await total(`select sum(b.balance_ore) s from invoice i join invoice_balance b on b.invoice_id = i.id where i.company_id = $1 and i.kind <> 'credit_note' and i.status = 'issued'`);
    const prepaid = await total('select sum(unallocated_ore) s from payment_balance b join payment p on p.id = b.payment_id where p.company_id = $1');
    const cash = await total(`select coalesce((select sum(amount_ore) from payment where company_id = $1), 0) - coalesce((select sum(amount_ore) from payment_refund where company_id = $1), 0) s`);
    expect({
      kundfordran: account.get(settings.receivableAccount) ?? 0,
      förskott: -(account.get(settings.prepaymentAccount) ?? 0),
      bank: account.get(settings.bankAccount) ?? 0,
    }).toEqual({ kundfordran: receivable, förskott: prepaid, bank: cash });
    console.log(`${customers.length} kunder, ${ops} händelser, ${p.vouchers.length} verifikationer, kundfordran ${receivable / 100} kr`);
    expect(wrong).toEqual([]);
  }, 120_000);
});
