import type { INestApplication } from '@nestjs/common';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { login, startApp } from './helpers';

/**
 * Granskning inför drift 2026-12-23: ekonomiska fall som inte täcktes tidigare.
 * Facit räknas för hand i testerna, aldrig med systemets egna funktioner.
 */
let app: INestApplication;
let stop: () => Promise<void>;
let agent: Awaited<ReturnType<typeof login>>;
let db: Client;
let companyA: string;
let propertyId: string;
let n = 0;

beforeAll(async () => {
  process.env.OUTBOX_DIR = mkdtempSync(join(tmpdir(), 'gr-eko-'));
  for (const k of ['BREVO_API_KEY', 'SMTP_HOST']) delete process.env[k];
  ({ app, stop } = await startApp('fastighet_test_granskning_eko'));
  db = new Client({ connectionString: process.env.DATABASE_URL });
  await db.connect();
  agent = await login(app);
  const me = await agent.get('/auth/me').expect(200);
  companyA = me.body.companies.find((c: { companyName: string }) => c.companyName === 'Fastighet AB Hemporten K').companyId;
  await agent.patch(`/companies/${companyA}`).send({ bankgiro: '5050-1055', vatNr: 'SE559000002201', invoiceEmail: 'hyror@qa.test' }).expect(200);
  await agent.post('/auth/switch-company').send({ companyId: companyA }).expect(200);
  propertyId = (await agent.post('/properties').send({ name: 'Granskning', designation: 'Malmö G 1', category: 'mixed' }).expect(201)).body.id;
});

afterAll(async () => {
  await db.end();
  await stop();
});

async function contract(rent: number, startDate: string, extra: Record<string, unknown> = {}, type = 'apartment', customer: Record<string, unknown> = {}) {
  n += 1;
  const objectId = (
    await agent.post('/objects').send({ propertyId, objectNr: `G${n}`, type, areaM2: 50, monthlyRent: rent, rentValidFrom: '2020-01-01', ...(type === 'commercial' ? { vatLiable: true } : {}) }).expect(201)
  ).body.id;
  const customerId = (await agent.post('/customers').send({ kind: 'person', name: `Kund Nr${n}`, email: `kund${n}@qa.test`, ...customer }).expect(201)).body.id;
  const k = await agent.post('/contracts').send({ type: type === 'commercial' ? 'commercial' : 'residential', customerId, startDate, objectIds: [objectId], ...extra });
  expect(k.status, JSON.stringify(k.body)).toBe(201);
  await agent.post(`/contracts/${k.body.id}/activate`).send({}).expect(201);
  const line = (await db.query('select id from contract_line where contract_id = $1', [k.body.id])).rows[0].id;
  return { id: k.body.id as string, customerId: customerId as string, objectId: objectId as string, line: line as string };
}

async function preview(customerId: string, body: Record<string, unknown>) {
  const r = await agent.post('/billing-runs').send({ invoiceDate: '2026-12-23', customerIds: [customerId], ...body });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return (await agent.get(`/billing-runs/${r.body.id}`).expect(200)).body;
}
async function bill(customerId: string, body: Record<string, unknown>) {
  const run = await preview(customerId, body);
  const a = await agent.post(`/billing-runs/${run.id}/approve`).send({ fingerprint: run.fingerprint, acknowledgeWarnings: true });
  expect(a.body.ok, JSON.stringify(a.body)).toBe(true);
  return run;
}
const drop = (id: string) => agent.delete(`/billing-runs/${id}`).expect(204);
const lines = (run: { invoices: { lines: { lineKind: string; netOre: number; description: string }[] }[] }) =>
  run.invoices.flatMap((i) => i.lines.map((l) => [l.lineKind, l.netOre]));

describe('retroaktiva justeringar över långa och överlappande perioder', () => {
  it('en samlad årsfaktura ger ingen falsk justering när året delvis ligger utanför 24 månader', async () => {
    const k = await contract(10000, '2025-01-01');
    await bill(k.customerId, { periodKind: 'year', periodMonth: '2025-01', invoiceMode: 'combined' });
    await bill(k.customerId, { periodKind: 'year', periodMonth: '2026-01', invoiceMode: 'combined' });
    // Februari 2027: bara februarihyran ska med. Inget har ändrats bakåt.
    const run = await preview(k.customerId, { periodMonth: '2027-02' });
    await drop(run.id);
    expect(lines(run)).toEqual([['regular', 1_000_000]]);
  });

  it('en höjning bakåt debiteras en gång när en samlad faktura omsluter en redan aviserad månad', async () => {
    const k = await contract(10000, '2027-01-01');
    await bill(k.customerId, { periodMonth: '2027-02' });
    // Samlad jan–mar: februari hoppas över, januari och mars tas med
    await bill(k.customerId, { periodKind: 'quarter', periodMonth: '2027-01', invoiceMode: 'combined' });
    const total = async () =>
      Number((await db.query(`select sum(l.net_ore)::bigint s from invoice_line l join invoice i on i.id = l.invoice_id where i.status = 'issued' and l.contract_id = $1`, [k.id])).rows[0].s);
    expect(await total()).toBe(3_000_000);
    const ch = await agent.post(`/contracts/${k.id}/lines/${k.line}/change`).send({ validFrom: '2027-02-01', amount: 10100 });
    expect(ch.status, JSON.stringify(ch.body)).toBeLessThan(300);
    await bill(k.customerId, { periodMonth: '2027-04' });
    // Facit: jan 10 000 + feb 10 100 + mar 10 100 + apr 10 100
    expect(await total()).toBe(1_000_000 + 3 * 1_010_000);
    await bill(k.customerId, { periodMonth: '2027-05' });
    expect(await total()).toBe(1_000_000 + 4 * 1_010_000);
  });
});

describe('kreditfaktura som skapas av en körning', () => {
  it('avslutat avtal med två betalda månader: inga negativa saldon, hela beloppet blir tillgodo', async () => {
    const k = await contract(9000, '2027-01-01');
    await bill(k.customerId, { periodMonth: '2027-01' });
    await bill(k.customerId, { periodMonth: '2027-02' });
    await bill(k.customerId, { periodMonth: '2027-03' });
    await agent.post('/payments').send({ customerId: k.customerId, amount: 27000, paymentDate: '2027-01-02' }).expect(201);
    // Rätta slutet till 31 januari: februari och mars ska tillbaka
    await db.query(`update contract set status = 'terminated', end_date = '2027-01-31' where id = $1`, [k.id]);
    await db.query(`update contract_line set valid_to = '2027-01-31' where contract_id = $1`, [k.id]);
    await db.query(`update contract_object set valid_to = '2027-01-31' where contract_id = $1`, [k.id]);
    const run = await bill(k.customerId, { periodMonth: '2027-04' });
    expect(run.invoices.map((i: { kind: string; totalOre: number }) => [i.kind, i.totalOre])).toEqual([['credit_note', -900_000], ['credit_note', -900_000]]);
    const bal = (await db.query('select b.balance_ore::bigint b from invoice_balance b join invoice i on i.id = b.invoice_id where i.customer_id = $1', [k.customerId])).rows.map((r) => Number(r.b));
    const free = Number((await db.query('select sum(unallocated_ore)::bigint s from payment_balance where customer_id = $1', [k.customerId])).rows[0].s);
    const net = bal.reduce((a, b) => a + b, 0) - free;
    expect(net).toBe(-1_800_000);
    expect(bal.filter((b) => b < 0)).toEqual([]);
    expect(free).toBe(1_800_000);
    // Avierna är redan helt krediterade och kan inte krediteras en gång till för hand
    for (const month of ['2027-02-01', '2027-03-01']) {
      const inv = (await db.query(`select id from invoice where customer_id = $1 and period_from = $2 and kind = 'rent_notice'`, [k.customerId, month])).rows[0].id;
      await agent.post(`/invoices/${inv}/credit`).send({ reason: 'igen' }).expect(409);
    }
    const again = await preview(k.customerId, { periodMonth: '2027-05' });
    await drop(again.id);
    expect(again.invoices).toEqual([]);
  });

  it('extra debitering tillsammans med en kreditering får en egen avi', async () => {
    const k = await contract(7777.77, '2027-01-01');
    await bill(k.customerId, { periodMonth: '2027-01' });
    await bill(k.customerId, { periodMonth: '2027-02' });
    await db.query(`update contract set status = 'terminated', end_date = '2027-01-31' where id = $1`, [k.id]);
    await db.query(`update contract_line set valid_to = '2027-01-31' where contract_id = $1`, [k.id]);
    await db.query(`update contract_object set valid_to = '2027-01-31' where contract_id = $1`, [k.id]);
    const ch = await agent.post(`/contracts/${k.id}/charges`).send({ description: 'Städning', article: 'other', amount: 500, billFrom: '2027-02-01' });
    expect(ch.status, JSON.stringify(ch.body)).toBe(201);
    const run = await bill(k.customerId, { periodMonth: '2027-03' });
    expect(run.invoices.map((i: { kind: string; totalOre: number }) => [i.kind, i.totalOre]).sort()).toEqual([['credit_note', -777_800], ['rent_notice', 50_000]]);
    // Februari är nu exakt noll, avrundningen inräknad
    const feb = (await db.query(`select b.balance_ore::bigint b from invoice_balance b join invoice i on i.id = b.invoice_id where i.customer_id = $1 and i.period_from = '2027-02-01'`, [k.customerId])).rows[0].b;
    expect(Number(feb)).toBe(0);
  });
});

describe('kreditering i delar', () => {
  it('delkrediteringar som tillsammans tar hela fakturan ger saldo exakt noll', async () => {
    const c = (await agent.post('/customers').send({ kind: 'organization', name: 'Delkredit AB', nationalId: '5590000047', email: 'd@qa.test' })).body.id
      ?? (await agent.post('/customers').send({ kind: 'person', name: 'Delkredit Person', email: 'd@qa.test' }).expect(201)).body.id;
    const bad: string[] = [];
    let seed = 7;
    const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
    for (let i = 0; i < 25; i++) {
      const price = Math.round(rnd() * 100000 + 100) / 100;
      const inv = await agent.post('/invoices').send({ customerId: c, lines: [{ description: 'x', unitPrice: price, vatRateBp: 2500 }] });
      const issued = await agent.post(`/invoices/${inv.body.id}/issue`).send({});
      expect(issued.status, JSON.stringify(issued.body)).toBe(201);
      const line = issued.body.lines[0].id;
      await agent.post(`/invoices/${inv.body.id}/credit`).send({ reason: 'del', lines: [{ lineId: line, amount: Math.round(price * 33) / 100 }] }).expect(201);
      await agent.post(`/invoices/${inv.body.id}/credit`).send({ reason: 'del', lines: [{ lineId: line, amount: Math.round(price * 21) / 100 }] }).expect(201);
      await agent.post(`/invoices/${inv.body.id}/credit`).send({ reason: 'resten' }).expect(201);
      const d = (await agent.get(`/invoices/${inv.body.id}`)).body;
      const vat = Number((await db.query(`select sum(vat_ore)::bigint v from invoice where id = $1 or credits_invoice_id = $1`, [inv.body.id])).rows[0].v);
      if (d.balanceOre !== 0 || vat !== 0) bad.push(`${price}: saldo ${d.balanceOre} öre, kvarvarande moms ${vat} öre`);
    }
    expect(bad).toEqual([]);
  });
});
