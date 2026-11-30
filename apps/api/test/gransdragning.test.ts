import type { INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { login, startApp } from './helpers';

/**
 * Gränsdragningslistan är klar när bolaget kan ha egna mallar (från en inbyggd
 * lista, tomma eller sparade från ett avtal), när ett avtal kan få en lista från
 * en mall och ändra den fritt, och när listan skrivs ut som bilaga, både
 * fristående och sist i hyresavtalet.
 */

let app: INestApplication;
let stop: () => Promise<void>;
let agent: Awaited<ReturnType<typeof login>>;
const id: Record<string, string> = {};

beforeAll(async () => {
  ({ app, stop } = await startApp('fastighet_test_gransdragning'));
  agent = await login(app);
  const me = await agent.get('/auth/me').expect(200);
  id.company = me.body.companies.find((c: { companyName: string }) => c.companyName === 'Fastighet AB Hemporten K').companyId;
  id.other = me.body.companies.find((c: { companyName: string }) => c.companyName !== 'Fastighet AB Hemporten K').companyId;
  await agent.post('/auth/switch-company').send({ companyId: id.company }).expect(200);

  const p = await agent.post('/properties').send({ name: 'Kornet', designation: 'Malmö Kornet 6', category: 'commercial', addressLine: 'Korngatan 6' }).expect(201);
  const o = await agent.post('/objects').send({ propertyId: p.body.id, rentValidFrom: '2024-01-01', objectNr: '0101', type: 'commercial', areaM2: 120, monthlyRent: 15000 }).expect(201);
  const c = await agent.post('/customers').send({ kind: 'organization', name: 'Bageriet AB', email: 'info@bageriet.se', deliveryMethod: 'email' }).expect(201);
  const k = await agent.post('/contracts').send({ type: 'commercial', customerId: c.body.id, startDate: '2026-01-01', objectIds: [o.body.id] }).expect(201);
  id.contract = k.body.id;
});

afterAll(async () => {
  await stop();
});

describe('mallar', () => {
  it('visar inbyggda listor för lokal och bostad', async () => {
    const s = (await agent.get('/responsibility/standards').expect(200)).body;
    expect(s.map((x: { key: string }) => x.key)).toEqual(['commercial', 'residential']);
    expect(s[0].itemCount).toBeGreaterThan(20);
  });

  it('skapar en mall från den inbyggda listan och gör den förvald för lokaler', async () => {
    const t = await agent.post('/responsibility/templates').send({ name: 'Butik', contractType: 'commercial', fromStandard: 'commercial', isDefault: true }).expect(201);
    id.template = t.body.id;
    expect(t.body).toMatchObject({ name: 'Butik', isDefault: true, companyId: id.company });
    expect(t.body.items[0]).toMatchObject({ category: 'Byggnad och ytskikt', item: 'Yttertak, fasad och bärande stomme', operation: 'landlord', maintenance: 'landlord' });
    // Samma namn två gånger går inte
    await agent.post('/responsibility/templates').send({ name: 'Butik' }).expect(409);
  });

  it('har bara en förvald mall per avtalstyp', async () => {
    const t = await agent.post('/responsibility/templates').send({ name: 'Kontor', contractType: 'commercial', isDefault: true }).expect(201);
    expect(t.body.items).toEqual([]);
    const all = (await agent.get('/responsibility/templates').expect(200)).body;
    expect(all.filter((x: { isDefault: boolean }) => x.isDefault).map((x: { name: string }) => x.name)).toEqual(['Kontor']);
    await agent.patch(`/responsibility/templates/${id.template}`).send({ isDefault: true }).expect(200);
    const again = (await agent.get('/responsibility/templates').expect(200)).body;
    expect(again.filter((x: { isDefault: boolean }) => x.isDefault).map((x: { name: string }) => x.name)).toEqual(['Butik']);
    // Förvald kräver avtalstyp
    await agent.post('/responsibility/templates').send({ name: 'Utan typ', isDefault: true }).expect(400);
    await agent.delete(`/responsibility/templates/${t.body.id}`).expect(204);
  });

  it('sparar mallens rader i given ordning och validerar dem', async () => {
    const items = [
      { category: 'El', item: 'Belysning', operation: 'tenant', maintenance: 'tenant' },
      { category: 'Byggnad', item: 'Tak', operation: 'landlord', maintenance: 'landlord', note: 'Inklusive takavvattning' },
      { category: 'Byggnad', item: 'Fönsterputs', operation: 'tenant', maintenance: null },
    ];
    const t = await agent.put(`/responsibility/templates/${id.template}/items`).send({ items }).expect(200);
    expect(t.body.items.map((x: { item: string }) => x.item)).toEqual(['Belysning', 'Tak', 'Fönsterputs']);
    expect(t.body.items[2]).toMatchObject({ maintenance: null, note: null });
    const bad = await agent.put(`/responsibility/templates/${id.template}/items`).send({ items: [{ category: '', item: 'X', operation: 'someone' }] }).expect(400);
    expect(bad.body.fields.map((f: { path: string }) => f.path)).toEqual(expect.arrayContaining(['items.0.category', 'items.0.operation']));
  });
});

describe('listan på avtalet', () => {
  it('föreslår bolagets förvalda mall för avtalstypen', async () => {
    const r = (await agent.get(`/contracts/${id.contract}/responsibility`).expect(200)).body;
    expect(r).toMatchObject({ items: [], suggestedTemplate: { id: id.template, name: 'Butik' }, suggestedStandard: 'commercial' });
  });

  it('hämtar rader från mallen och lägger till från den inbyggda listan', async () => {
    const r = (await agent.post(`/contracts/${id.contract}/responsibility/apply`).send({ templateId: id.template }).expect(200)).body;
    expect(r.items).toHaveLength(3);
    const all = (await agent.post(`/contracts/${id.contract}/responsibility/apply`).send({ standard: 'commercial', mode: 'append' }).expect(200)).body;
    expect(all.items.length).toBeGreaterThan(20);
    expect(all.items[0].item).toBe('Belysning');
    // Ersätt tar bort det som fanns
    const again = (await agent.post(`/contracts/${id.contract}/responsibility/apply`).send({ templateId: id.template, mode: 'replace' }).expect(200)).body;
    expect(again.items).toHaveLength(3);
  });

  it('ändrar listan på avtalet utan att mallen påverkas', async () => {
    const cur = (await agent.get(`/contracts/${id.contract}/responsibility`).expect(200)).body;
    const items = [...cur.items, { category: 'Övrigt', item: 'Fettavskiljare', operation: 'tenant', maintenance: 'tenant', note: 'Tömning varje kvartal' }];
    items[0] = { ...items[0], operation: 'landlord' };
    const r = (await agent.put(`/contracts/${id.contract}/responsibility`).send({ items }).expect(200)).body;
    expect(r.items).toHaveLength(4);
    expect(r.items[0].operation).toBe('landlord');
    expect(r.updatedBy).toBe('Administratör');
    const t = (await agent.get(`/responsibility/templates/${id.template}`).expect(200)).body;
    expect(t.items[0].operation).toBe('tenant');
  });

  it('sparar avtalets lista som ny mall', async () => {
    const t = await agent.post('/responsibility/templates').send({ name: 'Bageri', contractType: 'commercial', fromContractId: id.contract }).expect(201);
    expect(t.body.items.map((x: { item: string }) => x.item)).toContain('Fettavskiljare');
  });

  it('loggar ändringar på aktiva avtal', async () => {
    await agent.post(`/contracts/${id.contract}/activate`).send({}).expect(201);
    await agent.post(`/contracts/${id.contract}/responsibility/apply`).send({ standard: 'commercial' }).expect(200);
    const k = (await agent.get(`/contracts/${id.contract}`).expect(200)).body;
    expect(k.events.map((e: { description: string }) => e.description)).toContain('Gränsdragningslistan hämtades från mallen Standard lokal');
  });

  it('skriver ut listan som bilaga och sist i hyresavtalet', async () => {
    const pdf = await agent.get(`/contracts/${id.contract}/gransdragning.pdf`).buffer(true).parse(binary).expect(200);
    expect(pdf.headers['content-type']).toBe('application/pdf');
    expect((pdf.body as Buffer).subarray(0, 4).toString()).toBe('%PDF');
    const plain = await agent.get(`/contracts/${id.contract}/pdf`).buffer(true).parse(binary).expect(200);
    // Avtalet med bilaga har fler sidor än bilagan ensam
    expect(pages(plain.body)).toBeGreaterThan(pages(pdf.body));
  });

  it('kan inte ändra ett annat bolags avtal eller använda dess mall', async () => {
    await agent.post('/auth/switch-company').send({ companyId: id.other }).expect(200);
    await agent.put(`/contracts/${id.contract}/responsibility`).send({ items: [] }).expect(404);
    await agent.post('/responsibility/templates').send({ name: 'Kopia', fromTemplateId: id.template }).expect(400);
    await agent.post('/auth/switch-company').send({ companyId: id.company }).expect(200);
  });
});

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function binary(res: any, cb: (err: Error | null, body: Buffer) => void) {
  const chunks: Buffer[] = [];
  res.on('data', (c: Buffer) => chunks.push(c));
  res.on('end', () => cb(null, Buffer.concat(chunks)));
}

function pages(buf: Buffer) {
  return (buf.toString('latin1').match(/\/Type \/Page\b/g) ?? []).length;
}
