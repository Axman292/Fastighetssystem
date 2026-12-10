import type { INestApplication } from '@nestjs/common';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildBgMax } from '../src/payments/bgmax';
import { buildCamt054 } from '../src/payments/camt';
import { namesMatchStrict } from '../src/payments/payment-store';
import { login, startApp } from './helpers';

/**
 * QA: inbetalningsfiler i kantfall. Det befintliga `payments.test.ts` och `bank-fetch.test.ts`
 * täcker normalflödet. Här provas det som kan ge fel pengar: OCR från ett annat bolag i koncernen,
 * uttag och återföringar, samma transaktion två gånger i samma fil, betalning på en redan betald
 * eller krediterad faktura, en faktura som betalas manuellt mellan inläsning och bokföring,
 * och trasiga eller elaka filer.
 */

let app: INestApplication;
let stop: () => Promise<void>;
let agent: Awaited<ReturnType<typeof login>>;
let db: Client;
let companyA: string;
let companyB: string;
const inv: Record<string, { id: string; ocr: string; totalOre: number; customerId: string }> = {};

const upload = (text: string, name: string) => agent.post('/bank-files').attach('file', Buffer.from(text, 'latin1'), name);
const balance = async (invoiceId: string) => (await agent.get(`/invoices/${invoiceId}`).expect(200)).body.balanceOre as number;
const unallocatedFor = async (customerId: string) =>
  Number((await db.query('select coalesce(sum(unallocated_ore),0)::bigint s from payment_balance where customer_id = $1', [customerId])).rows[0].s);

async function setupCompany(companyId: string, bankgiro: string, tag: string, customers: string[]) {
  await agent.patch(`/companies/${companyId}`).send({ bankgiro, invoiceEmail: `hyror-${tag}@qa.test` }).expect(200);
  await agent.post('/auth/switch-company').send({ companyId }).expect(200);
  const p = await agent.post('/properties').send({ name: `QA Bank ${tag}`, designation: `Eslöv Bank ${tag}`, category: 'residential' }).expect(201);
  for (const [i, name] of customers.entries()) {
    const o = await agent
      .post('/objects')
      .send({ propertyId: p.body.id, rentValidFrom: '2024-01-01', objectNr: `${tag}${i + 1}`, type: 'apartment', areaM2: 50, monthlyRent: 7000 + i * 100 })
      .expect(201);
    const c = await agent.post('/customers').send({ kind: 'person', name, email: `${tag}${i}@qa.test` }).expect(201);
    const k = await agent.post('/contracts').send({ type: 'residential', customerId: c.body.id, startDate: '2026-12-01', objectIds: [o.body.id] }).expect(201);
    await agent.post(`/contracts/${k.body.id}/activate`).send({}).expect(201);
  }
  for (const [month, invoiceDate] of [['2027-01', '2026-12-10'], ['2027-02', '2027-01-10']]) {
    const run = await agent.post('/billing-runs').send({ periodMonth: month, invoiceDate }).expect(201);
    const d = await agent.get(`/billing-runs/${run.body.id}`).expect(200);
    await agent.post(`/billing-runs/${run.body.id}/approve`).send({ fingerprint: d.body.fingerprint, acknowledgeWarnings: true }).expect(201);
  }
  const list = (await agent.get('/invoices').expect(200)).body as { id: string; ocr: string; totalOre: number; customerId: string; customerName: string; periodFrom: string; companyId: string }[];
  for (const i of list.filter((x) => x.companyId === companyId)) inv[`${tag}:${i.customerName}:${i.periodFrom.slice(5, 7)}`] = i;
}

beforeAll(async () => {
  process.env.OUTBOX_DIR = mkdtempSync(join(tmpdir(), 'qa-bank-'));
  for (const k of ['BREVO_API_KEY', 'SMTP_HOST']) delete process.env[k];
  ({ app, stop } = await startApp('fastighet_test_qa_bankfiler'));
  db = new Client({ connectionString: process.env.DATABASE_URL });
  await db.connect();
  agent = await login(app);
  const me = await agent.get('/auth/me').expect(200);
  const companies = me.body.companies as { companyId: string; companyName: string }[];
  companyA = companies.find((c) => c.companyName === 'Fastighet AB Hemporten K')!.companyId;
  companyB = companies.find((c) => c.companyId !== companyA)!.companyId;
  await setupCompany(companyB, '5050-1063', 'B', ['Berit Bolagsson']);
  await setupCompany(companyA, '5050-1055', 'A', ['Anna Ocrsson', 'Bo Betald', 'Cilla Kredit', 'Dan Manuell']);
});

afterAll(async () => {
  await db.end();
  await stop();
});

describe('inbetalningsfiler i kantfall', () => {
  it('en fil matchas bara mot bolagets egna fakturor, även när OCR-numret finns i ett annat bolag', async () => {
    // OCR-nummer räknas per bolag, så samma nummer finns i flera bolag (se BUG-013).
    const b = inv['B:Berit Bolagsson:01'];
    const sameInA = (await db.query(`select id, company_id from invoice where ocr = $1 and company_id = $2`, [b.ocr, companyA])).rows[0];
    const r = await upload(buildCamt054({ bankgiro: '5050-1055', date: '2027-01-05', payments: [{ reference: b.ocr, amountOre: 100, name: 'Berit Bolagsson', serial: 'X1' }] }), 'annat-bolag.xml');
    expect(r.status).toBe(201);
    const f = (await agent.get(`/bank-files/${r.body.id}`).expect(200)).body;
    expect(f.companyId).toBe(companyA);
    expect(f.transactions[0].invoiceId).toBe(sameInA?.id ?? null);
    // Fakturan i bolag B rörs aldrig av en fil till bolag A:s bankgiro
    await agent.delete(`/bank-files/${r.body.id}`).expect(204);
    expect(await balance(b.id)).toBe(b.totalOre);
  });

  it('uttag och återföring bokförs aldrig som inbetalning, och samma transaktion två gånger i samma fil blir en dubblett', async () => {
    const a = inv['A:Anna Ocrsson:01'];
    const r = await upload(
      buildCamt054({
        bankgiro: '5050-1055',
        date: '2027-01-06',
        payments: [
          { reference: a.ocr, amountOre: 50_000, serial: 'D1', debit: true },
          { reference: a.ocr, amountOre: 100_000, name: 'Anna Ocrsson', serial: 'S1' },
          { reference: a.ocr, amountOre: 100_000, name: 'Anna Ocrsson', serial: 'S1' },
        ],
      }),
      'uttag.xml',
    );
    expect(r.status).toBe(201);
    const f = (await agent.get(`/bank-files/${r.body.id}`).expect(200)).body;
    expect(f.paymentCount).toBe(2);
    expect(f.transactions.map((t: { kind: string; status: string }) => [t.kind, t.status])).toEqual([
      ['deduction', 'unmatched'],
      ['payment', 'matched'],
      ['payment', 'duplicate'],
    ]);
    const res = await agent.post(`/bank-files/${r.body.id}/book`).expect(201);
    expect(res.body).toEqual({ booked: 1, unmatched: 1 });
    expect(await balance(a.id)).toBe(a.totalOre - 100_000);
  });

  it('betalning på en redan betald faktura blir tillgodo på kunden, aldrig överbetalning', async () => {
    const b = inv['A:Bo Betald:01'];
    await agent.post(`/invoices/${b.id}/payments`).send({ amount: b.totalOre / 100, paymentDate: '2027-01-02' }).expect(201);
    const r = await upload(buildCamt054({ bankgiro: '5050-1055', date: '2027-01-07', payments: [{ reference: b.ocr, amountOre: b.totalOre, name: 'Bo Betald', serial: 'P2' }] }), 'betald.xml');
    await agent.post(`/bank-files/${r.body.id}/book`).expect(201);
    expect(await balance(b.id)).toBe(0);
    // Pengarna går till nästa obetalda avi eller ligger kvar som tillgodo, inget försvinner
    const next = inv['A:Bo Betald:02'];
    expect(next.totalOre - (await balance(next.id)) + (await unallocatedFor(b.customerId))).toBe(b.totalOre);
  });

  it('betalning med OCR för en krediterad faktura blir tillgodo på kunden', async () => {
    const c = inv['A:Cilla Kredit:01'];
    await agent.post(`/invoices/${c.id}/credit`).send({ reason: 'QA bank' }).expect(201);
    // Dra ifrån det som en senare avi kan ha tagit
    const r = await upload(buildCamt054({ bankgiro: '5050-1055', date: '2027-01-08', payments: [{ reference: c.ocr, amountOre: c.totalOre, name: 'Cilla Kredit', serial: 'K1' }] }), 'krediterad.xml');
    await agent.post(`/bank-files/${r.body.id}/book`).expect(201);
    expect(await balance(c.id)).toBe(0);
    const next = inv['A:Cilla Kredit:02'];
    expect(c.totalOre - (next.totalOre - (await balance(next.id)))).toBe(await unallocatedFor(c.customerId));
    const neg = (await db.query(`select invoice_id from invoice_balance where balance_ore < 0`)).rows;
    expect(neg).toEqual([]);
  });

  it('faktura som betalas manuellt mellan inläsning och bokföring blir inte överbetald', async () => {
    const d = inv['A:Dan Manuell:01'];
    const r = await upload(buildCamt054({ bankgiro: '5050-1055', date: '2027-01-09', payments: [{ reference: d.ocr, amountOre: d.totalOre, name: 'Dan Manuell', serial: 'M1' }] }), 'manuell.xml');
    await agent.post(`/invoices/${d.id}/payments`).send({ amount: d.totalOre / 100, paymentDate: '2027-01-08', method: 'swish' }).expect(201);
    await agent.post(`/bank-files/${r.body.id}/book`).expect(201);
    expect(await balance(d.id)).toBe(0);
    const paid = Number((await db.query('select coalesce(sum(amount_ore),0)::bigint s from payment where customer_id = $1', [d.customerId])).rows[0].s);
    expect(paid).toBe(2 * d.totalOre);
    const next = inv['A:Dan Manuell:02'];
    expect(next.totalOre - (await balance(next.id)) + (await unallocatedFor(d.customerId))).toBe(d.totalOre);
  });

  it('trasiga och elaka filer ger ett begripligt fel, aldrig 500', async () => {
    const cases: [string, string][] = [
      ['tom.txt', ' '],
      ['skrap.txt', 'hej hopp detta är ingen bankfil'],
      ['binar.bin', '\u0000\u0001\u0002ÿ'.repeat(500)],
      ['trasig.xml', '<?xml version="1.0"?><Document><BkToCstmrDbtCdtNtfctn><Ntfctn>'],
      [
        'entiteter.xml',
        '<?xml version="1.0"?><!DOCTYPE d [<!ENTITY a "aaaaaaaaaa"><!ENTITY b "&a;&a;&a;&a;&a;&a;&a;&a;&a;&a;"><!ENTITY c "&b;&b;&b;&b;&b;&b;&b;&b;&b;&b;">]><Document xmlns="urn:iso:std:iso:20022:tech:xsd:camt.054.001.08"><BkToCstmrDbtCdtNtfctn><GrpHdr><MsgId>&c;</MsgId></GrpHdr></BkToCstmrDbtCdtNtfctn></Document>',
      ],
      ['negativ.xml', buildCamt054({ bankgiro: '5050-1055', date: '2027-01-10', payments: [{ amountOre: 100 }] }).replace(/>1\.00</g, '>-1.00<')],
      ['valuta.xml', buildCamt054({ bankgiro: '5050-1055', date: '2027-01-10', payments: [{ amountOre: 100 }] }).replace(/Ccy="SEK"/g, 'Ccy="EUR"')],
      ['bgmax-utan-slut.txt', buildBgMax({ bankgiro: '5050-1055', date: '2027-01-10', payments: [{ amountOre: 100 }] }).split('\r\n').slice(0, -2).join('\r\n')],
    ];
    for (const [name, text] of cases) {
      const started = Date.now();
      const r = await upload(text, name);
      expect([name, r.status]).toEqual([name, 400]);
      expect(typeof r.body.message).toBe('string');
      expect(Date.now() - started).toBeLessThan(5000);
    }
  });

  it('testfil från Bankgirot märks som testfil och kan inte bokföras (BUG-012, A4)', async () => {
    const a = inv['A:Anna Ocrsson:02'];
    const r = await upload(buildBgMax({ bankgiro: '5050-1055', date: '2027-01-11', test: true, payments: [{ reference: a.ocr, amountOre: 100, serial: '270111000001' }] }), 'test.txt');
    expect(r.status).toBe(201);
    const f = (await agent.get(`/bank-files/${r.body.id}`).expect(200)).body;
    expect(f.testFile).toBe(true);
    const book = await agent.post(`/bank-files/${r.body.id}/book`);
    expect(book.status).toBe(409);
    expect(book.body.message).toMatch(/testfil/);
    expect((await db.query('select count(*)::int n from payment where bank_transaction_id = $1', [f.transactions[0].id])).rows[0].n).toBe(0);
    await agent.delete(`/bank-files/${r.body.id}`).expect(204);
  });

  it('en transaktion utan bankens referens bokas aldrig automatiskt och en likadan i en annan fil flaggas (A4)', async () => {
    const a = inv['A:Anna Ocrsson:02'];
    const xml = (id: string) =>
      buildCamt054({ bankgiro: '5050-1055', date: '2027-01-12', messageId: id, payments: [{ reference: a.ocr, amountOre: 100, name: 'Anna Ocrsson' }] }).replace(
        /<AcctSvcrRef>[^<]*<\/AcctSvcrRef>/g,
        '',
      );
    const one = await upload(xml('NOREF1'), 'utan-ref-1.xml').expect(201);
    const t1 = (await agent.get(`/bank-files/${one.body.id}`).expect(200)).body.transactions[0];
    expect(t1).toMatchObject({ status: 'unmatched', invoiceId: a.id });
    expect(t1.note).toMatch(/ingen unik referens/);
    const two = await upload(xml('NOREF2'), 'utan-ref-2.xml').expect(201);
    const t2 = (await agent.get(`/bank-files/${two.body.id}`).expect(200)).body.transactions[0];
    expect(t2.status).toBe('unmatched');
    expect(t2.note).toMatch(/finns redan i en annan fil/);
    await agent.delete(`/bank-files/${one.body.id}`).expect(204);
    await agent.delete(`/bank-files/${two.body.id}`).expect(204);
  });

  it('fakturanummer i fritexten bokas automatiskt bara när hela namnet stämmer (A4)', async () => {
    const a = inv['A:Anna Ocrsson:02'];
    const nr = (await db.query('select invoice_nr from invoice where id = $1', [a.id])).rows[0].invoice_nr;
    const r = await upload(
      buildCamt054({
        bankgiro: '5050-1055',
        date: '2027-01-13',
        payments: [
          { text: `Hyra ${nr}`, amountOre: 100, name: 'Erik Ocrsson', serial: 'NAMN1' },
          { text: `Hyra ${nr}`, amountOre: 100, name: 'OCRSSON ANNA', serial: 'NAMN2' },
        ],
      }),
      'namn.xml',
    ).expect(201);
    const tx = (await agent.get(`/bank-files/${r.body.id}`).expect(200)).body.transactions;
    expect(tx[0]).toMatchObject({ status: 'unmatched', invoiceId: a.id });
    expect(tx[0].note).toMatch(/bara en del av namnet/);
    expect(tx[1]).toMatchObject({ status: 'matched', invoiceId: a.id });
    await agent.delete(`/bank-files/${r.body.id}`).expect(204);
  });

  it('jämför namn strängt för automatisk bokning', () => {
    expect(namesMatchStrict('ANDERSSON ANNA', 'Anna Andersson')).toBe(true);
    expect(namesMatchStrict('Anna Andersson', 'Anna Maria Andersson')).toBe(true);
    expect(namesMatchStrict('ROBOTBOLAGET I HÖÖR AB', 'Robotbolaget AB')).toBe(true);
    expect(namesMatchStrict('Erik Andersson', 'Anna Andersson')).toBe(false);
    expect(namesMatchStrict('Andersson', 'Anna Andersson')).toBe(false);
    expect(namesMatchStrict(null, 'Anna Andersson')).toBe(false);
  });

  it('reskontran går ihop efter alla filer', async () => {
    const t = (
      await db.query(
        `select (select coalesce(sum(amount_ore),0) from payment)::bigint betalt,
                (select coalesce(sum(amount_ore),0) from payment_allocation)::bigint fordelat,
                (select coalesce(sum(unallocated_ore),0) from payment_balance)::bigint ej,
                (select coalesce(sum(amount_ore),0) from payment_refund)::bigint aterbetalt`,
      )
    ).rows[0];
    expect(Number(t.betalt)).toBe(Number(t.fordelat) + Number(t.ej) + Number(t.aterbetalt));
    const booked = Number((await db.query(`select count(*)::int n from bank_transaction where status = 'booked'`)).rows[0].n);
    const payments = Number((await db.query(`select count(*)::int n from payment where bank_transaction_id is not null`)).rows[0].n);
    expect(payments).toBe(booked);
  });
});
