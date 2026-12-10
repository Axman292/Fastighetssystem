import type { INestApplication } from '@nestjs/common';
import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { login, startApp } from './helpers';

/**
 * Nyckelkvittenser är klara när nycklar kan registreras per fastighet och objekt,
 * lämnas ut till hyresgäst, hantverkare eller annan med kvittens (PDF), lämnas
 * tillbaka helt eller delvis, registreras som borttappade, och när utestående
 * nycklar syns med hyresgästens avflyttningsdatum.
 */

let app: INestApplication;
let stop: () => Promise<void>;
let agent: Awaited<ReturnType<typeof login>>;
const id: Record<string, string> = {};
let db: Client;

beforeAll(async () => {
  ({ app, stop } = await startApp('fastighet_test_nycklar'));
  db = new Client({ connectionString: process.env.DATABASE_URL });
  await db.connect();
  agent = await login(app);
  const me = await agent.get('/auth/me').expect(200);
  id.company = me.body.companies.find((c: { companyName: string }) => c.companyName === 'Fastighet AB Hemporten K').companyId;
  id.other = me.body.companies.find((c: { companyName: string }) => c.companyName !== 'Fastighet AB Hemporten K').companyId;
  await agent.post('/auth/switch-company').send({ companyId: id.company }).expect(200);

  const p = await agent.post('/properties').send({ name: 'Kornet', designation: 'Malmö Kornet 6', category: 'residential', addressLine: 'Korngatan 6' }).expect(201);
  id.property = p.body.id;
  const o = await agent.post('/objects').send({ propertyId: id.property, rentValidFrom: '2024-01-01', objectNr: '1101', type: 'apartment', areaM2: 55, rooms: 2, monthlyRent: 8000 }).expect(201);
  id.object = o.body.id;
  const c = await agent
    .post('/customers')
    .send({ kind: 'person', name: 'Nils Nyckelsson', email: 'nils@example.se', phone: '070-111 22 33', deliveryMethod: 'email', addressLine: 'Korngatan 6', postalCode: '211 11', city: 'Malmö' })
    .expect(201);
  id.customer = c.body.id;
  const k = await agent.post('/contracts').send({ type: 'residential', customerId: id.customer, startDate: '2025-01-01', objectIds: [id.object] }).expect(201);
  id.contract = k.body.id;
  await agent.post(`/contracts/${id.contract}/activate`).send({}).expect(201);
  const s = await agent.post('/suppliers').send({ name: 'Låsfirman AB' }).expect(201);
  id.supplier = s.body.id;
});

afterAll(async () => {
  await db.end();
  await stop();
});

describe('nyckelregistret', () => {
  it('registrerar nycklar och taggar per fastighet och objekt', async () => {
    const a = await agent
      .post('/keys/items')
      .send({ propertyId: id.property, objectId: id.object, keyNr: 'A1101', kind: 'key', keySystem: 'ASSA d12', description: 'Lägenhet och förråd', totalCount: 3 })
      .expect(201);
    id.aptKey = a.body.id;
    expect(a.body).toMatchObject({ totalCount: 3, outCount: 0, availableCount: 3, objectNr: '1101' });
    const t = await agent.post('/keys/items').send({ propertyId: id.property, keyNr: 'T5', kind: 'tag', description: 'Port och tvättstuga', totalCount: 2 }).expect(201);
    id.tag = t.body.id;
    // Samma märkning två gånger på fastigheten går inte
    await agent.post('/keys/items').send({ propertyId: id.property, keyNr: 'T5', totalCount: 1 }).expect(409);
    const list = (await agent.get(`/keys/items?propertyId=${id.property}`).expect(200)).body;
    expect(list.map((k: { keyNr: string }) => k.keyNr)).toEqual(['A1101', 'T5']);
  });
});

describe('kvittenser', () => {
  it('lämnar ut nycklar till hyresgästen och kopplar avtalet', async () => {
    const r = await agent
      .post('/keys/receipts')
      .send({
        recipientKind: 'tenant',
        customerId: id.customer,
        propertyId: id.property,
        objectId: id.object,
        handedOutOn: '2025-01-01',
        lines: [
          { keyId: id.aptKey, count: 2 },
          { keyId: id.tag, count: 1 },
        ],
      })
      .expect(201);
    id.receipt = r.body.id;
    expect(r.body).toMatchObject({ receiptNr: 1, recipientName: 'Nils Nyckelsson', totalCount: 3, outCount: 3, contractId: id.contract, signed: false });
    expect(r.body.summary).toBe('A1101 ×2, T5');

    const items = (await agent.get(`/keys/items?propertyId=${id.property}`).expect(200)).body;
    expect(items.find((k: { id: string }) => k.id === id.aptKey)).toMatchObject({ outCount: 2, availableCount: 1 });
  });

  it('lämnar inte ut fler exemplar än som finns', async () => {
    const r = await agent
      .post('/keys/receipts')
      .send({ recipientKind: 'contractor', supplierId: id.supplier, propertyId: id.property, handedOutOn: '2026-11-01', lines: [{ keyId: id.aptKey, count: 2 }] })
      .expect(409);
    expect(r.body.message).toMatch(/bara 1 lediga/);
    // Saknad mottagare ger fältfel
    const bad = await agent.post('/keys/receipts').send({ recipientKind: 'other', propertyId: id.property, handedOutOn: '2026-11-01', lines: [{ keyId: id.tag, count: 1 }] }).expect(400);
    expect(bad.body.fields.map((f: { path: string }) => f.path)).toContain('recipientName');
  });

  it('lämnar ut till hantverkare med datum för återlämning', async () => {
    const r = await agent
      .post('/keys/receipts')
      .send({ recipientKind: 'contractor', supplierId: id.supplier, propertyId: id.property, objectId: id.object, handedOutOn: '2026-11-01', dueBackOn: '2026-11-05', lines: [{ keyId: id.aptKey, count: 1 }] })
      .expect(201);
    id.contractorReceipt = r.body.id;
    expect(r.body).toMatchObject({ receiptNr: 2, recipientName: 'Låsfirman AB', contractId: null, dueBackOn: '2026-11-05' });
  });

  it('visar utestående nycklar med avflyttning och försenade', async () => {
    await agent.post(`/contracts/${id.contract}/terminate`).send({ endDate: '2026-12-31', terminatedBy: 'tenant', terminationReceived: '2026-09-15' }).expect(201);
    const open = (await agent.get('/keys/receipts?status=open').expect(200)).body;
    expect(open).toHaveLength(2);
    const tenant = open.find((r: { id: string }) => r.id === id.receipt);
    const ov = (await agent.get('/keys/overview').expect(200)).body;
    expect(ov).toMatchObject({ items: 2, outCount: 4, openReceipts: 2, overdue: 1, unsigned: 2 });
    // Hyresgästens avflyttning syns, så att nycklarna kan krävas tillbaka i tid
    expect(tenant.moveOutOn).toBe('2026-12-31');
    // Filtrering per hyresgäst och objekt
    expect((await agent.get(`/keys/receipts?customerId=${id.customer}`).expect(200)).body).toHaveLength(1);
    expect((await agent.get(`/keys/receipts?objectId=${id.object}`).expect(200)).body).toHaveLength(2);
  });

  it('markerar kvittensen som underskriven', async () => {
    const r = await agent.patch(`/keys/receipts/${id.receipt}`).send({ signed: true }).expect(200);
    expect(r.body.signed).toBe(true);
  });

  it('ger en kvittens som PDF', async () => {
    const r = await agent.get(`/keys/receipts/${id.receipt}/kvittens.pdf`).buffer(true).expect(200);
    expect(r.headers['content-type']).toBe('application/pdf');
    expect(r.body.subarray(0, 4).toString()).toBe('%PDF');
    const back = await agent.get(`/keys/receipts/${id.receipt}/kvittens.pdf?typ=aterlamning`).buffer(true).expect(200);
    expect(back.headers['content-disposition']).toMatch(/aterlamning-1\.pdf/);
  });

  it('tar emot nycklar tillbaka delvis och registrerar borttappade', async () => {
    const d = (await agent.get(`/keys/receipts/${id.receipt}`).expect(200)).body;
    const apt = d.lines.find((l: { keyId: string }) => l.keyId === id.aptKey);
    const tag = d.lines.find((l: { keyId: string }) => l.keyId === id.tag);
    // Fler än som är ute går inte
    await agent.post(`/keys/receipts/${id.receipt}/return`).send({ date: '2026-12-31', lines: [{ lineId: apt.id, returned: 3 }] }).expect(400);
    // Samma rad två gånger går inte (SECURITY_REVIEW 19: gav −1 nycklar ute)
    await agent
      .post(`/keys/receipts/${id.receipt}/return`)
      .send({ date: '2026-12-31', lines: [{ lineId: apt.id, lost: 2 }, { lineId: apt.id, lost: 2 }] })
      .expect(400);
    // Databasregeln stoppar även om koden skulle släppa igenom
    await expect(
      db.query(`insert into key_return (company_id, line_id, kind, count, occurred_on) select company_id, id, 'lost', count + 1, '2026-12-31' from key_receipt_line where id = $1`, [apt.id]),
    ).rejects.toThrow(/Fler nycklar/);
    // Före utlämningen går inte
    await agent.post(`/keys/receipts/${id.receipt}/return`).send({ date: '2024-12-31', lines: [{ lineId: apt.id, returned: 1 }] }).expect(400);

    const r = await agent
      .post(`/keys/receipts/${id.receipt}/return`)
      .send({ date: '2026-12-31', note: 'Avflyttning', lines: [{ lineId: apt.id, returned: 1, lost: 1 }, { lineId: tag.id, returned: 0 }] })
      .expect(200);
    expect(r.body).toMatchObject({ outCount: 1, lostCount: 1, lastReturnOn: '2026-12-31' });
    expect(r.body.returns.map((x: { kind: string }) => x.kind).sort()).toEqual(['lost', 'returned']);

    // Den borttappade dras av från antalet
    const items = (await agent.get(`/keys/items?propertyId=${id.property}`).expect(200)).body;
    expect(items.find((k: { id: string }) => k.id === id.aptKey)).toMatchObject({ totalCount: 2, outCount: 1, availableCount: 1, lostCount: 1 });

    await agent.post(`/keys/receipts/${id.receipt}/return`).send({ date: '2026-12-31', lines: [{ lineId: tag.id, returned: 1 }] }).expect(200);
    const closed = (await agent.get('/keys/receipts?status=closed').expect(200)).body;
    expect(closed.map((x: { id: string }) => x.id)).toEqual([id.receipt]);
    // En kvittens med återlämningar kan inte tas bort
    await agent.delete(`/keys/receipts/${id.receipt}`).expect(409);
  });

  it('skyddar historiken och objektet', async () => {
    // Antalet kan inte bli lägre än det som är ute
    await agent.patch(`/keys/items/${id.aptKey}`).send({ totalCount: 0 }).expect(400);
    await agent.delete(`/keys/items/${id.aptKey}`).expect(409);
    const check = (await agent.get(`/objects/${id.object}/delete-check`).expect(200)).body;
    expect(check.reasons).toContain('Har nycklar i nyckelregistret');
    // En nyckel som aldrig lämnats ut går att ta bort
    const n = await agent.post('/keys/items').send({ propertyId: id.property, keyNr: 'X9', totalCount: 1 }).expect(201);
    await agent.delete(`/keys/items/${n.body.id}`).expect(204);
    // En kvittens utan återlämningar går att ta bort
    await agent.delete(`/keys/receipts/${id.contractorReceipt}`).expect(204);
  });

  it('håller isär bolagen', async () => {
    await agent.post('/auth/switch-company').send({ companyId: id.other }).expect(200);
    expect((await agent.get('/keys/items').expect(200)).body).toHaveLength(0);
    expect((await agent.get('/keys/receipts').expect(200)).body).toHaveLength(0);
    await agent.get(`/keys/receipts/${id.receipt}`).expect(404);
    await agent.post('/keys/items').send({ propertyId: id.property, keyNr: 'Z1', totalCount: 1 }).expect(400);
    await agent.post('/auth/switch-company').send({ companyId: id.company }).expect(200);
  });
});
