import type { INestApplication } from '@nestjs/common';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { isBankDay, ocrFor, ocrValid, periodAmount, roundingFor, vatFor } from '../src/billing/billing-rules';
import { login, startApp } from './helpers';

/**
 * QA fas 6: ekonomisk kontroll mot en OBEROENDE facitmodell.
 * Facit räknas här med egen, enkel kod (inte systemets funktioner), och jämförs sedan med
 * systemets resultat: först funktionerna med tusentals slumpade fall, sedan en hel kvartalsavisering
 * mot databasen, och till sist att reskontra och bokföringsunderlag går ihop.
 */

// ------------------------------------------------------------------ facitmodell

/** Antal dagar i månaden, räknat med kalenderregeln för skottår. */
function daysInMonth(y: number, m: number): number {
  if (m === 2) return (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0 ? 29 : 28;
  return [4, 6, 9, 11].includes(m) ? 30 : 31;
}
/** Hyra för [from, to] (inklusive) av en månadshyra: varje kalendermånad för sig, andel dagar. */
function facitRent(monthlyOre: number, from: string, to: string): number {
  let total = 0;
  let [y, m] = [Number(from.slice(0, 4)), Number(from.slice(5, 7))];
  while (`${y}-${String(m).padStart(2, '0')}-01` <= to) {
    const dim = daysInMonth(y, m);
    const mm = String(m).padStart(2, '0');
    const first = Math.max(1, from.startsWith(`${y}-${mm}`) ? Number(from.slice(8)) : 1);
    const last = Math.min(dim, to.startsWith(`${y}-${mm}`) ? Number(to.slice(8)) : dim);
    if (last >= first) total += last - first + 1 === dim ? monthlyOre : (monthlyOre * (last - first + 1)) / dim;
    m += 1;
    if (m === 13) [y, m] = [y + 1, 1];
  }
  return Math.round(total);
}
/** Avrundning halva bort från noll, som svensk praxis (−0,5 öre → −1 öre). */
const roundHalfAway = (x: number) => (x < 0 ? -Math.round(-x) : Math.round(x));
const facitVat = (netOre: number, pct: number) => roundHalfAway((netOre * pct) / 100);
const facitKrona = (ore: number) => roundHalfAway(ore / 100) * 100;
/** OCR enligt Bankgirot: referens + längdsiffra + Luhn. Skrivet om från specifikationen. */
function facitOcr(ref: string): string {
  const withLen = ref + String((ref.length + 2) % 10);
  const digits = withLen.split('').reverse().map(Number);
  const sum = digits.reduce((s, d, i) => s + (i % 2 === 0 ? (d * 2 > 9 ? d * 2 - 9 : d * 2) : d), 0);
  return withLen + String((10 - (sum % 10)) % 10);
}
/** Svenska bankfria dagar 2026–2030 enligt den officiella kalendern (skrivna för hand). */
const HELGDAGAR = new Set([
  // 2026: påsk 5/4
  '2026-01-01', '2026-01-06', '2026-04-03', '2026-04-06', '2026-05-01', '2026-05-14', '2026-06-06', '2026-06-19', '2026-12-24', '2026-12-25', '2026-12-26', '2026-12-31',
  // 2027: påsk 28/3
  '2027-01-01', '2027-01-06', '2027-03-26', '2027-03-29', '2027-05-01', '2027-05-06', '2027-06-06', '2027-06-25', '2027-12-24', '2027-12-25', '2027-12-26', '2027-12-31',
  // 2028: påsk 16/4
  '2028-01-01', '2028-01-06', '2028-04-14', '2028-04-17', '2028-05-01', '2028-05-25', '2028-06-06', '2028-06-23', '2028-12-24', '2028-12-25', '2028-12-26', '2028-12-31',
  // 2029: påsk 1/4
  '2029-01-01', '2029-01-06', '2029-03-30', '2029-04-02', '2029-05-01', '2029-05-10', '2029-06-06', '2029-06-22', '2029-12-24', '2029-12-25', '2029-12-26', '2029-12-31',
  // 2030: påsk 21/4
  '2030-01-01', '2030-01-06', '2030-04-19', '2030-04-22', '2030-05-01', '2030-05-30', '2030-06-06', '2030-06-21', '2030-12-24', '2030-12-25', '2030-12-26', '2030-12-31',
]);

// Deterministisk slump, så att ett fel går att återskapa.
let seed = 20261210;
const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
const iso = (d: Date) => d.toISOString().slice(0, 10);
const randomDate = (fromYear: number, years: number) => iso(new Date(Date.UTC(fromYear, 0, 1) + Math.floor(rnd() * years * 365.25) * 86_400_000));

describe('facit mot systemets räkneregler (utan databas)', () => {
  it('hyra för delperioder stämmer på öret i 5 000 slumpade fall, med skottår och årsskiften', () => {
    const diffs: string[] = [];
    for (let i = 0; i < 5000; i++) {
      const monthly = Math.floor(rnd() * 5_000_000) + 1;
      let a = randomDate(2027, 3);
      let b = randomDate(2027, 3);
      if (a > b) [a, b] = [b, a];
      const sys = periodAmount(monthly, a, b, { from: a, to: b });
      const fac = facitRent(monthly, a, b);
      if (sys !== fac) diffs.push(`${monthly} öre ${a}–${b}: system ${sys}, facit ${fac}`);
    }
    expect(diffs).toEqual([]);
  });

  it('februari i skottår 2028 räknas med 29 dagar', () => {
    expect(periodAmount(2_900_000, '2028-02-15', null, { from: '2028-02-01', to: '2028-02-29' })).toBe(1_500_000);
    expect(periodAmount(2_800_000, '2027-02-15', null, { from: '2027-02-01', to: '2027-02-28' })).toBe(1_400_000);
  });

  it('moms och öresavrundning stämmer för positiva och negativa belopp', () => {
    for (let i = 0; i < 20000; i++) {
      const net = Math.floor(rnd() * 20_000_000) - 10_000_000;
      for (const pct of [25, 12, 6]) expect(vatFor(net, pct * 100)).toBe(facitVat(net, pct));
      expect(net + roundingFor(net)).toBe(facitKrona(net));
    }
  });

  it('OCR-nummer följer Bankgirots längd- och kontrollsiffra', () => {
    for (let i = 0; i < 5000; i++) {
      const ref = String(Math.floor(rnd() * 10 ** (2 + Math.floor(rnd() * 12))));
      expect(ocrFor(ref)).toBe(facitOcr(ref));
      expect(ocrValid(facitOcr(ref))).toBe(true);
      // Ändrad siffra upptäcks
      const o = facitOcr(ref);
      const bad = o.slice(0, -1) + String((Number(o.at(-1)) + 1) % 10);
      expect(ocrValid(bad)).toBe(false);
    }
  });

  it('bankdagar 2026–2030 stämmer med den officiella helgdagskalendern', () => {
    const diffs: string[] = [];
    for (let t = Date.UTC(2026, 0, 1); t <= Date.UTC(2030, 11, 31); t += 86_400_000) {
      const d = iso(new Date(t));
      const w = new Date(t).getUTCDay();
      const facit = w !== 0 && w !== 6 && !HELGDAGAR.has(d);
      if (isBankDay(d) !== facit) diffs.push(d);
    }
    expect(diffs).toEqual([]);
  });
});

// ------------------------------------------------------------------ hela kedjan i databasen

let app: INestApplication;
let stop: () => Promise<void>;
let agent: Awaited<ReturnType<typeof login>>;
let db: Client;
let companyA: string;
const id: Record<string, string> = {};

beforeAll(async () => {
  process.env.OUTBOX_DIR = mkdtempSync(join(tmpdir(), 'qa-eko-'));
  for (const k of ['BREVO_API_KEY', 'SMTP_HOST']) delete process.env[k];
  ({ app, stop } = await startApp('fastighet_test_qa_ekonomi'));
  db = new Client({ connectionString: process.env.DATABASE_URL });
  await db.connect();
  agent = await login(app);
  const me = await agent.get('/auth/me').expect(200);
  companyA = me.body.companies.find((c: { companyName: string }) => c.companyName === 'Fastighet AB Hemporten K').companyId;
  await agent.patch(`/companies/${companyA}`).send({ bankgiro: '5050-1055', vatNr: 'SE559000002201', invoiceEmail: 'hyror@qa.test' }).expect(200);
  await agent.post('/auth/switch-company').send({ companyId: companyA }).expect(200);
  id.prop = (await agent.post('/properties').send({ name: 'QA Facit', designation: 'Eslöv QA 3', category: 'mixed' }).expect(201)).body.id;
  const obj = async (body: Record<string, unknown>) => (await agent.post('/objects').send({ propertyId: id.prop, rentValidFrom: '2024-01-01', ...body }).expect(201)).body.id;
  id.bostad = await obj({ objectNr: 'F1', type: 'apartment', areaM2: 61.5, monthlyRent: 8123.45 });
  id.lokal = await obj({ objectNr: 'F2', type: 'commercial', areaM2: 140, monthlyRent: 12345.67, vatLiable: true });
  id.p = await obj({ objectNr: 'F3', type: 'parking', monthlyRent: 777.77 });
  id.anna = (await agent.post('/customers').send({ kind: 'person', name: 'Anna Facit', email: 'anna@qa.test' }).expect(201)).body.id;
  id.bolag = (await agent.post('/customers').send({ kind: 'organization', name: 'Facit Butik AB', nationalId: '5590000039', email: 'butik@qa.test' }).expect(201)).body.id;
  const avtal = async (body: Record<string, unknown>) => {
    const c = (await agent.post('/contracts').send(body).expect(201)).body.id;
    await agent.post(`/contracts/${c}/activate`).send({}).expect(201);
    return c;
  };
  id.kBostad = await avtal({ type: 'residential', customerId: id.anna, startDate: '2027-01-17', objectIds: [id.bostad, id.p] });
  id.kLokal = await avtal({ type: 'commercial', customerId: id.bolag, startDate: '2027-02-10', endDate: '2027-03-20', objectIds: [id.lokal], billingInterval: 'quarter' });
});

afterAll(async () => {
  await db.end();
  await stop();
});

describe('kvartalsavisering mot facit', () => {
  it('varje avtals belopp, moms, avrundning och OCR stämmer på öret', async () => {
    const r = await agent.post('/billing-runs').send({ periodKind: 'quarter', periodMonth: '2027-01', invoiceMode: 'separate', invoiceDate: '2026-12-10' }).expect(201);
    const run = (await agent.get(`/billing-runs/${r.body.id}`).expect(200)).body;
    await agent.post(`/billing-runs/${r.body.id}/approve`).send({ fingerprint: run.fingerprint, acknowledgeWarnings: true }).expect(201);
    const { rows } = await db.query(
      `select contract_id, sum(net_ore)::bigint net, sum(vat_ore)::bigint vat, sum(total_ore)::bigint total,
              array_agg(ocr) ocrs, array_agg(invoice_nr order by invoice_nr) nrs
       from invoice where company_id = $1 and status = 'issued' group by contract_id`,
      [companyA],
    );
    const by = Object.fromEntries(rows.map((x) => [x.contract_id, x]));

    // Med "en avi per månad" avrundas varje månad och rad för sig, och momsen per avi.
    // Facit räknas likadant. Att räkna hela perioden i ett svep kan skilja högst 1 öre per avi.
    const months: [string, string][] = [['2027-01-01', '2027-01-31'], ['2027-02-01', '2027-02-28'], ['2027-03-01', '2027-03-31']];
    const clip = (a: string, b: string, f: string, t: string): [string, string] | null => {
      const x = a > f ? a : f;
      const y = b < t ? b : t;
      return x <= y ? [x, y] : null;
    };
    let bostadNet = 0;
    for (const [f, t] of months) {
      const c = clip('2027-01-17', '2099-12-31', f, t);
      if (c) bostadNet += facitRent(812_345, c[0], c[1]) + facitRent(77_777, c[0], c[1]);
    }
    expect(Number(by[id.kBostad].net)).toBe(bostadNet);
    expect(Number(by[id.kBostad].vat)).toBe(0);

    let lokalNet = 0;
    let lokalVat = 0;
    let lokalTotal = 0;
    for (const [f, t] of months) {
      const c = clip('2027-02-10', '2027-03-20', f, t);
      if (!c) continue;
      const n = facitRent(1_234_567, c[0], c[1]);
      lokalNet += n;
      lokalVat += facitVat(n, 25);
      lokalTotal += facitKrona(n + facitVat(n, 25));
    }
    expect(Number(by[id.kLokal].net)).toBe(lokalNet);
    expect(Number(by[id.kLokal].vat)).toBe(lokalVat);
    expect(Number(by[id.kLokal].total)).toBe(lokalTotal);

    for (const x of rows) for (const o of x.ocrs) expect(ocrValid(o)).toBe(true);
    const nrs = rows.flatMap((x) => x.nrs).map(Number).sort((a, b) => a - b);
    expect(nrs).toEqual(nrs.map((_, i) => nrs[0] + i)); // obruten nummerserie
  });

  it('samma kvartal kan inte aviseras igen', async () => {
    const r = await agent.post('/billing-runs').send({ periodKind: 'quarter', periodMonth: '2027-01', invoiceMode: 'separate', invoiceDate: '2026-12-11' });
    if (r.status === 201) {
      const d = (await agent.get(`/billing-runs/${r.body.id}`).expect(200)).body;
      expect(d.invoices).toHaveLength(0);
      await agent.delete(`/billing-runs/${r.body.id}`).expect(204);
    } else expect(r.status).toBe(409);
  });
});

describe('reskontra och bokföringsunderlag går ihop', () => {
  it('delbetalning, överbetalning och kreditering ger rätt saldon', async () => {
    const inv = (await db.query(`select id, total_ore, contract_id from invoice where company_id = $1 and status = 'issued' order by invoice_nr`, [companyA])).rows;
    const lokal = inv.find((x) => x.contract_id === id.kLokal)!;
    const bostad = inv.filter((x) => x.contract_id === id.kBostad);
    // Delbetalning 1 000 kr av lokalfakturan
    await agent.post(`/invoices/${lokal.id}/payments`).send({ amount: 1000, paymentDate: '2027-01-02' }).expect(201);
    // Överbetalning: bostadskundens första faktura + 500 kr
    const first = bostad[0];
    const p = await agent.post('/payments').send({ customerId: id.anna, amount: Number(first.total_ore) / 100 + 500, paymentDate: '2027-01-03', method: 'bankgiro' });
    expect([p.status, p.body.message, JSON.stringify(p.body.fields)]).toEqual([201, undefined, undefined]);
    // Kreditera hela lokalfakturans återstående del
    const c = await agent.post(`/invoices/${lokal.id}/credit`).send({ reason: 'QA facit' });
    expect(c.status).toBe(201);

    const bal = (await db.query(`select invoice_id, balance_ore::bigint b from invoice_balance where company_id = $1`, [companyA])).rows;
    const b = (iid: string) => Number(bal.find((x) => x.invoice_id === iid)?.b ?? 0);
    // Delbetald och sedan helt krediterad: den inbetalda tusenlappen blir ett tillgodo på
    // ORIGINALFAKTURAN (−1 000 kr), inte en ej fördelad betalning. Matematiskt rätt men
    // svårt att förstå. Se BUG-004 (kräver beslut om affärsregel).
    expect(b(lokal.id)).toBe(-100_000);
    // Överbetalningen på 500 kr fördelas automatiskt på kundens nästa obetalda avi.
    expect(b(first.id)).toBe(0);
    expect(b(bostad[1].id)).toBe(Number(bostad[1].total_ore) - 50_000);
    const negativa = bal.filter((x) => Number(x.b) < 0 && x.invoice_id !== lokal.id);
    expect(negativa).toEqual([]);
  });

  it('kundreskontrans summa = fakturor − krediteringar − fördelade betalningar', async () => {
    const t = (
      await db.query(
        `select (select coalesce(sum(total_ore),0) from invoice where company_id = $1 and status = 'issued')::bigint fakt,
                (select coalesce(sum(amount_ore),0) from payment_allocation where company_id = $1)::bigint fordelat,
                (select coalesce(sum(balance_ore),0) from invoice_balance where company_id = $1)::bigint saldo`,
        [companyA],
      )
    ).rows[0];
    // Kreditfakturor har negativt total_ore och ingår i summan av fakturor.
    expect(Number(t.saldo)).toBe(Number(t.fakt) - Number(t.fordelat));
  });

  it('SIE-exporten balanserar: varje verifikation summerar till 0 och debet = kredit totalt', async () => {
    await agent.post('/accounting/sie/exports').send({ from: '2026-12-01', to: '2027-03-31' }).expect(201);
    const items = (await db.query(`select source_key, rows from sie_export_item where company_id = $1`, [companyA])).rows as {
      source_key: string;
      rows: { account: string; amountOre: number }[];
    }[];
    expect(items.length).toBeGreaterThan(0);
    const obalans = items.filter((i) => i.rows.reduce((s, r) => s + Number(r.amountOre), 0) !== 0).map((i) => i.source_key);
    expect(obalans).toEqual([]);
    // Kundfordran (1510) i bokföringen = reskontrans saldo, minus ej fördelat förskott
    const k1510 = items.flatMap((i) => i.rows).filter((r) => r.account.startsWith('151')).reduce((s, r) => s + Number(r.amountOre), 0);
    const saldo = Number((await db.query(`select coalesce(sum(balance_ore),0)::bigint s from invoice_balance where company_id = $1`, [companyA])).rows[0].s);
    expect(k1510).toBe(saldo);
  });
});
