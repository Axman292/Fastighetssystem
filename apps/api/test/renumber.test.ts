import type { INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { apartmentNumber, checkRenumber, deriveShortCode, shortCodes, suggestNumbers } from '../src/properties/renumber';
import { login, startApp } from './helpers';

/**
 * Logiska objektsnummer: förslag (BANK-1001, BANK-P01 ...), byte i ett svep,
 * historik med tidigare nummer och att importen hittar objekt på gamla nummer.
 */
describe('förslag på objektsnummer', () => {
  it('tar kortnamn från gatunamnet och hoppar över väderstreck', () => {
    expect(deriveShortCode({ name: 'Bankgatan 18', addressLine: null })).toBe('BANK');
    expect(deriveShortCode({ name: 'Hotellet', addressLine: 'Norra Skolgatan 24' })).toBe('SKOL');
    expect(deriveShortCode({ name: 'Råbygatan 10', addressLine: null })).toBe('RABY');
    expect(deriveShortCode({ name: 'Östergården', addressLine: null })).toBe('OSTE');
  });

  it('ger olika kortnamn när två fastigheter ligger på samma gata', () => {
    const codes = shortCodes([
      {
        id: 'a',
        companyId: 'c',
        name: 'Bankgatan 18',
        addressLine: null,
        shortCode: null,
      },
      {
        id: 'b',
        companyId: 'c',
        name: 'Bankgatan 20',
        addressLine: null,
        shortCode: null,
      },
      {
        id: 'd',
        companyId: 'c',
        name: 'Finngatan 5',
        addressLine: null,
        shortCode: 'FINN',
      },
    ]);
    expect([codes.get('a'), codes.get('b'), codes.get('d')]).toEqual(['BANK18', 'BANK20', 'FINN']);
  });

  it('hittar Lantmäteriets lägenhetsnummer i fält, adress och anteckningar', () => {
    const base = {
      apartmentNr: null,
      addressLine: null,
      description: null,
      objectNr: '10001',
    };
    expect(apartmentNumber({ ...base, apartmentNr: '1102' })).toBe('1102');
    expect(apartmentNumber({ ...base, apartmentNr: '11' })).toBeNull();
    expect(apartmentNumber({ ...base, addressLine: 'Amiralsgatan 64 LGH 1101' })).toBe('1101');
    expect(
      apartmentNumber({
        ...base,
        description: 'skatteverkets nummer 1003\n\nFÖRRÅD NR: 6',
      }),
    ).toBe('1003');
    expect(apartmentNumber({ ...base, objectNr: '7-1201' })).toBe('1201');
    expect(apartmentNumber({ ...base, objectNr: '1102' })).toBe('1102');
    expect(apartmentNumber(base)).toBeNull();
  });

  it('numrerar per typ i nuvarande ordning och flaggar saknade och dubbla lägenhetsnummer', () => {
    const props = [
      {
        id: 'p',
        companyId: 'c',
        name: 'Bankgatan 18',
        addressLine: 'Bankgatan 18',
        shortCode: null,
      },
    ];
    const o = (id: string, objectNr: string, type: string, apartmentNr: string | null = null) => ({
      id,
      companyId: 'c',
      propertyId: 'p',
      objectNr,
      type,
      apartmentNr,
      addressLine: null,
      description: null,
    });
    const s = suggestNumbers(props, [
      o('1', '10001', 'apartment', '1001'),
      o('2', '10002', 'apartment', '1001'),
      o('3', '10003', 'apartment'),
      o('4', '10030', 'parking'),
      o('5', '10029', 'parking'),
      o('6', '10010', 'storage'),
      o('7', '10011', 'office'),
      o('8', '10012', 'restaurant'),
    ]);
    const byId = Object.fromEntries(s.map((x) => [x.id, x]));
    expect(byId['1']).toMatchObject({ suggestedNr: 'BANK-1001', note: null });
    expect(byId['2'].suggestedNr).toBe('BANK-B01');
    expect(byId['2'].note).toContain('1001 används redan av 10001');
    expect(byId['3'].suggestedNr).toBe('BANK-B02');
    expect(byId['3'].note).toContain('saknas');
    expect(byId['5'].suggestedNr).toBe('BANK-P01');
    expect(byId['4'].suggestedNr).toBe('BANK-P02');
    expect(byId['6'].suggestedNr).toBe('BANK-F01');
    expect(byId['7'].suggestedNr).toBe('BANK-L01');
    expect(byId['8'].suggestedNr).toBe('BANK-L02');
  });

  it('upptäcker dubbletter mot objekt som inte byter nummer, men tillåter att två objekt byter med varandra', () => {
    const objs = [
      { id: 'a', companyId: 'c', objectNr: 'A' },
      { id: 'b', companyId: 'c', objectNr: 'B' },
      { id: 'x', companyId: 'other', objectNr: 'C' },
    ];
    expect(
      checkRenumber(objs, [
        { id: 'a', newNr: 'B' },
        { id: 'b', newNr: 'A' },
      ]),
    ).toEqual([]);
    expect(checkRenumber(objs, [{ id: 'a', newNr: 'b' }])[0].message).toContain('samma nummer som för B');
    expect(checkRenumber(objs, [{ id: 'a', newNr: 'C' }])).toEqual([]);
    expect(checkRenumber(objs, [{ id: 'a', newNr: ' ' }])[0].message).toBe('Nytt nummer saknas');
  });
});

describe('byt objektsnummer', () => {
  let app: INestApplication;
  let stop: () => Promise<void>;
  let agent: Awaited<ReturnType<typeof login>>;
  let propertyId: string;
  const ids: Record<string, string> = {};

  beforeAll(async () => {
    ({ app, stop } = await startApp('fastighet_test_objektsnummer'));
    agent = await login(app);
    const me = await agent.get('/auth/me').expect(200);
    const companyId = me.body.companies.find((c: { companyName: string }) => c.companyName === 'Fastighet AB Hemporten K').companyId;
    await agent.post('/auth/switch-company').send({ companyId }).expect(200);
    propertyId = (
      await agent
        .post('/properties')
        .send({
          name: 'Bankgatan 18',
          designation: 'Lund Trädgården 13',
          category: 'residential',
        })
        .expect(201)
    ).body.id;
    for (const [nr, type, apartmentNr] of [
      ['10001', 'apartment', '1001'],
      ['10002', 'apartment', null],
      ['10030', 'parking', null],
    ] as const) {
      ids[nr] = (
        await agent
          .post('/objects')
          .send({
            propertyId,
            objectNr: nr,
            type,
            apartmentNr,
            monthlyRent: 1000,
          })
          .expect(201)
      ).body.id;
    }
  });

  afterAll(async () => stop());

  it('visar förslag utan att ändra något', async () => {
    const res = await agent.post('/objects/renumber/preview').send({}).expect(200);
    expect(res.body.properties).toEqual([
      expect.objectContaining({
        id: propertyId,
        suggestedShortCode: 'BANK',
        shortCode: null,
      }),
    ]);
    const nr = Object.fromEntries(res.body.rows.map((r: { objectNr: string; suggestedNr: string }) => [r.objectNr, r.suggestedNr]));
    expect(nr).toEqual({
      '10001': 'BANK-1001',
      '10002': 'BANK-B01',
      '10030': 'BANK-P01',
    });

    const other = await agent
      .post('/objects/renumber/preview')
      .send({ shortCodes: { [propertyId]: 'bg18' } })
      .expect(200);
    expect(other.body.rows[0].suggestedNr).toBe('BG18-1001');
    await agent
      .post('/objects/renumber/preview')
      .send({ shortCodes: { [propertyId]: 'BG-18' } })
      .expect(400);
  });

  it('nekar dubbletter och ändrar då ingenting', async () => {
    const res = await agent
      .post('/objects/renumber')
      .send({ changes: [{ id: ids['10001'], newNr: '10030' }] })
      .expect(200);
    expect(res.body).toMatchObject({
      applied: false,
      problems: [{ id: ids['10001'] }],
    });
    expect((await agent.get(`/objects/${ids['10001']}`).expect(200)).body.objectNr).toBe('10001');
  });

  it('byter nummer i ett svep, sparar kortnamnet och tidigare nummer', async () => {
    const res = await agent
      .post('/objects/renumber')
      .send({
        changes: [
          { id: ids['10001'], newNr: 'BANK-1001' },
          { id: ids['10002'], newNr: 'BANK-1002' },
          { id: ids['10030'], newNr: 'BANK-P01' },
        ],
        shortCodes: { [propertyId]: 'BANK' },
      })
      .expect(200);
    expect(res.body).toMatchObject({ applied: true, changed: 3, problems: [] });

    const obj = (await agent.get(`/objects/${ids['10030']}`).expect(200)).body;
    expect(obj).toMatchObject({ objectNr: 'BANK-P01', formerNrs: ['10030'] });
    expect((await agent.get(`/properties/${propertyId}`).expect(200)).body.shortCode).toBe('BANK');

    // Sökning på det gamla numret hittar objektet
    const found = await agent.get('/objects').query({ q: '10030' }).expect(200);
    expect(found.body.map((o: { id: string }) => o.id)).toEqual([ids['10030']]);
  });

  it('låter två objekt byta nummer med varandra', async () => {
    await agent
      .post('/objects/renumber')
      .send({
        changes: [
          { id: ids['10001'], newNr: 'BANK-1002' },
          { id: ids['10002'], newNr: 'BANK-1001' },
        ],
      })
      .expect(200);
    expect((await agent.get(`/objects/${ids['10001']}`).expect(200)).body).toMatchObject({
      objectNr: 'BANK-1002',
      formerNrs: ['BANK-1001', '10001'],
    });
  });

  it('loggar även byte av nummer på objektets sida', async () => {
    await agent.patch(`/objects/${ids['10030']}`).send({ objectNr: 'BANK-P02' }).expect(200);
    expect((await agent.get(`/objects/${ids['10030']}`).expect(200)).body.formerNrs).toEqual(['BANK-P01', '10030']);
  });
});
