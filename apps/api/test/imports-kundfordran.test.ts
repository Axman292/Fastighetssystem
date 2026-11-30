import type { INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { login, startApp } from './helpers';
import { bilplatserMedHyresgaster, bostader, fakturorMedRader, type FakeInvoice } from './fixtures/dinhyresvard';

/**
 * Start i produktion: register och obetalda avier läses in från Hogia DinHyresvärd.
 * Obetalda avier blir ingående kundfordran. De kan betalas och påminnas här men
 * bokförs aldrig en gång till, och betalda avier läses inte in alls.
 * Allt är påhittat: namn, nummer, adresser och belopp.
 */
let app: INestApplication;
let stop: () => Promise<void>;
let agent: Awaited<ReturnType<typeof login>>;
let company: string;

const CO = 'P Dahlqvist Förvaltning AB';

const register = async () => ({
  bostader: await bostader([
    { nr: '20001', address: 'Testgatan 1 A LGH 11, 223 52 Lund', rent: 8000, property: 'Testgården 1', company: CO, tenant: 'Testhotellet AB', email: 'hotell@example.se', start: '2025-07-01', contractRent: 18000 },
    { nr: '20002', address: 'Testgatan 1 A LGH 12, 223 52 Lund', rent: 10000, property: 'Testgården 1', company: CO, tenant: 'Testhotellet AB', email: 'hotell@example.se', start: '2025-07-01', contractRent: 0 },
    { nr: '20003', address: 'Testgatan 1 B LGH 13, 223 52 Lund', rent: 9000, property: 'Testgården 1', company: CO, tenant: 'Anna Testsson', tenantId: '19121212-1212', email: 'anna@example.se', start: '2024-02-01', contractRent: 9000 },
  ]),
  bilplatser: await bilplatserMedHyresgaster([
    { nr: 'T-P1', address: 'Testgatan 1, 223 52 Lund', place: 'P-Plats 1', rent: 500, company: CO, tenant: 'Anna Testsson', tenantId: '19121212-1212', email: 'anna@example.se', start: '2025-01-01', contractNr: 'T-P1-01' },
    { nr: 'T-P2', address: 'Testgatan 1, 223 52 Lund', place: 'P-Plats 2', rent: 500, company: CO, tenant: 'David Testberg', email: 'david@example.se', start: '2025-03-01', contractNr: 'T-P2-01' },
    { nr: 'T-P3', address: 'Testgatan 1, 223 52 Lund', place: 'P-Plats 3', rent: 500, company: CO },
  ]),
});

const invoices: FakeInvoice[] = [
  // Betald: läses inte in
  { nr: 880001, company: CO, customer: 'Anna Testsson', customerId: '19121212-1212', date: '2026-10-25', due: '2026-10-31', from: '2026-11-01', to: '2026-11-30', remaining: 0, ocr: '2500880001000001', object: '20003', lines: [{ article: 'ART01', text: 'Hyra lägenhet', net: 9000 }] },
  // Obetald, två rader, påminnelse skickad i Hogia
  {
    nr: 880002, company: CO, customer: 'Anna Testsson', customerId: '19121212-1212', email: 'anna@example.se', date: '2026-11-25', due: '2026-11-30', from: '2026-12-01', to: '2026-12-31',
    remaining: 9500, ocr: '2500880002000002', object: '20003', contractNr: '20003-04', reminder: '2026-12-10',
    lines: [{ article: 'ART01', text: 'Hyra lägenhet', net: 9000 }, { article: 'ART24', text: 'Hyra p-plats', net: 500 }],
  },
  // Delvis betald blockhyra med öresavrundning
  {
    nr: 880003, company: CO, customer: 'Testhotellet AB', email: 'hotell@example.se', date: '2026-11-25', due: '2026-11-30', from: '2026-12-01', to: '2026-12-31',
    remaining: 8000, ocr: '2500880003000003', object: '20001', rounding: -0.26,
    lines: [{ article: 'ART01', text: 'Hyra lägenhet', net: 8000.26 }, { article: 'ART01', text: 'Hyra lägenhet', net: 10000 }],
  },
  // P-plats hos en hyresgäst som bara finns i bilplatsfilen
  { nr: 880004, company: CO, customer: 'David Testberg', email: 'david@example.se', date: '2026-11-25', due: '2026-11-30', from: '2026-12-01', to: '2026-12-31', remaining: 500, ocr: '2500880004000004', object: 'T-P2', lines: [{ article: 'ART24', text: 'Hyra p-plats', net: 500 }] },
  // Kreditfaktura som inte är avräknad: tillgodo
  { nr: 880005, company: CO, customer: 'Anna Testsson', customerId: '19121212-1212', type: 'Kreditfaktura', date: '2026-11-20', due: '2026-11-20', remaining: -1000, ocr: '2500880005000005', object: '20003', lines: [{ article: 'ART01', text: 'Hyresrabatt', net: -1000 }] },
  // Momspliktig faktura till en kund som bara finns i fakturafilen
  { nr: 880006, company: CO, customer: 'Erik Testström', email: 'erik@example.se', address: 'Erik Testström, Provvägen 2, 211 11 Malmö', type: 'Allmänfaktura', date: '2026-11-15', due: '2026-12-15', remaining: 1250, ocr: '2500880006000006', lines: [{ article: 'ART30', text: 'Vidarefakturerad reparation', net: 1000, vat: 250 }] },
  // Annat bolag
  { nr: 880007, company: 'Annat Bolag AB', customer: 'Någon Annan', date: '2026-11-25', due: '2026-11-30', remaining: 700, ocr: '2500880007000007', lines: [{ article: 'ART01', text: 'Hyra', net: 700 }] },
];

async function rows(batch: string, entity: string) {
  return (await agent.get(`/imports/${batch}/rows?entity=${entity}`).expect(200)).body.rows as any[];
}

beforeAll(async () => {
  ({ app, stop } = await startApp('fastighet_test_import_kundfordran'));
  agent = await login(app);
  const me = await agent.get('/auth/me').expect(200);
  company = me.body.companies.find((c: { companyName: string }) => c.companyName === CO).companyId;
  await agent.post('/auth/switch-company').send({ companyId: company }).expect(200);
});

afterAll(async () => stop());

describe('start från Hogia: register och ingående kundfordran', () => {
  let batch: string;
  const invoiceId: Record<number, string> = {};

  it('känner igen bilplatser med hyresgäster och rapporten Fakturor med fakturarader', async () => {
    batch = (await agent.post('/imports').send({ name: 'Start från Hogia', sourceSystem: 'dinhyresvard' }).expect(201)).body.id;
    const r = await register();
    const up = await agent
      .post(`/imports/${batch}/files`)
      .attach('files', r.bostader, 'Bostäder.xlsx')
      .attach('files', r.bilplatser, 'Bilplatser.xlsx')
      .attach('files', await fakturorMedRader(invoices), 'Fakturor med fakturarader.xlsx')
      .expect(200);
    expect(up.body.files.map((x: any) => x.tables[0].label)).toEqual([
      'Bostäder med hyresgäster och kontrakt (DinHyresvärd)',
      'Bilplatser med hyresgäster och kontrakt (DinHyresvärd)',
      'Obetalda avier och fakturor, ingående kundfordran (DinHyresvärd)',
    ]);
  });

  it('kontrollerar: betalda hoppas över, rader slås ihop, kredit blir tillgodo', async () => {
    const v = (await agent.post(`/imports/${batch}/validate`).expect(200)).body;
    // 880002, 880003, 880004, 880005 (tillgodo), 880006 nya. 880007 annat bolag. 880001 betald och inte med alls.
    expect(v.perEntity.invoice).toMatchObject({ new: 5, error: 0, skipped: 1 });
    const inv = await rows(batch, 'invoice');
    expect(inv.find((r) => r.label === 'Faktura 880001')).toBeUndefined();
    const i2 = inv.find((r) => r.label === 'Faktura 880002');
    expect(i2.issues.map((x: any) => x.message)).toEqual(expect.arrayContaining(['Påminnelse skickad i Hogia 2026-12-10', 'Kontrakt 20003-04 i Hogia']));
    const i3 = inv.find((r) => r.label === 'Faktura 880003');
    expect(i3.issues.map((x: any) => x.message.replace(/\s/g, ' '))).toContain('Delvis betald: 10 000 kr betalt, 8 000 kr kvar');
    const i5 = inv.find((r) => r.label === 'Faktura 880005');
    expect(i5.issues[0].message).toMatch(/tillgodohavande/);
    // Kunder: Anna (bostad + p-plats + fakturor), Testhotellet, David (p-plats), Erik (bara faktura)
    const cust = await rows(batch, 'customer');
    expect(cust.filter((c) => c.status === 'new').map((c) => c.label).sort()).toEqual(['Anna Testsson', 'David Testberg', 'Erik Testström', 'Testhotellet AB']);
    expect(cust.find((c) => c.label === 'Erik Testström').data).toMatchObject({ addressLine: 'Provvägen 2', postalCode: '211 11', city: 'Malmö' });
    // Avtal: blockavtal, Annas lägenhet och två p-platsavtal med Hogias kontraktsnummer. T-P3 är vakant.
    const contracts = await rows(batch, 'contract');
    expect(contracts).toHaveLength(4);
  });

  it('testimport visar kundfordran utan att spara', async () => {
    const t = (await agent.post(`/imports/${batch}/test`).expect(200)).body;
    expect(t.result.errors).toEqual([]);
    // 9 500 + 8 000 + 500 + 1 250 kvar att betala. Tillgodo på 1 000 är en betalning.
    expect(t.reconciliation.batch).toMatchObject({ unpaidInvoices: 4, receivablesOre: 1_925_000 });
    const s = (await agent.get('/invoices?pageSize=100').expect(200)).body;
    expect(s.rows ?? s).toHaveLength(0);
  });

  it('skarp import: avierna är utfärdade med Hogias nummer och OCR, kopplade till avtal', async () => {
    const c = (await agent.post(`/imports/${batch}/commit`).expect(200)).body;
    expect(c.result.errors).toEqual([]);
    expect(c.result.created.invoice).toBe(5);
    for (const r of await rows(batch, 'invoice')) {
      const nr = Number(r.label.replace('Faktura ', ''));
      if (r.status !== 'skipped') invoiceId[nr] = r.targetId;
    }
    const d2 = (await agent.get(`/invoices/${invoiceId[880002]}`).expect(200)).body;
    expect(d2).toMatchObject({ invoiceNr: 880002, ocr: '2500880002000002', status: 'issued', legacy: true, totalOre: 950_000, balanceOre: 950_000, kind: 'rent_notice' });
    expect(d2.contractId).toBeTruthy();
    expect(d2.lines.map((l: any) => [l.description, l.article])).toEqual([
      ['Hyra lägenhet', 'rent'],
      ['Hyra p-plats', 'parking'],
    ]);
    const d3 = (await agent.get(`/invoices/${invoiceId[880003]}`).expect(200)).body;
    expect(d3).toMatchObject({ totalOre: 1_800_000, balanceOre: 800_000, paidOre: 1_000_000 });
    const d4 = (await agent.get(`/invoices/${invoiceId[880004]}`).expect(200)).body;
    expect(d4.contractId).toBeTruthy();
    const d6 = (await agent.get(`/invoices/${invoiceId[880006]}`).expect(200)).body;
    expect(d6).toMatchObject({ kind: 'invoice', vatOre: 25_000, totalOre: 125_000 });
    expect(d6.lines[0].vatRateBp).toBe(2500);
  });

  it('ingående kundfordran bokförs inte igen, men nya betalningar bokförs', async () => {
    const pv = async () => (await agent.get('/accounting/sie/preview?from=2026-01-01&to=2026-12-31').expect(200)).body;
    const before = await pv();
    expect(before.vouchers ?? []).toHaveLength(0);
    // Anna betalar sin december-avi
    const anna = (await agent.get(`/invoices/${invoiceId[880002]}`).expect(200)).body.customerId;
    await agent.post('/payments').send({ customerId: anna, amount: 9500, paymentDate: '2026-12-01', method: 'other', allocate: true }).expect(201);
    const after = await pv();
    expect(after.vouchers.map((v: any) => v.kind)).toEqual(['payment']);
    const d2 = (await agent.get(`/invoices/${invoiceId[880002]}`).expect(200)).body;
    expect(d2.balanceOre).toBe(0);
    // Moms och aviseringsjournal räknar bara egna avier
    const vat = (await agent.get('/reports/moms?from=2026-11-01&to=2026-11-30').expect(200)).body;
    expect(JSON.stringify(vat)).not.toContain('25000');
  });

  it('samma filer igen ger inga dubbletter', async () => {
    const copy = (await agent.post(`/imports/${batch}/copy`).expect(200)).body.id;
    const v = (await agent.post(`/imports/${copy}/validate`).expect(200)).body;
    expect(v.perEntity.invoice.new ?? 0).toBe(0);
    expect(v.perEntity.customer.new ?? 0).toBe(0);
    expect(v.perEntity.contract.new ?? 0).toBe(0);
    // Avin som betalats här efter importen syns som skillnad mot filen
    const i2 = (await rows(copy, 'invoice')).find((r) => r.label === 'Faktura 880002');
    expect(i2.issues.map((x: any) => x.message.replace(/\s/g, ' '))).toContain('Kvar att betala skiljer sig: 0 kr i systemet, 9 500 kr i filen');
  });

  it('stoppar ett Hogia-nummer som redan används av en egen faktura', async () => {
    const b = (await agent.post('/imports').send({ name: 'Ny export', sourceSystem: 'dinhyresvard' }).expect(201)).body.id;
    // Systemets nästa egna nummer är 880007. Låtsas att den numret redan finns som egen faktura.
    const anna = (await agent.get(`/invoices/${invoiceId[880002]}`).expect(200)).body.customerId;
    const own = (
      await agent
        .post('/invoices')
        .send({ customerId: anna, invoiceDate: '2026-11-28', dueDate: '2026-12-28', lines: [{ description: 'Nyckel', article: 'other', quantity: 1, unitPrice: 100, vatRateBp: 0 }] })
    ).body;
    if (own.id) await agent.post(`/invoices/${own.id}/issue`);
    const nr = (await agent.get(`/invoices/${own.id}`)).body.invoiceNr;
    expect(nr).toBe(880007);
    await agent
      .post(`/imports/${b}/files`)
      .attach('files', await fakturorMedRader([{ nr: 880007, company: CO, customer: 'Anna Testsson', customerId: '19121212-1212', date: '2026-11-28', due: '2026-12-28', remaining: 300, ocr: '2500880007000099', lines: [{ article: 'ART01', text: 'Hyra', net: 300 }] }]), 'Fakturor.xlsx')
      .expect(200);
    await agent.post(`/imports/${b}/validate`).expect(200);
    const r = (await rows(b, 'invoice'))[0];
    expect(r.status).toBe('error');
    expect(r.issues.map((x: any) => x.message)).toContain('Fakturanummer 880007 används redan av en faktura som skapats i det här systemet');
  });
});
