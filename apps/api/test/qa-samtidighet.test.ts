import type { INestApplication } from '@nestjs/common';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildBgMax } from '../src/payments/bgmax';
import { login, startApp } from './helpers';

/**
 * QA fas 8: samtidighet. Samma operation skickas många gånger exakt samtidigt, och sedan
 * kontrolleras databasens slutliga tillstånd, inte bara svaren.
 */

let app: INestApplication;
let stop: () => Promise<void>;
let agent: Awaited<ReturnType<typeof login>>;
let db: Client;
let companyA: string;
const id: Record<string, string> = {};

const together = <T>(n: number, fn: (i: number) => Promise<T>) => Promise.all(Array.from({ length: n }, (_, i) => fn(i)));
const statuses = (rs: { status: number }[]) => rs.map((r) => r.status).sort();

beforeAll(async () => {
  process.env.OUTBOX_DIR = mkdtempSync(join(tmpdir(), 'qa-race-'));
  for (const k of ['BREVO_API_KEY', 'SMTP_HOST']) delete process.env[k];
  ({ app, stop } = await startApp('fastighet_test_qa_race'));
  db = new Client({ connectionString: process.env.DATABASE_URL });
  await db.connect();
  agent = await login(app);
  const me = await agent.get('/auth/me').expect(200);
  companyA = me.body.companies.find((c: { companyName: string }) => c.companyName === 'Fastighet AB Hemporten K').companyId;
  await agent.patch(`/companies/${companyA}`).send({ bankgiro: '5050-1055', invoiceEmail: 'hyror@qa.test' }).expect(200);
  await agent.post('/auth/switch-company').send({ companyId: companyA }).expect(200);
  id.prop = (await agent.post('/properties').send({ name: 'QA Racet', designation: 'Eslöv QA 2', category: 'residential' }).expect(201)).body.id;
  for (const nr of ['R1', 'R2', 'R3']) {
    id[nr] = (await agent.post('/objects').send({ propertyId: id.prop, rentValidFrom: '2024-01-01', objectNr: nr, type: 'apartment', areaM2: 50, monthlyRent: 10000 }).expect(201)).body.id;
  }
  id.cust = (await agent.post('/customers').send({ kind: 'person', name: 'Rita Racesson', email: 'rita@qa.test' }).expect(201)).body.id;
  id.cust2 = (await agent.post('/customers').send({ kind: 'person', name: 'Rolf Racesson', email: 'rolf@qa.test' }).expect(201)).body.id;
  id.contract = (await agent.post('/contracts').send({ type: 'residential', customerId: id.cust, startDate: '2026-12-01', objectIds: [id.R1] }).expect(201)).body.id;
  await agent.post(`/contracts/${id.contract}/activate`).send({}).expect(201);
});

afterAll(async () => {
  await db.end();
  await stop();
});

describe('avisering', () => {
  it('fem samtidiga aviseringskörningar för samma period ger en körning', async () => {
    const rs = await together(5, () => agent.post('/billing-runs').send({ periodMonth: '2027-01', invoiceDate: '2026-12-10' }));
    expect(rs.filter((r) => r.status === 201)).toHaveLength(1);
    const { rows } = await db.query(`select count(*)::int n from billing_run where company_id = $1`, [companyA]);
    expect(rows[0].n).toBe(1);
    id.run = rs.find((r) => r.status === 201)!.body.id;
  });

  it('fem samtidiga godkännanden ger en faktura per avtal och period, med unika nummer', async () => {
    const run = await agent.get(`/billing-runs/${id.run}`).expect(200);
    const rs = await together(5, () => agent.post(`/billing-runs/${id.run}/approve`).send({ fingerprint: run.body.fingerprint, acknowledgeWarnings: true }));
    expect(rs.every((r) => r.status < 500)).toBe(true);
    const { rows } = await db.query(
      `select count(*)::int n, count(distinct invoice_nr)::int nrs, count(distinct ocr)::int ocrs from invoice where company_id = $1 and status = 'issued'`,
      [companyA],
    );
    expect(rows[0]).toEqual({ n: 1, nrs: 1, ocrs: 1 });
    // Samma period kan inte aviseras igen
    const again = await agent.post('/billing-runs').send({ periodMonth: '2027-01', invoiceDate: '2026-12-10' });
    if (again.status === 201) {
      const d = await agent.get(`/billing-runs/${again.body.id}`).expect(200);
      expect(d.body.invoices).toHaveLength(0);
      await agent.delete(`/billing-runs/${again.body.id}`);
    }
  });
});

describe('betalningar och bankfiler', () => {
  it('samma bankfil uppladdad fem gånger samtidigt sparas en gång och bokas en gång', async () => {
    const inv = (await db.query(`select ocr, total_ore from invoice where company_id = $1 and status = 'issued'`, [companyA])).rows[0];
    const text = buildBgMax({ bankgiro: '5050-1055', date: '2026-12-28', payments: [{ reference: inv.ocr, amountOre: Number(inv.total_ore), name: 'Rita Racesson', serial: '000000000777' }] });
    const ups = await together(5, () => agent.post('/bank-files').attach('file', Buffer.from(text, 'latin1'), 'qa.txt'));
    expect(ups.every((r) => r.status < 500)).toBe(true);
    const files = (await db.query(`select id from bank_file where company_id = $1`, [companyA])).rows;
    expect(files).toHaveLength(1);
    const books = await together(5, () => agent.post(`/bank-files/${files[0].id}/book`));
    expect(books.every((r) => r.status < 500)).toBe(true);
    const pay = await db.query(`select count(*)::int n, coalesce(sum(amount_ore),0)::bigint s from payment where company_id = $1`, [companyA]);
    expect(pay.rows[0].n).toBe(1);
    const bal = await db.query(`select sum(balance_ore)::bigint b from invoice_balance where company_id = $1`, [companyA]);
    expect(Number(bal.rows[0].b)).toBe(0);
  });

  it('samtidiga återbetalningar av samma överskott betalar högst tillbaka överskottet (10 försök)', async () => {
    const results: string[] = [];
    for (let round = 0; round < 10; round++) {
      const p = await agent.post('/payments').send({ customerId: id.cust2, amount: 1000, paymentDate: '2026-12-28', method: 'cash', reference: `Kvitto ${round}` }).expect(201);
      const rs = await together(3, () => agent.post(`/payments/${p.body.id}/refunds`).send({ amount: 1000, refundDate: '2026-12-29' }));
      const { rows } = await db.query(`select coalesce(sum(amount_ore),0)::bigint s from payment_refund where payment_id = $1`, [p.body.id]);
      results.push(`${statuses(rs).join(',')} => ${Number(rows[0].s) / 100} kr`);
    }
    console.log('ÅTERBETALNING', results);
    for (const r of results) {
      expect(r).not.toMatch(/500/);
      expect(Number(r.split('=> ')[1].split(' ')[0])).toBeLessThanOrEqual(1000);
    }
  });
});

describe('avtal och objekt', () => {
  it('två avtal på samma objekt och tid kan inte båda aktiveras samtidigt', async () => {
    const a = (await agent.post('/contracts').send({ type: 'residential', customerId: id.cust, startDate: '2027-02-01', objectIds: [id.R2] }).expect(201)).body.id;
    const b = (await agent.post('/contracts').send({ type: 'residential', customerId: id.cust2, startDate: '2027-02-01', objectIds: [id.R2] })).body.id;
    if (!b) return; // redan stoppat när utkastet skapades
    const rs = await Promise.all([agent.post(`/contracts/${a}/activate`).send({}), agent.post(`/contracts/${b}/activate`).send({})]);
    expect(rs.every((r) => r.status < 500)).toBe(true);
    const { rows } = await db.query(
      `select count(*)::int n from contract c join contract_object co on co.contract_id = c.id
       where co.object_id = $1 and c.status in ('active','upcoming')`,
      [id.R2],
    );
    expect(rows[0].n).toBe(1);
  });
});

describe('nycklar', () => {
  it('sista lediga nyckeln kan bara lämnas ut en gång även vid fem samtidiga försök', async () => {
    const k = await agent.post('/keys/items').send({ propertyId: id.prop, keyNr: 'QA1', kind: 'key', totalCount: 1 }).expect(201);
    const rs = await together(5, () =>
      agent.post('/keys/receipts').send({ recipientKind: 'other', recipientName: 'Hantverkare QA', propertyId: id.prop, handedOutOn: '2026-12-01', lines: [{ keyId: k.body.id, count: 1 }] }),
    );
    expect(rs.every((r) => r.status < 500)).toBe(true);
    expect(rs.filter((r) => r.status === 201)).toHaveLength(1);
    const { rows } = await db.query(`select coalesce(sum(count),0)::int n from key_receipt_line where key_id = $1`, [k.body.id]);
    expect(rows[0].n).toBe(1);
  });
});

describe('bokföring', () => {
  it('fem samtidiga SIE-exporter av samma period ger en export utan överlappande händelser', async () => {
    const rs = await together(5, () => agent.post('/accounting/sie/exports').send({ from: '2026-12-01', to: '2026-12-31' }));
    expect(rs.every((r) => r.status < 500)).toBe(true);
    expect(statuses(rs).filter((s) => s === 201).length).toBeGreaterThanOrEqual(1);
    const { rows } = await db.query(`select count(*)::int n from sie_export where company_id = $1`, [companyA]);
    // Fler exporter är bara ok om de inte innehåller samma händelser två gånger.
    const dup = await db.query(
      `select count(*)::int n from (select source_key from sie_export_item where company_id = $1 and not correction
        group by source_key having count(*) > 1) x`,
      [companyA],
    );
    const items = await db.query(`select count(*)::int n from sie_export_item where company_id = $1`, [companyA]);
    expect(items.rows[0].n).toBeGreaterThan(0);
    expect(rows[0].n).toBeGreaterThanOrEqual(1);
    expect(dup.rows[0].n).toBe(0);
  });
});
