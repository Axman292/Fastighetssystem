import type { INestApplication } from '@nestjs/common';
import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { login, startApp } from './helpers';

/**
 * A5 Personuppgifter (SECURITY_REVIEW 6 och 8): gallring och registerutdrag för autogiro, inkasso,
 * avbetalningsplaner och nyckelkvittenser, maskning för roller utan rätt att se personnummer,
 * egen rättighet för att ladda ner autogirofiler och import bara för den som får importera.
 */

const PW = 'Lasare-losenord-2026!';
let app: INestApplication;
let stop: () => Promise<void>;
let db: Client;
let admin: Awaited<ReturnType<typeof login>>;
let reader: Awaited<ReturnType<typeof login>>;
let companyId: string;
const id: Record<string, string> = {};

beforeAll(async () => {
  delete process.env.SMTP_HOST;
  delete process.env.BREVO_API_KEY;
  ({ app, stop } = await startApp('fastighet_test_qa_a5'));
  db = new Client({ connectionString: process.env.DATABASE_URL });
  await db.connect();
  admin = await login(app);
  const me = await admin.get('/auth/me').expect(200);
  companyId = me.body.companies.find((c: { companyName: string }) => c.companyName === 'Fastighet AB Hemporten K').companyId;
  await admin.patch(`/companies/${companyId}`).send({ bankgiro: '5050-1055' }).expect(200);
  await admin.post('/auth/switch-company').send({ companyId }).expect(200);
  await admin.put('/autogiro/settings').send({ enabled: true, customerNr: '4711' }).expect(200);
  await admin.post('/users').send({ email: 'lasare-a5@qa.test', name: 'Läs A5', password: PW, roleKey: 'reader' }).expect(201);
  reader = await login(app, 'lasare-a5@qa.test', PW);
  await reader.post('/auth/switch-company').send({ companyId }).expect(200);

  const c = await admin.post('/customers').send({ kind: 'person', name: 'Greta Gallring', nationalId: '19121212-1212', email: 'greta@qa.test' }).expect(201);
  id.customer = c.body.id;
  const m = await admin
    .post('/autogiro/mandates')
    .send({ customerId: id.customer, clearingNr: '1234', accountNr: '9876543', holderId: '19121212-1212', holderName: 'Greta Gallring' })
    .expect(201);
  id.mandate = m.body.id;
  const p = await admin.post('/properties').send({ name: 'QA A5', designation: 'Eslöv A5 1', category: 'residential' }).expect(201);
  const k = await admin.post('/keys/items').send({ propertyId: p.body.id, keyNr: 'A5', totalCount: 2 }).expect(201);
  const r = await admin
    .post('/keys/receipts')
    .send({ recipientKind: 'tenant', customerId: id.customer, propertyId: p.body.id, handedOutOn: '2026-01-01', recipientPhone: '0701234567', lines: [{ keyId: k.body.id, count: 1 }] })
    .expect(201);
  id.receipt = r.body.id;
  id.line = r.body.lines[0].id;
});

afterAll(async () => {
  await db.end();
  await stop();
});

describe('maskning och behörighet (A5)', () => {
  it('läsbehörig ser kontonummer och personnummer i autogiro maskerade', async () => {
    const full = (await admin.get(`/autogiro/mandates?customerId=${id.customer}`).expect(200)).body[0];
    expect(full).toMatchObject({ accountNr: '9876543', holderId: '191212121212' });
    const masked = (await reader.get(`/autogiro/mandates?customerId=${id.customer}`).expect(200)).body[0];
    expect(masked.accountNr).toBe('***6543');
    expect(masked.holderId).toBe('19121212****');
  });

  it('autogirofiler laddas bara ner med egen rättighet', async () => {
    const f = await admin.post('/autogiro/files/mandates').expect(201);
    id.file = f.body.id;
    await admin.get(`/autogiro/files/${id.file}/download`).expect(200);
    const r = await reader.get(`/autogiro/files/${id.file}/download`);
    expect(r.status).toBe(403);
  });

  it('läsbehörig ser personnummer maskerat i inkassoärenden, även i export', async () => {
    const nr = (await db.query('select coalesce(max(case_nr), 0) + 1 as n from collection_case where company_id = $1', [companyId])).rows[0].n;
    const cc = await db.query(
      `insert into collection_case (company_id, case_nr, customer_id, status, capital_ore, note) values ($1, $2, $3, 'prepared', 10000, 'Ringde, lovade betala') returning id`,
      [companyId, nr, id.customer],
    );
    id.case = cc.rows[0].id;
    expect((await admin.get(`/collection-cases/${id.case}`).expect(200)).body.nationalId).toBe('19121212-1212');
    expect((await reader.get(`/collection-cases/${id.case}`).expect(200)).body.nationalId).toBe('19121212-****');
    const list = (await reader.get('/collection-cases').expect(200)).body;
    expect(list.find((x: { id: string }) => x.id === id.case).nationalId).toBe('19121212-****');
  });

  it('importens rader och händelser kräver rätt att importera', async () => {
    const b = await admin.post('/imports').send({ name: 'A5', sourceSystem: 'generic' }).expect(201);
    await admin.get(`/imports/${b.body.id}/rows`).expect(200);
    expect((await reader.get(`/imports/${b.body.id}/rows`)).status).toBe(403);
    expect((await reader.get(`/imports/${b.body.id}/events`)).status).toBe(403);
    expect((await reader.get(`/imports/${b.body.id}`)).status).toBe(403);
  });
});

describe('gallring och registerutdrag (A5)', () => {
  it('registerutdraget tar med autogiro, inkasso och nyckelkvittenser', async () => {
    const e = (await admin.get(`/gdpr/customers/${id.customer}/extract.json`).expect(200)).body;
    expect(e.autogiroMandates[0]).toMatchObject({ accountNr: '9876543', holderName: 'Greta Gallring' });
    expect(e.collectionCases).toHaveLength(1);
    expect(e.keyReceipts[0]).toMatchObject({ recipientPhone: '0701234567', keys: 1 });
    expect(e.paymentPlans).toEqual([]);
    await admin.get(`/gdpr/customers/${id.customer}/extract.pdf`).expect(200);
  });

  it('kunden kan inte anonymiseras med aktivt medgivande, pågående inkasso eller nyckel ute', async () => {
    const s = (await admin.get(`/gdpr/customers/${id.customer}/status`).expect(200)).body;
    expect(s.canAnonymize).toBe(false);
    expect(s.blockers).toEqual(
      expect.arrayContaining([
        'Har ett autogiromedgivande som inte är avslutat',
        'Har ett pågående inkassoärende',
        'Har en nyckel som inte är återlämnad',
      ]),
    );
    await admin.post(`/gdpr/customers/${id.customer}/anonymize`).expect(400);
  });

  it('efter avslut tas kontonummer, personnummer, namn och anteckningar bort överallt', async () => {
    await admin.post(`/autogiro/mandates/${id.mandate}/cancel`).expect(201);
    // Medgivandefilen är redan skapad, så makuleringen går till Bankgirot. Här bekräftas den direkt.
    await db.query(`update autogiro_mandate set status = 'cancelled', cancelled_date = current_date where id = $1`, [id.mandate]);
    await db.query(`update collection_case set status = 'withdrawn', closed_date = current_date where id = $1`, [id.case]);
    await admin.post(`/keys/receipts/${id.receipt}/return`).send({ date: '2026-06-01', lines: [{ lineId: id.line, returned: 1 }] }).expect(200);
    const res = await admin.post(`/gdpr/customers/${id.customer}/anonymize`);
    expect([res.status, res.body.message]).toEqual([200, undefined]);
    const r = res.body;
    expect(r.anonymized).toBe(1);

    const m = (await db.query('select clearing_nr, account_nr, holder_id, holder_name, anonymized_at from autogiro_mandate where id = $1', [id.mandate])).rows[0];
    expect(m).toMatchObject({ clearing_nr: null, account_nr: null, holder_id: null, holder_name: null });
    expect(m.anonymized_at).not.toBeNull();
    const k = (await db.query('select recipient_name, recipient_phone from key_receipt where id = $1', [id.receipt])).rows[0];
    expect(k.recipient_phone).toBeNull();
    expect(k.recipient_name).not.toMatch(/Greta/);
    expect((await db.query('select note from collection_case where id = $1', [id.case])).rows[0].note).toBeNull();
    // Inte heller i revisionsloggen
    const audit = (
      await db.query(`select count(*)::int n from audit_log where row_id = any($1) and (before::text ~ '9876543|0701234567|Gallring' or after::text ~ '9876543|0701234567|Gallring')`, [
        [id.mandate, id.receipt, id.case],
      ])
    ).rows[0].n;
    expect(audit).toBe(0);
  });

  it('autogirofiler töms när bokföringens lagringstid gått ut och kan då inte laddas ner', async () => {
    await db.query(`update autogiro_file set file_date = '2015-01-01' where id = $1`, [id.file]);
    const p = (await admin.get('/gdpr/preview').expect(200)).body;
    expect(p.autogiroFiles).toBe(1);
    await admin.post('/gdpr/run').expect(200);
    const f = (await db.query('select content, purged_at from autogiro_file where id = $1', [id.file])).rows[0];
    expect(f.content).toBe('');
    expect(f.purged_at).not.toBeNull();
    expect((await admin.get(`/autogiro/files/${id.file}/download`)).status).toBe(410);
  });
});
