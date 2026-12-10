import type { INestApplication } from '@nestjs/common';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { halfYearStart, missingReferenceFrom, referenceCoveredUntil } from '../src/collection/late-interest';
import { today } from '../src/common/money';
import { login, startApp } from './helpers';

/**
 * A3 Bokföring och ränta (SECURITY_REVIEW 9, 10 och 23):
 *  - fördelning vid betalningen sparas på raden i stället för tvåminutersregeln,
 *  - SIE-export kan markeras som inläst i Hogia och går då inte att ångra,
 *  - ingen ränta efter ett halvårsskifte där referensräntan saknas,
 *  - påminnelseavgift bara när bolaget markerat den som avtalad.
 */
let app: INestApplication;
let stop: () => Promise<void>;
let agent: Awaited<ReturnType<typeof login>>;
let db: Client;
let companyA: string;
const inv: Record<string, { id: string; totalOre: number; customerId: string; dueDate: string }> = {};
const cust: Record<string, string> = {};

beforeAll(async () => {
  process.env.OUTBOX_DIR = mkdtempSync(join(tmpdir(), 'qa-a3-'));
  for (const k of ['BREVO_API_KEY', 'SMTP_HOST']) delete process.env[k];
  ({ app, stop } = await startApp('fastighet_test_qa_a3'));
  db = new Client({ connectionString: process.env.DATABASE_URL });
  await db.connect();
  agent = await login(app);
  const me = await agent.get('/auth/me').expect(200);
  companyA = (me.body.companies as { companyId: string; companyName: string }[]).find((c) => c.companyName === 'Fastighet AB Hemporten K')!.companyId;
  await agent.patch(`/companies/${companyA}`).send({ bankgiro: '5050-1055', invoiceEmail: 'hyror@qa-a3.test', lateInterestFrom: '2026-01-01', lateInterestMin: 0 }).expect(200);
  await agent.post('/auth/switch-company').send({ companyId: companyA }).expect(200);
  const p = await agent.post('/properties').send({ name: 'QA A3', designation: 'Eslöv A3 1', category: 'residential' }).expect(201);
  for (const [i, name] of ['Alva Direkt', 'Bertil Senare', 'Cecilia Ränta'].entries()) {
    const o = await agent
      .post('/objects')
      .send({ propertyId: p.body.id, rentValidFrom: '2024-01-01', objectNr: `A3-${i + 1}`, type: 'apartment', areaM2: 50, monthlyRent: 8000 })
      .expect(201);
    const c = await agent.post('/customers').send({ kind: 'person', name, email: `a3-${i}@qa-a3.test` }).expect(201);
    cust[name] = c.body.id;
    const k = await agent.post('/contracts').send({ type: 'residential', customerId: c.body.id, startDate: '2026-12-01', objectIds: [o.body.id] }).expect(201);
    await agent.post(`/contracts/${k.body.id}/activate`).send({}).expect(201);
  }
  const run = await agent.post('/billing-runs').send({ periodMonth: '2027-01', invoiceDate: '2026-12-10' }).expect(201);
  const d = await agent.get(`/billing-runs/${run.body.id}`).expect(200);
  await agent.post(`/billing-runs/${run.body.id}/approve`).send({ fingerprint: d.body.fingerprint, acknowledgeWarnings: true }).expect(201);
  const list = (await agent.get('/invoices').expect(200)).body as { id: string; totalOre: number; customerId: string; customerName: string; dueDate: string; companyId: string }[];
  for (const i of list.filter((x) => x.companyId === companyA)) inv[i.customerName] = i;
});

afterAll(async () => {
  await db.end();
  await stop();
});

describe('fördelning vid betalningen i stället för tvåminutersregeln (SECURITY_REVIEW 23)', () => {
  it('fördelning i samma anrop räknas till betalningen, fördelning för hand direkt efteråt blir en egen händelse', async () => {
    const a = inv['Alva Direkt'];
    const direct = await agent.post('/payments').send({ customerId: a.customerId, amount: a.totalOre / 100, paymentDate: '2026-12-20', method: 'swish' }).expect(201);
    const b = inv['Bertil Senare'];
    const later = await agent
      .post('/payments')
      .send({ customerId: b.customerId, amount: b.totalOre / 100, paymentDate: '2026-12-20', method: 'swish', allocate: false })
      .expect(201);
    // Fördelas för hand inom samma minut: förut räknades det till betalningen (inom 2 minuter)
    await agent.post(`/payments/${later.body.id}/allocate`).send({ invoiceId: b.id }).expect(201);

    const rows = (
      await db.query(`select payment_id, at_payment from payment_allocation where payment_id = any($1) order by payment_id`, [[direct.body.id, later.body.id]])
    ).rows as { payment_id: string; at_payment: boolean }[];
    expect(rows.find((r) => r.payment_id === direct.body.id)?.at_payment).toBe(true);
    expect(rows.find((r) => r.payment_id === later.body.id)?.at_payment).toBe(false);

    const preview = (await agent.get('/accounting/sie/preview?from=2026-12-01&to=2026-12-31').expect(200)).body;
    const events = JSON.stringify(preview);
    // Bertils betalning bokas som förskott (2420) och fördelningen som en egen händelse mot kundfordran
    expect(events).toContain('Förskott fördelat på faktura');
    expect(events).toContain('Bertil Senare');
  });

  it('databasen sätter at_payment själv, även när koden inte anger något', async () => {
    const c = inv['Cecilia Ränta'];
    await db.query('begin');
    try {
      const p = (
        await db.query(`insert into payment (company_id, customer_id, amount_ore, payment_date, method) values ($1, $2, 100, '2026-12-21', 'cash') returning id`, [
          companyA,
          c.customerId,
        ])
      ).rows[0];
      const a = (
        await db.query(`insert into payment_allocation (company_id, payment_id, invoice_id, amount_ore, at_payment) values ($1, $2, $3, 100, false) returning at_payment`, [
          companyA,
          p.id,
          c.id,
        ])
      ).rows[0];
      expect(a.at_payment).toBe(true);
    } finally {
      await db.query('rollback');
    }
  });
});

describe('SIE-export markerad som inläst i Hogia (SECURITY_REVIEW 9)', () => {
  it('en export som inte är markerad kan fortfarande ångras', async () => {
    const e = (await agent.post('/accounting/sie/exports').send({ from: '2026-12-01', to: '2026-12-31' }).expect(201)).body;
    await agent.delete(`/accounting/sie/exports/${e.id}`).expect(204);
  });

  it('nedladdning noteras, inläst export kan inte ångras och markeringen kan inte tas bort', async () => {
    const e = (await agent.post('/accounting/sie/exports').send({ from: '2026-12-01', to: '2026-12-31' }).expect(201)).body;
    let list = (await agent.get('/accounting/sie/exports').expect(200)).body;
    expect(list.find((x: { id: string }) => x.id === e.id)).toMatchObject({ downloadedAt: null, importedAt: null, latest: true });

    await agent.get(`/accounting/sie/exports/${e.id}/file`).expect(200);
    list = (await agent.get('/accounting/sie/exports').expect(200)).body;
    expect(list.find((x: { id: string }) => x.id === e.id).downloadedAt).not.toBeNull();

    const marked = await agent.post(`/accounting/sie/exports/${e.id}/imported`).expect(201);
    expect(marked.body.importedAt).not.toBeNull();
    expect(marked.body.importedBy).toBeTruthy();

    const undo = await agent.delete(`/accounting/sie/exports/${e.id}`).expect(409);
    expect(undo.body.message).toContain('inläst');

    // Databasen stoppar också, även förbi API:et
    await expect(db.query(`delete from sie_export where id = $1`, [e.id])).rejects.toThrow('kan inte ångras');
    await expect(db.query(`update sie_export set imported_at = null where id = $1`, [e.id])).rejects.toThrow('kan inte ändras');
  });
});

describe('referensräntan saknas för halvåret (SECURITY_REVIEW 10)', () => {
  it('räknar halvår rätt', () => {
    const refs = [{ validFrom: '2026-01-01' }, { validFrom: '2026-07-01' }];
    expect(referenceCoveredUntil(refs)).toBe('2026-12-31');
    expect(referenceCoveredUntil([{ validFrom: '2027-01-01' }])).toBe('2027-06-30');
    expect(referenceCoveredUntil([])).toBeNull();
    expect(halfYearStart('2027-03-15')).toBe('2027-01-01');
    expect(halfYearStart('2027-07-01')).toBe('2027-07-01');
    expect(missingReferenceFrom('2026-12-31', refs)).toBeNull();
    expect(missingReferenceFrom('2027-01-01', refs)).toBe('2027-01-01');
    expect(missingReferenceFrom('2027-03-01', [])).toBe('2027-01-01');
  });

  it('räntan stoppas vid halvårsskiftet, varning visas och räntan räknas vidare när referensräntan läggs in', async () => {
    const c = inv['Cecilia Ränta'];
    // Migrering 0016 har referensräntor till och med andra halvåret 2026, inget för 2027.
    await db.query(`delete from reference_rate where valid_from >= '2027-01-01'`);
    const s = (await agent.get('/late-interest/suggestion?date=2027-02-15').expect(200)).body;
    expect(s.referenceMissingFrom).toBe('2027-01-01');
    expect(s.currentRate).toBeNull();
    const cand = s.candidates.find((x: { invoiceId: string }) => x.invoiceId === c.id);
    // Avin förföll 2026-12-30: bara 31 december 2026 har känd ränta
    expect(cand).toMatchObject({ toDate: '2026-12-31', rateMissingFrom: '2027-01-01', days: 1 });

    await agent.put('/reference-rates').send({ validFrom: '2027-01-01', rate: 2 }).expect(200);
    const after = (await agent.get('/late-interest/suggestion?date=2027-02-15').expect(200)).body;
    expect(after.referenceMissingFrom).toBeNull();
    expect(after.currentRate).toBe('10 %');
    expect(after.candidates.find((x: { invoiceId: string }) => x.invoiceId === c.id)).toMatchObject({ toDate: '2027-02-15', rateMissingFrom: null });
  });

  it('startsidan varnar när referensräntan för dagens halvår saknas', async () => {
    // Testet ska fungera vilket datum det än körs: dagens halvår får en (påhittad) ränta först
    const half = halfYearStart(today());
    await agent.put('/reference-rates').send({ validFrom: half, rate: 2 }).expect(200);
    const ok = (await agent.get('/dashboard').expect(200)).body;
    expect(ok.extras.find((e: { key: string }) => e.key === 'reference-rate')).toBeUndefined();
    const saved = (await db.query(`select valid_from::text, rate_bp from reference_rate where valid_from >= $1 order by valid_from`, [half])).rows;
    await db.query(`delete from reference_rate where valid_from >= $1`, [half]);
    try {
      const dash = (await agent.get('/dashboard').expect(200)).body;
      expect(dash.extras.find((e: { key: string }) => e.key === 'reference-rate')).toMatchObject({ label: 'Referensränta saknas', href: '/inkasso', tone: 'warn' });
    } finally {
      for (const r of saved) await db.query(`insert into reference_rate (valid_from, rate_bp) values ($1, $2)`, [r.valid_from, r.rate_bp]);
    }
  });

  it('fast ränta påverkas inte av referensräntan', async () => {
    await db.query(`delete from reference_rate where valid_from >= '2027-01-01'`);
    await agent.patch(`/companies/${companyA}`).send({ lateInterestReference: false, lateInterestRate: 10 }).expect(200);
    const s = (await agent.get('/late-interest/suggestion?date=2027-02-15').expect(200)).body;
    expect(s.referenceMissingFrom).toBeNull();
    expect(s.candidates.find((x: { invoiceId: string }) => x.invoiceId === inv['Cecilia Ränta'].id).toDate).toBe('2027-02-15');
    await agent.patch(`/companies/${companyA}`).send({ lateInterestReference: true }).expect(200);
    await agent.put('/reference-rates').send({ validFrom: '2027-01-01', rate: 2 }).expect(200);
  });
});

describe('påminnelseavgift bara när den är avtalad (SECURITY_REVIEW 10)', () => {
  it('utan markering blir avgiften 0, med markering 60 kr', async () => {
    const c = inv['Cecilia Ränta'];
    // Bolag som skapas efter migrering 0041 börjar utan markering
    expect((await agent.get(`/companies/${companyA}`).expect(200)).body.reminderFeeAgreed).toBe(false);
    let s = (await agent.get('/reminders/suggestion?date=2027-01-10').expect(200)).body;
    expect(s.settings).toMatchObject({ feeOre: 0, feeAgreed: false, configuredFeeOre: 6000 });
    expect(s.candidates.find((x: { invoiceId: string }) => x.invoiceId === c.id)).toMatchObject({ action: 'remind', feeOre: 0 });

    await agent.patch(`/companies/${companyA}`).send({ reminderFeeAgreed: true }).expect(200);
    s = (await agent.get('/reminders/suggestion?date=2027-01-10').expect(200)).body;
    expect(s.settings).toMatchObject({ feeOre: 6000, feeAgreed: true });
    expect(s.candidates.find((x: { invoiceId: string }) => x.invoiceId === c.id)).toMatchObject({ feeOre: 6000 });
  });
});
