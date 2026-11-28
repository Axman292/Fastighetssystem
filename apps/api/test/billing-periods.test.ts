import type { INestApplication } from '@nestjs/common';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { monthsIn, periodLabel, runPeriod } from '../src/billing/billing-rules';
import { login, startApp } from './helpers';

/**
 * Avisering av flera månader: en körning för ett kvartal, halvår, år eller
 * en egen period, med en avi per månad eller en samlad faktura, urval av
 * hyresgäster, egna betalningsvillkor och automatiskt utskick.
 */

describe('perioder utan databas', () => {
  it('räknar ut kvartal, halvår, år och egen period', () => {
    expect(runPeriod('quarter', '2027-02-01')).toEqual({ from: '2027-01-01', to: '2027-03-31' });
    expect(runPeriod('quarter', '2027-11-01')).toEqual({ from: '2027-10-01', to: '2027-12-31' });
    expect(runPeriod('half_year', '2027-08-01')).toEqual({ from: '2027-07-01', to: '2027-12-31' });
    expect(runPeriod('year', '2027-05-01')).toEqual({ from: '2027-01-01', to: '2027-12-31' });
    expect(runPeriod('custom', '2027-11-01', '2028-02-01')).toEqual({ from: '2027-11-01', to: '2028-02-29' });
    expect(runPeriod('month', '2027-02-01')).toEqual({ from: '2027-02-01', to: '2027-02-28' });
    expect(monthsIn({ from: '2027-01-01', to: '2027-03-31' }).map((p) => p.from)).toEqual(['2027-01-01', '2027-02-01', '2027-03-01']);
  });

  it('ger läsbara namn på perioderna', () => {
    expect(periodLabel({ from: '2027-01-01', to: '2027-03-31' })).toBe('kvartal 1 2027');
    expect(periodLabel({ from: '2027-07-01', to: '2027-12-31' })).toBe('halvår 2 2027');
    expect(periodLabel({ from: '2027-01-01', to: '2027-12-31' })).toBe('helår 2027');
    expect(periodLabel({ from: '2027-02-01', to: '2027-05-31' })).toBe('februari–maj 2027');
    expect(periodLabel({ from: '2027-11-01', to: '2028-02-29' })).toBe('november 2027 – februari 2028');
    expect(periodLabel({ from: '2027-01-15', to: '2027-01-31' })).toBe('2027-01-15 – 2027-01-31');
  });
});

let app: INestApplication;
let stop: () => Promise<void>;
let agent: Awaited<ReturnType<typeof login>>;
const id: Record<string, string> = {};

interface Inv {
  id: string;
  contractId: string;
  customerId: string;
  periodFrom: string;
  periodTo: string;
  dueDate: string;
  netOre: number;
  totalOre: number;
  lines: { description: string; periodFrom: string; periodTo: string; netOre: number }[];
}

beforeAll(async () => {
  process.env.OUTBOX_DIR = mkdtempSync(join(tmpdir(), 'utkorg-'));
  delete process.env.SMTP_HOST;
  ({ app, stop } = await startApp('fastighet_test_perioder'));
  agent = await login(app);
  const me = await agent.get('/auth/me').expect(200);
  const company = me.body.companies.find((c: { companyName: string }) => c.companyName === 'Fastighet AB Hemporten K').companyId;
  await agent.patch(`/companies/${company}`).send({ bankgiro: '5050-1055', vatNr: 'SE559000002201', invoiceEmail: 'hyror@example.se' }).expect(200);
  await agent.post('/auth/switch-company').send({ companyId: company }).expect(200);

  const p = await agent.post('/properties').send({ name: 'Kvarnen', designation: 'Malmö Kvarnen 4', category: 'mixed' }).expect(201);
  const apt = await agent.post('/objects').send({ propertyId: p.body.id, rentValidFrom: '2024-01-01', objectNr: '1001', type: 'apartment', areaM2: 64, rooms: 2, monthlyRent: 10000 }).expect(201);
  const shop = await agent
    .post('/objects')
    .send({ propertyId: p.body.id, rentValidFrom: '2024-01-01', objectNr: 'L01', type: 'commercial', areaM2: 180, monthlyRent: 20000, vatLiable: true })
    .expect(201);
  const person = await agent
    .post('/customers')
    .send({ kind: 'person', name: 'Tolvan Tolvansson', nationalId: '191212121212', email: 'tolvan@example.se', addressLine: 'Kvarngatan 4', postalCode: '211 11', city: 'Malmö' })
    .expect(201);
  const org = await agent
    .post('/customers')
    .send({ kind: 'organization', name: 'Bageriet AB', nationalId: '5590000039', email: 'bageriet@example.se', addressLine: 'Box 1', postalCode: '211 20', city: 'Malmö' })
    .expect(201);
  id.person = person.body.id;
  id.org = org.body.id;
  const res = await agent.post('/contracts').send({ type: 'residential', customerId: id.person, startDate: '2026-10-01', objectIds: [apt.body.id] }).expect(201);
  id.residential = res.body.id;
  await agent.post(`/contracts/${id.residential}/activate`).send({}).expect(201);
  const com = await agent
    .post('/contracts')
    .send({ type: 'commercial', customerId: id.org, startDate: '2026-10-01', endDate: '2029-09-30', objectIds: [shop.body.id], billingInterval: 'quarter' })
    .expect(201);
  id.commercial = com.body.id;
  await agent.post(`/contracts/${id.commercial}/activate`).send({}).expect(201);
});

afterAll(async () => {
  await stop();
});

async function detail(runId: string) {
  return (await agent.get(`/billing-runs/${runId}`).expect(200)).body as {
    status: string;
    fingerprint: string;
    periodLabel: string;
    autoResult: string | null;
    sentCount: number;
    invoices: Inv[];
    issues: { kind: string; severity: string; message: string }[];
  };
}

async function approve(runId: string) {
  const run = await detail(runId);
  return agent.post(`/billing-runs/${runId}/approve`).send({ fingerprint: run.fingerprint, acknowledgeWarnings: true }).expect(201);
}

describe('avisering av flera månader', () => {
  it('skapar tre separata månadsavier för ett kvartal i samma körning', async () => {
    const r = await agent.post('/billing-runs').send({ periodKind: 'quarter', periodMonth: '2027-01', invoiceMode: 'separate', invoiceDate: '2026-12-10' }).expect(201);
    id.q1 = r.body.id;
    const run = await detail(id.q1);
    expect(run.periodLabel).toBe('kvartal 1 2027');
    const apt = run.invoices.filter((i) => i.contractId === id.residential).sort((a, b) => a.periodFrom.localeCompare(b.periodFrom));
    expect(apt.map((i) => [i.periodFrom, i.periodTo, i.netOre])).toEqual([
      ['2027-01-01', '2027-01-31', 1_000_000],
      ['2027-02-01', '2027-02-28', 1_000_000],
      ['2027-03-01', '2027-03-31', 1_000_000],
    ]);
    // Hyra i förskott: varje avi förfaller sista bankdagen före sin månad
    expect(apt.map((i) => i.dueDate)).toEqual(['2026-12-30', '2027-01-29', '2027-02-26']);
    // Även kvartalsavtalet delas upp per månad när man väljer separata avier
    const shop = run.invoices.filter((i) => i.contractId === id.commercial);
    expect(shop).toHaveLength(3);
    expect(shop.every((i) => i.netOre === 2_000_000 && i.totalOre === 2_500_000)).toBe(true);
    expect(run.issues.filter((i) => i.severity === 'blocking')).toHaveLength(0);
    await approve(id.q1);
  });

  it('aviserar inte ett kvartal som redan är aviserat', async () => {
    const r = await agent.post('/billing-runs').send({ periodKind: 'quarter', periodMonth: '2027-02', invoiceMode: 'combined', invoiceDate: '2026-12-10' }).expect(201);
    const run = await detail(r.body.id);
    expect(run.invoices).toHaveLength(0);
    expect(run.issues.filter((i) => i.kind === 'already_billed')).toHaveLength(2);
    await agent.delete(`/billing-runs/${r.body.id}`).expect(204);
  });

  it('samlar ett kvartal på en faktura med en rad per månad', async () => {
    const r = await agent
      .post('/billing-runs')
      .send({ periodKind: 'quarter', periodMonth: '2027-04', invoiceMode: 'combined', invoiceDate: '2027-03-10', customerIds: [id.person], paymentTermsDays: 30 })
      .expect(201);
    id.q2 = r.body.id;
    const run = await detail(id.q2);
    expect(run.invoices).toHaveLength(1);
    const inv = run.invoices[0];
    expect(inv).toMatchObject({ customerId: id.person, periodFrom: '2027-04-01', periodTo: '2027-06-30', netOre: 3_000_000, totalOre: 3_000_000 });
    expect(inv.dueDate).toBe('2027-04-09'); // 30 dagar netto
    expect(inv.lines.map((l) => [l.description, l.periodFrom, l.periodTo, l.netOre])).toEqual([
      ['Hyra 1001 april 2027', '2027-04-01', '2027-04-30', 1_000_000],
      ['Hyra 1001 maj 2027', '2027-05-01', '2027-05-31', 1_000_000],
      ['Hyra 1001 juni 2027', '2027-06-01', '2027-06-30', 1_000_000],
    ]);
    await approve(id.q2);
    const issued = (await detail(id.q2)).invoices[0];
    const pdf = await agent.get(`/invoices/${issued.id}/pdf`).expect(200);
    expect(pdf.headers['content-type']).toContain('application/pdf');
  });

  it('gör vanliga månadskörningar som tidigare', async () => {
    const r = await agent.post('/billing-runs').send({ periodMonth: '2027-07', invoiceDate: '2027-06-10', customerIds: [id.person] }).expect(201);
    const run = await detail(r.body.id);
    expect(run.periodLabel).toBe('juli 2027');
    expect(run.invoices.map((i) => [i.periodFrom, i.periodTo, i.netOre])).toEqual([['2027-07-01', '2027-07-31', 1_000_000]]);
    await approve(r.body.id);
  });

  it('godkänner och skickar automatiskt när inget behöver granskas', async () => {
    const r = await agent
      .post('/billing-runs')
      .send({ periodKind: 'half_year', periodMonth: '2027-07', invoiceMode: 'separate', invoiceDate: '2027-07-05', customerIds: [id.person], autoSend: true })
      .expect(201);
    const run = await detail(r.body.id);
    expect(run.periodLabel).toBe('halvår 2 2027');
    expect(run.status).toBe('issued');
    expect(run.autoResult).toBeNull();
    // Juli är redan aviserad, augusti–december blir fem avier som skickas med e-post
    expect(run.invoices.map((i) => i.periodFrom).sort()).toEqual(['2027-08-01', '2027-09-01', '2027-10-01', '2027-11-01', '2027-12-01']);
    expect(run.sentCount).toBe(5);
  });

  it('stannar för granskning när kontrollerna hittar något', async () => {
    // Bageriet har inte aviserats för april–juni, så det blir en varning
    const r = await agent
      .post('/billing-runs')
      .send({ periodKind: 'half_year', periodMonth: '2027-07', invoiceMode: 'combined', invoiceDate: '2027-06-10', customerIds: [id.org], autoSend: true })
      .expect(201);
    const run = await detail(r.body.id);
    expect(run.status).toBe('draft');
    expect(run.autoResult).toMatch(/väntar på granskning/);
    expect(run.invoices).toHaveLength(1);
    expect(run.invoices[0]).toMatchObject({ periodFrom: '2027-07-01', periodTo: '2027-12-31', netOre: 12_000_000 });
    // Byter till separata avier i efterhand
    await agent.patch(`/billing-runs/${r.body.id}`).send({ invoiceMode: 'separate' }).expect(200);
    expect((await detail(r.body.id)).invoices).toHaveLength(6);
    await agent.delete(`/billing-runs/${r.body.id}`).expect(204);
  });

  it('kräver en giltig egen period', async () => {
    await agent.post('/billing-runs').send({ periodKind: 'custom', periodMonth: '2028-01' }).expect(400);
    await agent.post('/billing-runs').send({ periodKind: 'custom', periodMonth: '2028-05', periodEndMonth: '2028-02' }).expect(400);
    await agent.post('/billing-runs').send({ periodKind: 'custom', periodMonth: '2028-01', periodEndMonth: '2030-06' }).expect(400);
    const r = await agent.post('/billing-runs').send({ periodKind: 'custom', periodMonth: '2028-01', periodEndMonth: '2028-02', invoiceDate: '2027-12-10', customerIds: [id.person] }).expect(201);
    const run = await detail(r.body.id);
    expect(run.periodLabel).toBe('januari–februari 2028');
    expect(run.invoices).toHaveLength(2);
    await agent.delete(`/billing-runs/${r.body.id}`).expect(204);
  });
});
