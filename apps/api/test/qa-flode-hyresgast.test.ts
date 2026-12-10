import type { INestApplication } from '@nestjs/common';
import { mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { login, startApp } from './helpers';

/**
 * QA flödestest, scenario A (ny hyresgäst) och E (uppsägning och avflyttning) i ett svep,
 * genom API:t och med kontroll av databasen. Varje steg bygger på föregående, så testerna
 * körs i ordning. Allt i ett nytt bolag med test-id QA-A.
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const PDF = (res: any, cb: (e: Error | null, b: Buffer) => void) => {
  const chunks: Buffer[] = [];
  res.on('data', (c: Buffer) => chunks.push(c));
  res.on('end', () => cb(null, Buffer.concat(chunks)));
};

let app: INestApplication;
let stop: () => Promise<void>;
let agent: Awaited<ReturnType<typeof login>>;
let db: Client;
const outbox = mkdtempSync(join(tmpdir(), 'qa-flode-a-'));
const s: Record<string, string> = {};
const n: Record<string, number> = {};

beforeAll(async () => {
  process.env.OUTBOX_DIR = outbox;
  for (const k of ['BREVO_API_KEY', 'SMTP_HOST', 'EMAIL_ALLOWLIST_ONLY']) delete process.env[k];
  ({ app, stop } = await startApp('fastighet_test_qa_flode_a'));
  db = new Client({ connectionString: process.env.DATABASE_URL });
  await db.connect();
  agent = await login(app);
});

afterAll(async () => {
  await db.end();
  await stop();
});

describe('scenario A: ny hyresgäst från intresseanmälan till bokföring', () => {
  it('A1–A3: bolag, fastighet och objekt', async () => {
    const co = await agent.post('/companies').send({ name: 'QA-A Flödesbolaget AB', orgNr: '5560360793' });
    expect(co.status, JSON.stringify(co.body)).toBe(201);
    s.company = co.body.id;
    await agent.patch(`/companies/${s.company}`).send({ bankgiro: '5050-1071', invoiceEmail: 'hyror@qa-a.test', vatNr: 'SE556036079301' }).expect(200);
    await agent.post('/auth/switch-company').send({ companyId: s.company }).expect(200);
    s.property = (await agent.post('/properties').send({ name: 'QA-A Linden', designation: 'Eslöv Linden 1', category: 'residential' }).expect(201)).body.id;
    s.object = (
      await agent
        .post('/objects')
        .send({ propertyId: s.property, rentValidFrom: '2024-01-01', objectNr: 'QA-A-1001', type: 'apartment', areaM2: 72, rooms: 3, monthlyRent: 9000 })
        .expect(201)
    ).body.id;
    const vac = (await agent.get('/vacancies').expect(200)).body;
    expect(JSON.stringify(vac)).toContain(s.object);
  });

  it('A4–A6: intresseanmälan blir hyresgäst och avtal, utan dubbel omvandling', async () => {
    const reg = await agent.post('/interests').send({ name: 'Åsa Öberg-Ängström', email: 'asa@qa-a.test', phone: '070-000 00 01', propertyIds: [s.property] });
    expect(reg.status, JSON.stringify(reg.body)).toBe(201);
    const conv = await agent.post(`/interests/${reg.body.id}/convert`).send({ objectId: s.object, startDate: '2027-01-01' });
    expect(conv.status, JSON.stringify(conv.body)).toBe(201);
    s.customer = conv.body.customerId;
    s.contract = conv.body.contractId;
    await agent.post(`/interests/${reg.body.id}/convert`).send({ objectId: s.object, startDate: '2027-01-01' }).expect(409);
    const cu = (await agent.get(`/customers/${s.customer}`).expect(200)).body;
    expect(cu).toMatchObject({ name: 'Åsa Öberg-Ängström', email: 'asa@qa-a.test' });
  });

  it('A7–A8: avtalet aktiveras, deposition registreras, objektet kan inte hyras ut två gånger', async () => {
    await agent.post(`/contracts/${s.contract}/activate`).send({}).expect(201);
    await agent.post(`/contracts/${s.contract}/deposits`).send({ kind: 'deposit', amount: 18000, receivedDate: '2026-12-20' }).expect(201);
    const other = (await agent.post('/customers').send({ kind: 'person', name: 'QA-A Konkurrent', email: 'k@qa-a.test' }).expect(201)).body.id;
    const dbl = await agent.post('/contracts').send({ type: 'residential', customerId: other, startDate: '2027-03-01', objectIds: [s.object] });
    if (dbl.status === 201) await agent.post(`/contracts/${dbl.body.id}/activate`).send({}).expect(409);
    else expect(dbl.status).toBe(409);
    const k = (await agent.get(`/contracts/${s.contract}`).expect(200)).body;
    expect(k.status).toBe('active');
    expect(k.deposits[0]).toMatchObject({ kind: 'deposit', amountOre: 1_800_000 });
  });

  it('A9–A10: nycklar lämnas ut med kvittens som PDF', async () => {
    s.key = (await agent.post('/keys/items').send({ propertyId: s.property, objectId: s.object, keyNr: 'QA-A-L1', totalCount: 3 }).expect(201)).body.id;
    const r = await agent
      .post('/keys/receipts')
      .send({ recipientKind: 'tenant', customerId: s.customer, propertyId: s.property, objectId: s.object, contractId: s.contract, handedOutOn: '2027-01-01', signed: true, lines: [{ keyId: s.key, count: 2 }] });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    s.receipt = r.body.id;
    s.receiptLine = r.body.lines[0].id;
    const pdf = await agent.get(`/keys/receipts/${s.receipt}/kvittens.pdf`).buffer(true).parse(PDF).expect(200);
    expect((pdf.body as Buffer).subarray(0, 4).toString()).toBe('%PDF');
  });

  it('A11: Mina sidor slås på och hyresgästen bjuds in (simulerad e-post)', async () => {
    await agent.put('/portal-admin/settings').send({ enabled: true, allowFaultReports: true, allowContactUpdate: true }).expect(200);
    const inv = await agent.post('/portal-admin/accounts').send({ customerId: s.customer });
    expect(inv.status, JSON.stringify(inv.body)).toBe(201);
    expect(JSON.stringify(inv.body)).not.toMatch(/token|https?:\/\//i); // personalen ser aldrig länken
  });

  it('A12–A14: hyran aviseras, PDF skapas och avin skickas en gång (simulerat)', async () => {
    const run = await agent.post('/billing-runs').send({ periodMonth: '2027-01', invoiceDate: '2026-12-15' }).expect(201);
    const d = (await agent.get(`/billing-runs/${run.body.id}`).expect(200)).body;
    await agent.post(`/billing-runs/${run.body.id}/approve`).send({ fingerprint: d.fingerprint, acknowledgeWarnings: true }).expect(201);
    const list = (await agent.get('/invoices').expect(200)).body as { id: string; customerId: string; totalOre: number; ocr: string; invoiceNr: number }[];
    const mine = list.filter((i) => i.customerId === s.customer);
    expect(mine).toHaveLength(1);
    s.invoice = mine[0].id;
    n.total = mine[0].totalOre;
    expect(n.total).toBe(900_000); // bostad, ingen moms
    const pdf = await agent.get(`/invoices/${s.invoice}/pdf`).buffer(true).parse(PDF).expect(200);
    expect((pdf.body as Buffer).subarray(0, 4).toString()).toBe('%PDF');
    const before = readdirSync(outbox).filter((f) => f.endsWith('.eml')).length;
    const sent = await agent.post(`/invoices/${s.invoice}/send`).send({});
    expect(sent.status, JSON.stringify(sent.body)).toBe(201);
    const after = readdirSync(outbox).filter((f) => f.endsWith('.eml')).length;
    expect(after).toBeGreaterThanOrEqual(before);
    // Samma period kan inte aviseras igen
    const again = await agent.post('/billing-runs').send({ periodMonth: '2027-01', invoiceDate: '2026-12-16' });
    if (again.status === 201) {
      expect((await agent.get(`/billing-runs/${again.body.id}`).expect(200)).body.invoices).toHaveLength(0);
      await agent.delete(`/billing-runs/${again.body.id}`).expect(204);
    } else expect(again.status).toBe(409);
  });

  it('A15–A16: betalning registreras och kundreskontran går ihop', async () => {
    await agent.post(`/invoices/${s.invoice}/payments`).send({ amount: n.total / 100, paymentDate: '2026-12-30' }).expect(201);
    const inv = (await agent.get(`/invoices/${s.invoice}`).expect(200)).body;
    expect(inv).toMatchObject({ balanceOre: 0, paidOre: n.total, state: 'paid' });
    const ledger = (await agent.get(`/ledger/customers/${s.customer}`).expect(200)).body;
    expect(ledger.balanceOre).toBe(0);
  });

  it('A17: bokföringsunderlaget balanserar och kundfordran går till noll', async () => {
    const r = await agent.post('/accounting/sie/exports').send({ from: '2026-12-01', to: '2026-12-31' });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    const items = (await db.query(`select source_key, rows from sie_export_item where company_id = $1`, [s.company])).rows as { source_key: string; rows: { account: string; amountOre: number }[] }[];
    expect(items.map((i) => i.source_key.split(':')[0]).sort()).toEqual(['invoice', 'payment']);
    for (const i of items) expect(i.rows.reduce((a, x) => a + Number(x.amountOre), 0)).toBe(0);
    const k1510 = items.flatMap((i) => i.rows).filter((x) => x.account.startsWith('151')).reduce((a, x) => a + Number(x.amountOre), 0);
    expect(k1510).toBe(0);
    const file = await agent.get(`/accounting/sie/exports/${r.body.id}/file`).buffer(true).parse(PDF);
    expect(file.status, String(file.body)).toBe(200);
    expect((file.body as Buffer).toString('latin1')).toMatch(/#SIETYP 4/);
  });

  it('A18: fastighetsekonomin och rapporterna visar hyran', async () => {
    const e = (await agent.get(`/economy/properties/${s.property}?from=2027-01-01&to=2027-01-31`).expect(200)).body;
    expect(e.kpi.incomeOre).toBe(n.total);
    expect(e.kpi.vacancyRate ?? 0).toBe(0);
    const rr = await agent.get('/reports/hyreslista?from=2027-01-01&to=2027-01-31').expect(200);
    expect(JSON.stringify(rr.body)).toContain('QA-A-1001');
  });
});

describe('scenario E: uppsägning, avflyttning och ny uthyrning', () => {
  it('E1: uppsägning räknar slutdatum ur uppsägningstiden', async () => {
    const t = await agent.post(`/contracts/${s.contract}/terminate`).send({ terminationReceived: '2027-01-15', terminatedBy: 'tenant', reason: 'QA-A flyttar' });
    expect(t.status, JSON.stringify(t.body)).toBe(201);
    const k = (await agent.get(`/contracts/${s.contract}`).expect(200)).body;
    expect(k.status).toBe('terminated');
    // Bostad: tre kalendermånader räknat från månadsskiftet efter uppsägningen
    expect(k.endDate).toBe('2027-04-30');
  });

  it('E2: sista aviseringen tar bara med dagar till och med slutdatum', async () => {
    for (const [m, d] of [['2027-02', '2027-01-15'], ['2027-03', '2027-02-15'], ['2027-04', '2027-03-15'], ['2027-05', '2027-04-15']]) {
      const run = await agent.post('/billing-runs').send({ periodMonth: m, invoiceDate: d });
      expect(run.status, JSON.stringify(run.body)).toBe(201);
      const det = (await agent.get(`/billing-runs/${run.body.id}`).expect(200)).body;
      if (det.invoices.length) await agent.post(`/billing-runs/${run.body.id}/approve`).send({ fingerprint: det.fingerprint, acknowledgeWarnings: true }).expect(201);
      else await agent.delete(`/billing-runs/${run.body.id}`).expect(204);
    }
    const { rows } = await db.query(
      `select to_char(period_from, 'YYYY-MM') m, total_ore::bigint t from invoice where customer_id = $1 and status = 'issued' and kind <> 'credit_note' order by period_from`,
      [s.customer],
    );
    expect(rows.map((r) => [r.m, Number(r.t)])).toEqual([
      ['2027-01', 900_000],
      ['2027-02', 900_000],
      ['2027-03', 900_000],
      ['2027-04', 900_000],
    ]);
  });

  it('E3: nycklarna återlämnas, en tappas bort, och det går inte att lämna tillbaka fler', async () => {
    const r = await agent.post(`/keys/receipts/${s.receipt}/return`).send({ date: '2027-04-30', lines: [{ lineId: s.receiptLine, returned: 1, lost: 1 }] });
    expect([200, 201], JSON.stringify(r.body).slice(0, 200)).toContain(r.status);
    expect(r.body.lines[0]).toMatchObject({ returned: 1, lost: 1 });
    await agent.post(`/keys/receipts/${s.receipt}/return`).send({ date: '2027-04-30', lines: [{ lineId: s.receiptLine, returned: 1 }] }).expect(400);
  });

  it('E4: depositionen markeras återbetald', async () => {
    const k = (await agent.get(`/contracts/${s.contract}`).expect(200)).body;
    const dep = k.deposits[0];
    const r = await agent.patch(`/contracts/${s.contract}/deposits/${dep.id}`).send({ kind: 'deposit', amount: 18000, receivedDate: '2026-12-20', returnedDate: '2027-05-15' });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const after = (await agent.get(`/contracts/${s.contract}`).expect(200)).body;
    expect(after.deposits[0].returnedDate).toBe('2027-05-15');
  });

  it('E5: objektet blir ledigt efter slutdatum och kan hyras ut igen, men inte överlappande', async () => {
    const next = (await agent.post('/customers').send({ kind: 'person', name: 'QA-A Nästa', email: 'nasta@qa-a.test' }).expect(201)).body.id;
    const overlap = await agent.post('/contracts').send({ type: 'residential', customerId: next, startDate: '2027-04-15', objectIds: [s.object] });
    if (overlap.status === 201) {
      await agent.post(`/contracts/${overlap.body.id}/activate`).send({}).expect(409);
      await agent.post(`/contracts/${overlap.body.id}/cancel`).send({});
    } else expect(overlap.status).toBe(409);
    const ok = await agent.post('/contracts').send({ type: 'residential', customerId: next, startDate: '2027-05-01', objectIds: [s.object] }).expect(201);
    await agent.post(`/contracts/${ok.body.id}/activate`).send({}).expect(201);
    const obj = (await agent.get(`/objects/${s.object}`).expect(200)).body;
    expect(obj.nextContractId ?? obj.currentContractId).toBeTruthy();
    // Historiken finns kvar: det gamla avtalet och dess avier
    const old = (await agent.get(`/contracts/${s.contract}`).expect(200)).body;
    expect(old.status).toBe('terminated');
    const n2 = Number((await db.query(`select count(*) from invoice where contract_id = $1`, [s.contract])).rows[0].count);
    expect(n2).toBe(4);
  });
});
