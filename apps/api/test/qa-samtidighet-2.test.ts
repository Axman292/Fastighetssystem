import type { INestApplication } from '@nestjs/common';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { login, startApp } from './helpers';

/**
 * QA fas 8, del 2: samtidighet i leverantörsfakturor, hyresjusteringar och kreditering mot
 * betalning. Svaren ska aldrig vara 500 och databasens slutläge ska vara rätt.
 */

let app: INestApplication;
let stop: () => Promise<void>;
let agent: Awaited<ReturnType<typeof login>>;
let db: Client;
let companyA: string;
const id: Record<string, string> = {};

const together = <T>(n: number, fn: (i: number) => Promise<T>) => Promise.all(Array.from({ length: n }, (_, i) => fn(i)));
const codes = (rs: { status: number }[]) => rs.map((r) => r.status);

beforeAll(async () => {
  process.env.OUTBOX_DIR = mkdtempSync(join(tmpdir(), 'qa-race2-'));
  for (const k of ['BREVO_API_KEY', 'SMTP_HOST']) delete process.env[k];
  ({ app, stop } = await startApp('fastighet_test_qa_race2'));
  db = new Client({ connectionString: process.env.DATABASE_URL });
  await db.connect();
  agent = await login(app);
  const me = await agent.get('/auth/me').expect(200);
  companyA = me.body.companies.find((c: { companyName: string }) => c.companyName === 'Fastighet AB Hemporten K').companyId;
  await agent.patch(`/companies/${companyA}`).send({ bankgiro: '5050-1055', invoiceEmail: 'hyror@qa.test' }).expect(200);
  await agent.post('/auth/switch-company').send({ companyId: companyA }).expect(200);
  id.prop = (await agent.post('/properties').send({ name: 'QA Race 2', designation: 'Eslöv QA 9', category: 'residential' }).expect(201)).body.id;
  for (const nr of ['S1', 'S2', 'S3']) {
    id[nr] = (await agent.post('/objects').send({ propertyId: id.prop, rentValidFrom: '2024-01-01', objectNr: nr, type: 'apartment', areaM2: 55, monthlyRent: 8000 }).expect(201)).body.id;
  }
  id.cust = (await agent.post('/customers').send({ kind: 'person', name: 'Sara Samtidig', email: 'sara@qa.test' }).expect(201)).body.id;
  id.k = (await agent.post('/contracts').send({ type: 'residential', customerId: id.cust, startDate: '2026-12-01', objectIds: [id.S1] }).expect(201)).body.id;
  await agent.post(`/contracts/${id.k}/activate`).send({}).expect(201);
  id.supplier = (await agent.post('/suppliers').send({ name: 'QA Samtidig Bygg AB', paymentTermsDays: 30, defaultAccount: '5170' }).expect(201)).body.id;
});

afterAll(async () => {
  await db.end();
  await stop();
});

describe('leverantörsfakturor', () => {
  it('samma fakturanummer registrerat fem gånger samtidigt sparas en gång', async () => {
    const body = { supplierId: id.supplier, invoiceNr: 'QA-R-1', invoiceDate: '2027-01-10', net: 8000, vat: 2000, lines: [{ accountNumber: '5170', propertyId: id.prop, net: 8000, vat: 2000 }] };
    const rs = await together(5, () => agent.post('/supplier-invoices').send(body));
    expect(codes(rs).every((c) => c < 500), JSON.stringify(codes(rs))).toBe(true);
    expect(rs.filter((r) => r.status === 201)).toHaveLength(1);
    const n = (await db.query(`select count(*)::int n from supplier_invoice where invoice_nr = 'QA-R-1'`)).rows[0].n;
    expect(n).toBe(1);
    id.si = rs.find((r) => r.status === 201)!.body.id;
  });

  it('fem samtidiga attester ger en attest och en händelse', async () => {
    const rs = await together(5, () => agent.post(`/supplier-invoices/${id.si}/approve`));
    expect(codes(rs).every((c) => c < 500), JSON.stringify(codes(rs))).toBe(true);
    const ev = (await db.query(`select count(*)::int n from supplier_invoice_event where supplier_invoice_id = $1 and event = 'approved'`, [id.si])).rows[0].n;
    expect(ev).toBe(1);
  });

  it('fem samtidiga slutbetalningar betalar fakturan exakt en gång', async () => {
    const rs = await together(5, () => agent.post(`/supplier-invoices/${id.si}/payments`).send({ paidDate: '2027-02-01' }));
    expect(codes(rs).every((c) => c < 500), JSON.stringify(codes(rs))).toBe(true);
    const paid = (await db.query(`select coalesce(sum(amount_ore),0)::bigint s from supplier_invoice_payment where supplier_invoice_id = $1`, [id.si])).rows[0].s;
    expect(Number(paid)).toBe(1_000_000);
    expect(rs.filter((r) => r.status === 201)).toHaveLength(1);
  });
});

describe('kundfaktura', () => {
  it('kreditering och betalning samtidigt ger aldrig negativt saldo eller överbetalning', async () => {
    const run = await agent.post('/billing-runs').send({ periodMonth: '2027-01', invoiceDate: '2026-12-10' }).expect(201);
    const d = (await agent.get(`/billing-runs/${run.body.id}`).expect(200)).body;
    await agent.post(`/billing-runs/${run.body.id}/approve`).send({ fingerprint: d.fingerprint, acknowledgeWarnings: true }).expect(201);
    const inv = (await db.query(`select id, total_ore::float t from invoice where contract_id = $1 and status = 'issued'`, [id.k])).rows[0];
    for (let round = 0; round < 3; round++) {
      const rs = await Promise.all([
        agent.post(`/invoices/${inv.id}/payments`).send({ amount: 3000, paymentDate: '2027-01-02' }),
        agent.post(`/invoices/${inv.id}/credit`).send({ reason: `QA race ${round}`, lines: undefined }),
        agent.post(`/invoices/${inv.id}/payments`).send({ amount: 3000, paymentDate: '2027-01-02' }),
      ]);
      expect(codes(rs).every((c) => c < 500), JSON.stringify(rs.map((r) => [r.status, r.body?.message]))).toBe(true);
    }
    const neg = (await db.query(`select invoice_id, balance_ore from invoice_balance where balance_ore < 0`)).rows;
    expect(neg).toEqual([]);
    const t = (
      await db.query(
        `select (select coalesce(sum(amount_ore),0) from payment where customer_id = $1)::bigint betalt,
                (select coalesce(sum(a.amount_ore),0) from payment_allocation a join payment p on p.id = a.payment_id where p.customer_id = $1)::bigint fordelat,
                (select coalesce(sum(unallocated_ore),0) from payment_balance where customer_id = $1)::bigint ej`,
        [id.cust],
      )
    ).rows[0];
    expect(Number(t.betalt)).toBe(Number(t.fordelat) + Number(t.ej));
    // Krediterat aldrig mer än fakturan
    const cred = (await db.query(`select coalesce(-sum(total_ore),0)::float c from invoice where credits_invoice_id = $1 and status = 'issued'`, [inv.id])).rows[0].c;
    expect(cred).toBeLessThanOrEqual(inv.t);
  });
});

describe('hyresjustering', () => {
  it('samma justering startad tre gånger samtidigt höjer hyran en gång', async () => {
    const body = { effectiveDate: '2027-04-01', method: 'percent', percent: 3, rounding: 'krona', propertyIds: [id.prop], objectTypes: ['apartment'], name: 'QA race', reason: 'QA' };
    const rs = await together(3, () => agent.post('/rent-adjustments').send(body));
    expect(codes(rs).every((c) => c < 500), JSON.stringify(rs.map((r) => [r.status, r.body?.message]))).toBe(true);
    const lines = (
      await db.query(
        `select l.valid_from::text f, l.amount_ore::bigint a from contract_line l where l.contract_id = $1 and l.valid_from >= '2027-04-01' order by l.valid_from`,
        [id.k],
      )
    ).rows;
    expect(lines.map((l) => [l.f, Number(l.a)])).toEqual([['2027-04-01', 824_000]]);
    const prices = (await db.query(`select count(*)::int n from rental_object_price where object_id = $1 and valid_from = '2027-04-01'`, [id.S2])).rows[0].n;
    expect(prices).toBe(1);
  });
});
