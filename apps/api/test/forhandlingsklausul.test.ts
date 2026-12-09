import type { INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { negotiationClauseText, renderContractPdf } from '../src/contracts/contract-pdf';
import { login, startApp } from './helpers';

/**
 * Förhandlingsordning per fastighet och förhandlingsklausul i bostadsavtal
 * (hyresförhandlingslagen). Bostadsavtal i en fastighet med förhandlingsordning
 * får klausulen automatiskt. Index- och förhandlingsklausul utesluter varandra.
 */

let app: INestApplication;
let stop: () => Promise<void>;
let agent: Awaited<ReturnType<typeof login>>;
let negotiated: string;
let plain: string;
let person: string;
const obj: Record<string, string> = {};

beforeAll(async () => {
  ({ app, stop } = await startApp('fastighet_test_forhandling'));
  agent = await login(app);
  const me = await agent.get('/auth/me').expect(200);
  const companyA = me.body.companies.find((c: { companyName: string }) => c.companyName === 'Fastighet AB Hemporten K').companyId;
  await agent.post('/auth/switch-company').send({ companyId: companyA }).expect(200);

  negotiated = (await agent.post('/properties').send({ name: 'Kornet', designation: 'Eslöv Kornet 6', category: 'residential' }).expect(201)).body.id;
  plain = (await agent.post('/properties').send({ name: 'Ugglan', designation: 'Eslöv Ugglan 11', category: 'residential' }).expect(201)).body.id;
  const mk = async (key: string, propertyId: string, objectNr: string, type = 'apartment', monthlyRent = 8000) => {
    obj[key] = (await agent.post('/objects').send({ propertyId, objectNr, type, monthlyRent, rentValidFrom: '2024-01-01' }).expect(201)).body.id;
  };
  await mk('a1', negotiated, 'K-1001');
  await mk('a2', negotiated, 'K-1002');
  await mk('a3', negotiated, 'K-1003');
  await mk('u1', plain, 'U-1001');
  await mk('shop', negotiated, 'K-L01', 'commercial', 20000);
  person = (await agent.post('/customers').send({ kind: 'person', name: 'Tolvan Tolvansson', nationalId: '191212121212', email: 'tolvan@example.se' }).expect(201)).body.id;
});

afterAll(async () => stop());

const order = { landlordParty: 'Fastighetsägarna Syd', tenantParty: 'Hyresgästföreningen Region Syd', agreementDate: '2019-05-01' };

describe('förhandlingsordning på fastigheten', () => {
  it('saknas från början och kan sparas', async () => {
    expect((await agent.get(`/properties/${negotiated}/negotiation`).expect(200)).body).toEqual({});
    // Ett avtal som redan finns innan förhandlingsordningen läggs in
    const k = await agent.post('/contracts').send({ type: 'residential', customerId: person, startDate: '2025-01-01', objectIds: [obj.a3] }).expect(201);
    expect((await agent.get(`/contracts/${k.body.id}`).expect(200)).body.negotiationClause).toBeNull();

    const saved = await agent.put(`/properties/${negotiated}/negotiation`).send(order).expect(200);
    expect(saved.body).toMatchObject({ ...order, applied: 0 });
    const got = (await agent.get(`/properties/${negotiated}/negotiation`).expect(200)).body;
    expect(got).toMatchObject({ ...order, contractsWithoutClause: 1 });

    // Lägg in på befintliga bostadsavtal
    const again = await agent.put(`/properties/${negotiated}/negotiation`).send({ ...order, applyToContracts: true }).expect(200);
    expect(again.body.applied).toBe(1);
    expect((await agent.get(`/contracts/${k.body.id}`).expect(200)).body.negotiationClause).toMatchObject(order);
  });

  it('kräver båda parterna', async () => {
    const r = await agent.put(`/properties/${negotiated}/negotiation`).send({ landlordParty: '', tenantParty: 'X' }).expect(400);
    expect(r.body.fields[0].path).toBe('landlordParty');
  });
});

describe('förhandlingsklausul i avtal', () => {
  let contractId: string;

  it('nytt bostadsavtal i fastigheten får klausulen från förhandlingsordningen', async () => {
    const k = await agent.post('/contracts').send({ type: 'residential', customerId: person, startDate: '2026-01-01', objectIds: [obj.a1] }).expect(201);
    contractId = k.body.id;
    const got = (await agent.get(`/contracts/${contractId}`).expect(200)).body;
    expect(got.negotiationClause).toMatchObject(order);
    expect(got.indexClause).toBeNull();
  });

  it('avtal i fastighet utan förhandlingsordning och lokalavtal får ingen klausul', async () => {
    const u = await agent.post('/contracts').send({ type: 'residential', customerId: person, startDate: '2026-01-01', objectIds: [obj.u1] }).expect(201);
    expect((await agent.get(`/contracts/${u.body.id}`).expect(200)).body.negotiationClause).toBeNull();
    const l = await agent.post('/contracts').send({ type: 'commercial', customerId: person, startDate: '2026-01-01', objectIds: [obj.shop] }).expect(201);
    expect((await agent.get(`/contracts/${l.body.id}`).expect(200)).body.negotiationClause).toBeNull();
    await agent.put(`/contracts/${l.body.id}/negotiation-clause`).send(order).expect(400);
  });

  it('kan väljas bort när avtalet skapas', async () => {
    const k = await agent
      .post('/contracts')
      .send({ type: 'residential', customerId: person, startDate: '2026-01-01', objectIds: [obj.a2], negotiationClause: null })
      .expect(201);
    expect((await agent.get(`/contracts/${k.body.id}`).expect(200)).body.negotiationClause).toBeNull();
  });

  it('index och förhandlingsklausul utesluter varandra', async () => {
    await agent.put(`/contracts/${contractId}/index-clause`).send({ baseYear: 2025, baseValue: 400 }).expect(409);
    await agent.delete(`/contracts/${contractId}/negotiation-clause`).expect(204);
    await agent.put(`/contracts/${contractId}/index-clause`).send({ baseYear: 2025, baseValue: 400 }).expect(200);
    await agent.put(`/contracts/${contractId}/negotiation-clause`).send(order).expect(409);
    await agent.delete(`/contracts/${contractId}/index-clause`).expect(204);
    const r = await agent.put(`/contracts/${contractId}/negotiation-clause`).send({ ...order, agreementDate: null }).expect(200);
    expect(r.body).toMatchObject({ landlordParty: 'Fastighetsägarna Syd', agreementDate: null });
    const bad = await agent
      .post('/contracts')
      .send({ type: 'residential', customerId: person, startDate: '2026-01-01', indexClause: { baseYear: 2025, baseValue: 400 }, negotiationClause: order })
      .expect(400);
    expect(bad.body.message).toMatch(/inte båda/);
  });

  it('skriver klausulen i avtals-PDF:en', async () => {
    const text = negotiationClauseText(order);
    expect(text).toContain('förhandlingsordning som gäller mellan Fastighetsägarna Syd och Hyresgästföreningen Region Syd (tecknad 2019-05-01)');
    expect(text).toContain('hyresförhandlingslagen (1978:304)');
    const pdf = await agent.get(`/contracts/${contractId}/pdf`).expect(200);
    expect(pdf.headers['content-type']).toContain('application/pdf');
    const buf = await renderContractPdf({
      ...(await agent.get(`/contracts/${contractId}`).expect(200)).body,
      negotiationClause: order,
    });
    expect(buf.length).toBeGreaterThan(1000);
  });
});

describe('hyresjustering med förhandlade hyror', () => {
  it('kan välja bara avtal med förhandlingsklausul eller bara avtal utan', async () => {
    // Aktivera avtalen så att de kommer med i hyresjusteringen
    const list = (await agent.get('/contracts').expect(200)).body as { id: string; status: string; type: string }[];
    for (const k of list.filter((x) => x.status === 'draft' && x.type === 'residential')) {
      await agent.post(`/contracts/${k.id}/activate`).send({ signedDate: '2025-12-01' }).expect(201);
    }
    const base = { effectiveDate: '2027-01-01', method: 'percent', percent: 3, updateObjectRent: false };
    const nrs = async (negotiation: string) =>
      ((await agent.post('/rent-adjustments/preview').send({ ...base, negotiation }).expect(200)).body.rows as { objectNr: string }[])
        .map((r) => r.objectNr)
        .sort();
    expect(await nrs('only')).toEqual(['K-1001', 'K-1003']);
    expect(await nrs('without')).toEqual(['K-1002', 'U-1001']); // K-1002 valdes bort ovan
    expect((await nrs('all')).length).toBe(4);
  });
});
