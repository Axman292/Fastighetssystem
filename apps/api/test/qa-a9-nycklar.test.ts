import type { INestApplication } from '@nestjs/common';
import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { login, startApp } from './helpers';

/**
 * A9 Nycklar (SECURITY_REVIEW 20, 24, 25, 27): varning för en objektnyckel på fel objekt, avtal som måste
 * omfatta objektet, mottagarens namn och nyckelns märkning sparade på kvittensen, makulering i stället för
 * borttagning av underskrivna kvittenser, kvittensnummer som aldrig återanvänds och egen läsbehörighet.
 */

const PW = 'Lasare-losenord-2026!';
let app: INestApplication;
let stop: () => Promise<void>;
let db: Client;
let agent: Awaited<ReturnType<typeof login>>;
const id: Record<string, string> = {};

beforeAll(async () => {
  ({ app, stop } = await startApp('fastighet_test_qa_a9'));
  db = new Client({ connectionString: process.env.DATABASE_URL });
  await db.connect();
  agent = await login(app);
  const me = await agent.get('/auth/me').expect(200);
  id.company = me.body.companies.find((c: { companyName: string }) => c.companyName === 'Fastighet AB Hemporten K').companyId;
  await agent.post('/auth/switch-company').send({ companyId: id.company }).expect(200);
  const p = await agent.post('/properties').send({ name: 'Låset', designation: 'Malmö Låset 1', category: 'residential' }).expect(201);
  id.property = p.body.id;
  for (const nr of ['1201', '1202']) {
    const o = await agent.post('/objects').send({ propertyId: id.property, rentValidFrom: '2024-01-01', objectNr: nr, type: 'apartment', areaM2: 50, monthlyRent: 8000 }).expect(201);
    id[`o${nr}`] = o.body.id;
  }
  const c = await agent.post('/customers').send({ kind: 'person', name: 'Karin Kvitto', email: 'karin@example.se' }).expect(201);
  id.customer = c.body.id;
  const k = await agent.post('/contracts').send({ type: 'residential', customerId: id.customer, startDate: '2025-01-01', objectIds: [id.o1201] }).expect(201);
  id.contract = k.body.id;
  await agent.post(`/contracts/${id.contract}/activate`).send({}).expect(201);
  const a = await agent.post('/keys/items').send({ propertyId: id.property, objectId: id.o1202, keyNr: 'L1202', description: 'Lägenhet 1202', totalCount: 3 }).expect(201);
  id.key1202 = a.body.id;
  const b = await agent.post('/keys/items').send({ propertyId: id.property, objectId: id.o1201, keyNr: 'L1201', totalCount: 3 }).expect(201);
  id.key1201 = b.body.id;
  await agent.post('/users').send({ email: 'lasare-a9@qa.test', name: 'Läs A9', password: PW, roleKey: 'reader' }).expect(201);
});

afterAll(async () => {
  await db.end();
  await stop();
});

const receipt = (extra: Record<string, unknown>) =>
  agent.post('/keys/receipts').send({ recipientKind: 'tenant', customerId: id.customer, propertyId: id.property, objectId: id.o1201, handedOutOn: '2025-01-01', ...extra });

describe('nyckelkvittenser (A9)', () => {
  it('varnar när en lägenhetsnyckel lämnas ut på en kvittens för ett annat objekt, men stoppar inte', async () => {
    const r = await receipt({ lines: [{ keyId: id.key1202, count: 1 }] }).expect(201);
    expect(r.body.warnings).toEqual(['Nyckel L1202 hör till objekt 1202, inte till kvittensens objekt.']);
    const ok = await receipt({ lines: [{ keyId: id.key1201, count: 1 }] }).expect(201);
    expect(ok.body.warnings).toEqual([]);
    id.r1 = r.body.id;
    id.r2 = ok.body.id;
  });

  it('ett angivet avtal måste omfatta objektet', async () => {
    const r = await receipt({ objectId: id.o1202, contractId: id.contract, lines: [{ keyId: id.key1202, count: 1 }] }).expect(400);
    expect(r.body.message).toBe('Avtalet omfattar inte objektet');
  });

  it('kvittensen behåller mottagarens namn och nyckelns märkning när registren ändras', async () => {
    await db.query("update customer set name = 'Karin Nytt-Namn' where id = $1", [id.customer]);
    await agent.patch(`/keys/items/${id.key1202}`).send({ keyNr: 'X9', description: 'Ommärkt' }).expect(200);
    const r = (await agent.get(`/keys/receipts/${id.r1}`).expect(200)).body;
    expect(r.recipientName).toBe('Karin Kvitto');
    expect(r.lines[0]).toMatchObject({ keyNr: 'L1202', description: 'Lägenhet 1202' });
    expect(r.summary).toBe('L1202');
  });

  it('en underskriven kvittens kan inte tas bort eller avmarkeras, bara makuleras med orsak', async () => {
    await agent.patch(`/keys/receipts/${id.r1}`).send({ signed: true }).expect(200);
    expect((await agent.delete(`/keys/receipts/${id.r1}`)).status).toBe(409);
    expect((await agent.patch(`/keys/receipts/${id.r1}`).send({ signed: false })).status).toBe(409);
    // Inte heller direkt i databasen
    await expect(db.query('delete from key_receipt where id = $1', [id.r1])).rejects.toThrow(/underskriven kvittens/);
    expect((await agent.post(`/keys/receipts/${id.r1}/void`).send({ reason: '' })).status).toBe(400);
    const v = (await agent.post(`/keys/receipts/${id.r1}/void`).send({ reason: 'Fel lägenhet' }).expect(201)).body;
    expect(v).toMatchObject({ voidReason: 'Fel lägenhet', outCount: 0 });
    expect(v.voidedAt).not.toBeNull();
    // Nyckeln räknas inte längre som utlämnad
    const items = (await agent.get(`/keys/items?propertyId=${id.property}`).expect(200)).body;
    expect(items.find((k: { id: string }) => k.id === id.key1202)).toMatchObject({ outCount: 0, availableCount: 3 });
    expect((await agent.post(`/keys/receipts/${id.r1}/void`).send({ reason: 'Igen' })).status).toBe(409);
    expect((await agent.post(`/keys/receipts/${id.r1}/return`).send({ date: '2025-02-01', lines: [{ lineId: v.lines[0].id, returned: 1 }] })).status).toBe(409);
    await agent.get(`/keys/receipts/${id.r1}/kvittens.pdf`).expect(200);
  });

  it('kvittensnummer återanvänds aldrig', async () => {
    const before = (await agent.get(`/keys/receipts/${id.r2}`).expect(200)).body.receiptNr as number;
    await agent.delete(`/keys/receipts/${id.r2}`).expect(204);
    const next = await receipt({ lines: [{ keyId: id.key1201, count: 1 }] }).expect(201);
    expect(next.body.receiptNr).toBe(before + 1);
  });

  it('läsbehörig ser inte nyckelregistret', async () => {
    const reader = await login(app, 'lasare-a9@qa.test', PW);
    await reader.post('/auth/switch-company').send({ companyId: id.company }).expect(200);
    for (const path of ['/keys/overview', '/keys/items', '/keys/receipts', `/keys/receipts/${id.r1}`, `/keys/receipts/${id.r1}/kvittens.pdf`]) {
      expect([path, (await reader.get(path)).status]).toEqual([path, 403]);
    }
  });
});
