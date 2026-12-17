import type { INestApplication } from '@nestjs/common';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ocrValid, isBankDay } from '../src/billing/billing-rules';
import { buildCamt054 } from '../src/payments/camt';
import { login, startApp } from './helpers';

/**
 * A8 "testmånad": en hel månad (januari 2027) med påhittade hyresgäster, körd genom hela kedjan
 * precis som en riktig månad: avisering, inbetalningar från banken (camt.054), Autogiro, påminnelse
 * med avgift, dröjsmålsränta, kreditering och till sist SIE-filen till bokföringen.
 *
 * Varje belopp jämförs med ett facit som räknas HÄR, med egen enkel kod och svensk praxis, inte med
 * systemets funktioner. Till sist jämförs SIE-filens kontosummor med facit konto för konto, och
 * kundreskontran kund för kund.
 *
 * Sätt A8_UT=<mapp> för att spara SIE-filen och facit, för inläsning i en TESTKLIENT i Hogia
 * (aldrig i de riktiga böckerna).
 */

// ------------------------------------------------------------------ facit, egen kod

/** Avrundning till hela kronor, halva bort från noll. */
const krona = (ore: number) => (ore < 0 ? -Math.round(-ore / 100) : Math.round(ore / 100)) * 100;
const moms25 = (ore: number) => Math.round((ore * 25) / 100);
/** Belopp i kronor för texten i facit, t.ex. 1 234,50 */
const kr = (ore: number) => (ore / 100).toLocaleString('sv-SE', { minimumFractionDigits: 2 });
const dagar = (fran: string, till: string) => Math.round((Date.parse(till) - Date.parse(fran)) / 86_400_000);
/** Räntelagen: referensränta (2 %) + 8 procentenheter = 10 % per år, dag för dag på 365 dagar. */
const ranta = (kapitalOre: number, antalDagar: number) => Math.round((kapitalOre * 0.1 * antalDagar) / 365);

/** Hyresgästerna i testmånaden. Månadshyror i öre. */
const HYRA = {
  anna: 812_345 + 77_777, // bostad + parkering, ingen moms
  butik: 1_234_567, // lokal med moms 25 %
  cecilia: 900_000, // bostad, betalar med Autogiro
  david: 750_000, // bostad, betalar inte (påminnelse och ränta)
  erik: 600_050, // bostad, avin var fel och krediteras helt
};

// ------------------------------------------------------------------ hjälp för Autogirofiler

const pad = (s: string | number, n: number) => String(s).padStart(n, '0');
const right = (s: string, n: number) => s.padEnd(n, ' ');
function medgivandesvar(kundnr: string, bg: string, betalarnr: string) {
  return [
    `01${right('AUTOGIRO', 20)}  20261201${' '.repeat(12)}${right('AG-MEDAVI', 20)}${pad(kundnr, 6)}${pad(bg, 10)}`,
    `73${pad(bg, 10)}${pad(betalarnr, 16)}${pad('', 16)}${pad('', 12)}${' '.repeat(5)}0432` + `20261201${' '.repeat(7)}`,
    `0920261201${'9900'}${pad(1, 7)}${' '.repeat(59)}`,
  ].join('\r\n') + '\r\n';
}
function betalningsspec(kundnr: string, bg: string, r: { betalarnr: string; ore: number; datum: string; ref: string }) {
  return [
    `01${right('AUTOGIRO', 20)}  ${'20261231120000000000'}${right('BET. SPEC & STOPP TK', 20)}${pad(kundnr, 6)}${pad(bg, 10)}`,
    `15${pad('12345678', 35)}20261231${pad(1, 5)}${pad(r.ore, 18)}   ${pad(1, 8)} `,
    `82${r.datum.replace(/-/g, '')}0   ${' '}${pad(r.betalarnr, 16)}${pad(r.ore, 12)}${pad(bg, 10)}${right(r.ref, 16)}${' '.repeat(10)}0`,
    `0920261231${'9900'}${pad(1, 6)}${pad(1, 12)}${pad(0, 6)}${pad(0, 12)}${pad(0, 6)}${pad(0, 12)}${' '.repeat(12)}`,
  ].join('\r\n') + '\r\n';
}

/** Läser en SIE 4-fil (PC8) och summerar #TRANS per konto, i öre. */
function siePerKonto(buf: Buffer) {
  const text = buf.toString('latin1');
  const konto = new Map<string, number>();
  let ver = 0;
  const obalans: string[] = [];
  let summa = 0;
  for (const line of text.split('\r\n')) {
    if (line.startsWith('#VER')) {
      if (ver && summa !== 0) obalans.push(`verifikation ${ver}: ${summa}`);
      ver += 1;
      summa = 0;
    }
    const m = /^\s*#TRANS (\d+) \{[^}]*\} (-?\d+(?:\.\d{1,2})?)/.exec(line);
    if (!m) continue;
    const ore = Math.round(Number(m[2]) * 100);
    konto.set(m[1], (konto.get(m[1]) ?? 0) + ore);
    summa += ore;
  }
  if (ver && summa !== 0) obalans.push(`verifikation ${ver}: ${summa}`);
  return { konto, antalVer: ver, obalans, text };
}

// ------------------------------------------------------------------ uppsättning

let app: INestApplication;
let stop: () => Promise<void>;
let agent: Awaited<ReturnType<typeof login>>;
let db: Client;
let bolag: string;
const id: Record<string, string> = {};
const kundnr: Record<string, string> = {};
type Avi = { id: string; invoiceNr: number; ocr: string; dueDate: string; totalOre: number; customerId: string };
const avi: Record<string, Avi> = {};
const handelser: string[] = [];

const bankfil = async (datum: string, betalningar: { reference: string; amountOre: number; name: string; serial: string }[], namn: string) => {
  const xml = buildCamt054({ bankgiro: '5050-1055', date: datum, payments: betalningar });
  const r = await agent.post('/bank-files').attach('file', Buffer.from(xml), namn);
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  const book = await agent.post(`/bank-files/${r.body.id}/book`);
  expect(book.status, JSON.stringify(book.body)).toBe(201);
  const f = (await agent.get(`/bank-files/${r.body.id}`).expect(200)).body;
  return f.transactions as { status: string; note: string | null; invoiceId: string | null }[];
};

beforeAll(async () => {
  process.env.OUTBOX_DIR = mkdtempSync(join(tmpdir(), 'qa-a8-'));
  for (const k of ['BREVO_API_KEY', 'SMTP_HOST']) delete process.env[k];
  ({ app, stop } = await startApp('fastighet_test_qa_a8'));
  db = new Client({ connectionString: process.env.DATABASE_URL });
  await db.connect();
  agent = await login(app);
  const me = await agent.get('/auth/me').expect(200);
  bolag = me.body.companies.find((c: { companyName: string }) => c.companyName === 'Fastighet AB Hemporten K').companyId;
  await agent
    .patch(`/companies/${bolag}`)
    .send({
      bankgiro: '5050-1055',
      vatNr: 'SE559000002201',
      invoiceEmail: 'hyror@a8.test',
      reminderFeeAgreed: true,
      reminderFee: 60,
      lateInterestFrom: '2026-01-01',
      lateInterestReference: true,
      lateInterestMargin: 8,
      lateInterestMin: 10,
    })
    .expect(200);
  // Referensräntan för första halvåret 2027 (påhittad: 2 %, samma som 2026)
  await agent.put('/reference-rates').send({ validFrom: '2027-01-01', rate: 2 }).expect(200);
  await agent.post('/auth/switch-company').send({ companyId: bolag }).expect(200);

  id.fastighet = (await agent.post('/properties').send({ name: 'A8 Testgården', designation: 'Eslöv Testgården 8', category: 'mixed' }).expect(201)).body.id;
  const objekt = async (body: Record<string, unknown>) =>
    (await agent.post('/objects').send({ propertyId: id.fastighet, rentValidFrom: '2024-01-01', ...body }).expect(201)).body.id as string;
  id.oAnna = await objekt({ objectNr: 'A8-1', type: 'apartment', areaM2: 61.5, monthlyRent: 8123.45 });
  id.oP = await objekt({ objectNr: 'A8-P1', type: 'parking', monthlyRent: 777.77 });
  id.oButik = await objekt({ objectNr: 'A8-L1', type: 'commercial', areaM2: 140, monthlyRent: 12345.67, vatLiable: true });
  id.oCecilia = await objekt({ objectNr: 'A8-2', type: 'apartment', areaM2: 70, monthlyRent: 9000 });
  id.oDavid = await objekt({ objectNr: 'A8-3', type: 'apartment', areaM2: 55, monthlyRent: 7500 });
  id.oErik = await objekt({ objectNr: 'A8-4', type: 'apartment', areaM2: 48, monthlyRent: 6000.5 });

  const kund = async (key: string, body: Record<string, unknown>) => {
    const r = await agent
      .post('/customers')
      .send({ deliveryMethod: 'email', addressLine: 'Testgatan 8', postalCode: '241 30', city: 'Eslöv', ...body })
      .expect(201);
    id[key] = r.body.id;
    kundnr[key] = String(r.body.customerNr);
  };
  await kund('anna', { kind: 'person', name: 'Anna Facit', email: 'anna@a8.test' });
  await kund('butik', { kind: 'organization', name: 'Facit Butik AB', nationalId: '5590000039', email: 'butik@a8.test' });
  await kund('cecilia', { kind: 'person', name: 'Cecilia Autogiro', email: 'cecilia@a8.test' });
  await kund('david', { kind: 'person', name: 'David Sen', email: 'david@a8.test' });
  await kund('erik', { kind: 'person', name: 'Erik Fel', email: 'erik@a8.test' });

  const avtal = async (key: string, body: Record<string, unknown>) => {
    const c = (await agent.post('/contracts').send({ startDate: '2026-12-01', ...body }).expect(201)).body.id;
    await agent.post(`/contracts/${c}/activate`).send({}).expect(201);
    id[key] = c;
  };
  await avtal('kAnna', { type: 'residential', customerId: id.anna, objectIds: [id.oAnna, id.oP] });
  await avtal('kButik', { type: 'commercial', customerId: id.butik, objectIds: [id.oButik] });
  await avtal('kCecilia', { type: 'residential', customerId: id.cecilia, objectIds: [id.oCecilia] });
  await avtal('kDavid', { type: 'residential', customerId: id.david, objectIds: [id.oDavid] });
  await avtal('kErik', { type: 'residential', customerId: id.erik, objectIds: [id.oErik] });

  // Cecilia har ett godkänt autogiromedgivande innan avierna skapas
  await agent.put('/autogiro/settings').send({ enabled: true, customerNr: '4711' }).expect(200);
  await agent.post('/autogiro/mandates').send({ customerId: id.cecilia, clearingNr: '1234', accountNr: '1234567', holderId: '19121212-1212' }).expect(201);
  const mf = await agent.post('/autogiro/files/mandates').expect(201);
  await agent.post(`/autogiro/files/${mf.body.id}/uploaded`).expect(201);
  await agent.post('/autogiro/files/incoming').attach('file', Buffer.from(medgivandesvar('4711', '50501055', kundnr.cecilia), 'latin1'), 'medav.txt').expect(201);
  const m = (await agent.get(`/autogiro/mandates?customerId=${id.cecilia}`).expect(200)).body;
  expect(m[0].status).toBe('active');
});

afterAll(async () => {
  await db?.end();
  await stop?.();
});

// ------------------------------------------------------------------ månaden

describe('A8 testmånad januari 2027 mot facit', () => {
  it('1. avisering 10 december: varje avi har rätt belopp, moms, öresavrundning, OCR och förfallodag', async () => {
    const r = await agent.post('/billing-runs').send({ periodMonth: '2027-01', invoiceDate: '2026-12-10' }).expect(201);
    const run = (await agent.get(`/billing-runs/${r.body.id}`).expect(200)).body;
    await agent.post(`/billing-runs/${r.body.id}/approve`).send({ fingerprint: run.fingerprint, acknowledgeWarnings: true }).expect(201);
    const list = (await agent.get('/invoices').expect(200)).body as Avi[];
    const vem = Object.fromEntries(['anna', 'butik', 'cecilia', 'david', 'erik'].map((k) => [id[k], k]));
    for (const i of list) avi[vem[i.customerId]] = i;
    expect(Object.keys(avi).sort()).toEqual(['anna', 'butik', 'cecilia', 'david', 'erik']);

    const rader = (
      await db.query(
        `select i.id, i.net_ore::bigint net, i.vat_ore::bigint vat, i.rounding_ore::bigint rnd, i.total_ore::bigint total
         from invoice i where i.company_id = $1 and i.status = 'issued'`,
        [bolag],
      )
    ).rows;
    const by = Object.fromEntries(rader.map((x) => [x.id, x]));
    for (const [k, net] of Object.entries(HYRA)) {
      const vat = k === 'butik' ? moms25(net) : 0;
      const f = { net, vat, total: krona(net + vat), rnd: krona(net + vat) - net - vat };
      const s = by[avi[k].id];
      expect({ k, net: Number(s.net), vat: Number(s.vat), total: Number(s.total), rnd: Number(s.rnd) }).toEqual({ k, ...f });
      expect(ocrValid(avi[k].ocr)).toBe(true);
      // Januarihyran förfaller senast sista bankdagen före januari
      expect(avi[k].dueDate <= '2026-12-31' && isBankDay(avi[k].dueDate)).toBe(true);
    }
    const nr = Object.values(avi).map((x) => Number(x.invoiceNr)).sort((a, b) => a - b);
    expect(nr).toEqual(nr.map((_, i) => nr[0] + i));
    handelser.push(`Avisering 2026-12-10: 5 avier, summa ${kr(Object.values(avi).reduce((s, x) => s + x.totalOre, 0))} kr`);
  });

  it('2. Autogiro: Cecilias dragning går in på förfallodagen och bokförs', async () => {
    const planned = (await agent.get('/autogiro/payments?status=planned').expect(200)).body;
    expect(planned).toHaveLength(1);
    expect(planned[0]).toMatchObject({ invoiceId: avi.cecilia.id, amountOre: avi.cecilia.totalOre, paymentDate: avi.cecilia.dueDate });
    const pf = await agent.post('/autogiro/files/payments').expect(201);
    expect(pf.body).toMatchObject({ count: 1, totalOre: HYRA.cecilia });
    const spec = betalningsspec('4711', '50501055', { betalarnr: kundnr.cecilia, ore: avi.cecilia.totalOre, datum: avi.cecilia.dueDate, ref: avi.cecilia.ocr });
    const r = await agent.post('/autogiro/files/incoming').attach('file', Buffer.from(spec, 'latin1'), 'betspec.txt').expect(201);
    expect(r.body).toMatchObject({ paid: 1, failed: 0, unmatched: 0 });
    handelser.push(`Autogiro ${avi.cecilia.dueDate}: Cecilia ${kr(avi.cecilia.totalOre)} kr`);
  });

  it('3. bankens camt.054 på förfallodagen: Anna betalar 100 kr för mycket, butiken delbetalar 5 000 kr', async () => {
    const tx = await bankfil(
      avi.anna.dueDate,
      [
        { reference: avi.anna.ocr, amountOre: avi.anna.totalOre + 10_000, name: 'Anna Facit', serial: 'A8-1' },
        { reference: avi.butik.ocr, amountOre: 500_000, name: 'Facit Butik AB', serial: 'A8-2' },
      ],
      'camt054-a8-1.xml',
    );
    expect(tx.map((t) => t.status)).toEqual(['booked', 'booked']);
    const anna = (await agent.get(`/invoices/${avi.anna.id}`).expect(200)).body;
    expect(anna.balanceOre).toBe(0);
    const butik = (await agent.get(`/invoices/${avi.butik.id}`).expect(200)).body;
    expect(butik.balanceOre).toBe(avi.butik.totalOre - 500_000);
    handelser.push(`camt.054 ${avi.anna.dueDate}: Anna ${kr(avi.anna.totalOre + 10_000)} kr, butiken ${kr(500_000)} kr`);
  });

  it('4. kreditering: Eriks avi var fel och krediteras helt', async () => {
    const c = await agent.post(`/invoices/${avi.erik.id}/credit`).send({ reason: 'A8: avin skickades till fel hyresgäst', invoiceDate: '2027-01-15' });
    expect(c.status, JSON.stringify(c.body)).toBe(201);
    const erik = (await agent.get(`/invoices/${avi.erik.id}`).expect(200)).body;
    expect(erik.balanceOre).toBe(0);
    const kn = (await db.query(`select total_ore::bigint t, net_ore::bigint n from invoice where id = $1`, [c.body.id])).rows[0];
    expect([Number(kn.n), Number(kn.t)]).toEqual([-HYRA.erik, -krona(HYRA.erik)]);
    id.kreditfaktura = c.body.id;
    handelser.push(`Kreditering 2027-01-15: Eriks avi, ${kr(-krona(HYRA.erik))} kr`);
  });

  it('5. påminnelse 12 januari: David får påminnelse med 60 kr i avgift', async () => {
    const s = (await agent.get('/reminders/suggestion?date=2027-01-12').expect(200)).body;
    expect(s.settings).toMatchObject({ feeOre: 6000, feeAgreed: true });
    const ids = s.candidates.map((c: { invoiceId: string }) => c.invoiceId);
    expect(ids).toContain(avi.david.id);
    expect(ids).not.toContain(avi.anna.id);
    expect(ids).not.toContain(avi.cecilia.id);
    expect(ids).not.toContain(avi.erik.id);
    const r = await agent.post('/reminders').send({ reminderDate: '2027-01-12', invoiceIds: [avi.david.id] });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    const rem = (await agent.get(`/reminders?invoiceId=${avi.david.id}`).expect(200)).body;
    expect(rem).toHaveLength(1);
    expect(rem[0]).toMatchObject({ level: 1, feeOre: 6000, balanceOre: avi.david.totalOre });
    id.avgiftsfaktura = rem[0].feeInvoiceId;
    handelser.push(`Påminnelse 2027-01-12: David, avgift ${kr(6000)} kr`);
  });

  it('6. butiken betalar resten 20 januari', async () => {
    const rest = avi.butik.totalOre - 500_000;
    const tx = await bankfil('2027-01-20', [{ reference: avi.butik.ocr, amountOre: rest, name: 'Facit Butik AB', serial: 'A8-3' }], 'camt054-a8-2.xml');
    expect(tx.map((t) => t.status)).toEqual(['booked']);
    expect((await agent.get(`/invoices/${avi.butik.id}`).expect(200)).body.balanceOre).toBe(0);
    handelser.push(`camt.054 2027-01-20: butiken ${kr(rest)} kr`);
  });

  it('7. dröjsmålsränta 31 januari på räntefaktura: David (obetalt) och butiken (betalade resten för sent)', async () => {
    const s = (await agent.get('/late-interest/suggestion?date=2027-01-31').expect(200)).body;
    const c = (iid: string) => s.candidates.find((x: { invoiceId: string }) => x.invoiceId === iid);
    // Facit: ränta från dagen efter förfallodagen. En betalning räknas från och med betalningsdagen.
    const davidDagar = dagar(avi.david.dueDate, '2027-01-31');
    const butikDagar = dagar(avi.butik.dueDate, '2027-01-19');
    const facitDavid = ranta(avi.david.totalOre, davidDagar);
    const facitButik = ranta(avi.butik.totalOre - 500_000, butikDagar);
    expect(c(avi.david.id)).toMatchObject({ days: davidDagar, amountOre: facitDavid, paidInFull: false });
    expect(c(avi.butik.id)).toMatchObject({ days: butikDagar, amountOre: facitButik, paidInFull: true });
    // Ingen ränta för den som betalade i tid, på avgiften eller på krediterad avi
    for (const k of ['anna', 'cecilia', 'erik']) expect(c(avi[k].id)).toBeUndefined();
    expect(c(id.avgiftsfaktura)).toBeUndefined();

    const r = await agent.post('/late-interest').send({ date: '2027-01-31', invoiceIds: [avi.david.id, avi.butik.id], method: 'invoice' }).expect(201);
    expect(r.body.charged).toBe(2);
    id.rantaDavid = String(facitDavid);
    id.rantaButik = String(facitButik);
    handelser.push(`Räntefakturor 2027-01-31: David ${kr(facitDavid)} kr (${davidDagar} dagar), butiken ${kr(facitButik)} kr (${butikDagar} dagar)`);
  });

  it('8. kundreskontran stämmer kund för kund med facit', async () => {
    const rD = Number(id.rantaDavid);
    const rB = Number(id.rantaButik);
    const saldo = (
      await db.query(
        `select i.customer_id, coalesce(sum(b.balance_ore),0)::bigint s from invoice_balance b join invoice i on i.id = b.invoice_id
         where i.company_id = $1 group by i.customer_id`,
        [bolag],
      )
    ).rows;
    const s = (k: string) => Number(saldo.find((x) => x.customer_id === id[k])?.s ?? 0);
    const tillgodo = async (k: string) =>
      Number(
        (await db.query(`select coalesce(sum(unallocated_ore),0)::bigint s from payment_balance where customer_id = $1`, [id[k]])).rows[0].s,
      );
    expect(s('anna')).toBe(0);
    expect(await tillgodo('anna')).toBe(10_000);
    expect(s('butik')).toBe(krona(rB));
    expect(s('cecilia')).toBe(0);
    expect(s('david')).toBe(krona(HYRA.david) + 6000 + krona(rD));
    expect(s('erik')).toBe(0);
    for (const k of ['butik', 'cecilia', 'david', 'erik']) expect(await tillgodo(k)).toBe(0);
  });

  it('9. SIE-filerna för december och januari balanserar och varje konto stämmer med facit', async () => {
    const preview = await agent.get('/accounting/sie/preview?from=2026-12-01&to=2027-01-31').expect(200);
    expect(preview.body.issues ?? []).toEqual([]);

    const rD = Number(id.rantaDavid);
    const rB = Number(id.rantaButik);
    const momsButik = moms25(HYRA.butik);
    const nettoAvier = Object.values(HYRA).reduce((s, n) => s + n, 0);
    const totalAvier = Object.entries(HYRA).reduce((s, [k, n]) => s + krona(n + (k === 'butik' ? momsButik : 0)), 0);
    const rest = avi.butik.totalOre - 500_000;
    const avr = (n: number) => krona(n) - n;

    // Facit per månad, debet positivt och kredit negativt. Varje händelse bokförs på sin dag:
    // avierna 10/12 och inbetalningarna 30/12 i december, resten i januari.
    const facit: { namn: string; from: string; to: string; konton: Record<string, number> }[] = [
      {
        namn: 'december',
        from: '2026-12-01',
        to: '2026-12-31',
        konton: {
          '1930': avi.anna.totalOre + 10_000 + 500_000 + avi.cecilia.totalOre,
          '1510': totalAvier - avi.anna.totalOre - 500_000 - avi.cecilia.totalOre,
          '2420': -10_000,
          '3010': -nettoAvier,
          '2613': -momsButik,
          '3740': -(totalAvier - nettoAvier - momsButik),
        },
      },
      {
        namn: 'januari',
        from: '2027-01-01',
        to: '2027-01-31',
        konton: {
          '1930': rest,
          '1510': -krona(HYRA.erik) + 6000 - rest + krona(rD) + krona(rB),
          '3010': HYRA.erik,
          '3540': -6000,
          '8313': -(rD + rB),
          '3740': avr(HYRA.erik) - avr(rD) - avr(rB),
        },
      },
    ];

    const ut = process.env.A8_UT;
    const md: string[] = [
      '# A8 testmånad: facit för SIE-filerna',
      '',
      'Filerna är skapade av TerraMetry med **påhittade** hyresgäster i bolaget "Fastighet AB Hemporten K" i testdatabasen.',
      'Läs in dem bara i en **testklient** i Hogia, aldrig i de riktiga böckerna. Läs in december först, sedan januari,',
      'och jämför kontosummorna i Hogia med tabellerna nedan.',
      '',
    ];
    const namn: Record<string, string> = {
      '1930': 'Bank',
      '1510': 'Hyres- och avgiftsfordringar',
      '2420': 'Förskott från hyresgäster',
      '2613': 'Utgående moms uthyrning 25 %',
      '3010': 'Hyresintäkter',
      '3540': 'Faktureringsavgifter (påminnelse)',
      '3740': 'Öres- och kronutjämning',
      '8313': 'Ränteintäkter kundfordringar',
    };
    const helaPerioden = new Map<string, number>();
    for (const m of facit) {
      const e = await agent.post('/accounting/sie/exports').send({ from: m.from, to: m.to }).expect(201);
      const fil = await agent
        .get(`/accounting/sie/exports/${e.body.id}/file`)
        .buffer(true)
        .parse((res, cb) => {
          const chunks: Buffer[] = [];
          res.on('data', (c: Buffer) => chunks.push(c));
          res.on('end', () => cb(null, Buffer.concat(chunks)));
        })
        .expect(200);
      const sie = siePerKonto(fil.body as Buffer);
      expect(sie.obalans).toEqual([]);
      expect(sie.text).toMatch(/#FORMAT PC8/);
      expect(sie.text).toMatch(/#SIETYP 4/);
      const system = Object.fromEntries([...sie.konto.entries()].filter(([, v]) => v !== 0));
      expect({ månad: m.namn, ...system }).toEqual({ månad: m.namn, ...m.konton });
      expect(Object.values(m.konton).reduce((a, b) => a + b, 0)).toBe(0);
      for (const [k, v] of Object.entries(m.konton)) helaPerioden.set(k, (helaPerioden.get(k) ?? 0) + v);

      const filnamn = `A8_testmanad_${m.from}_${m.to}.se`;
      if (ut) {
        mkdirSync(ut, { recursive: true });
        writeFileSync(join(ut, filnamn), fil.body as Buffer);
      }
      md.push(
        `## ${m.namn[0].toUpperCase()}${m.namn.slice(1)}: \`${filnamn}\``,
        '',
        `${sie.antalVer} verifikationer i serie E.`,
        '',
        '| Konto | Namn | Debet (+) / kredit (−), kr |',
        '|---|---|---:|',
        ...Object.entries(m.konton)
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([k, v]) => `| ${k} | ${namn[k]} | ${kr(v)} |`),
        '',
      );
    }
    // Kundfordran efter båda månaderna = det kunderna är skyldiga enligt reskontran
    const saldo = Number((await db.query(`select coalesce(sum(balance_ore),0)::bigint s from invoice_balance where company_id = $1`, [bolag])).rows[0].s);
    expect(helaPerioden.get('1510')).toBe(saldo);
    expect(-(helaPerioden.get('2420') ?? 0)).toBe(10_000);

    if (ut) {
      md.push(
        '## Kundreskontra efter januari',
        '',
        `Kundfordran 1510 efter båda filerna: ${kr(helaPerioden.get('1510') ?? 0)} kr (David: avi, påminnelseavgift och räntefaktura; butiken: räntefaktura). Anna har 100,00 kr tillgodo (2420).`,
        '',
        '## Vad som hände under månaden',
        '',
        ...handelser.map((h) => `- ${h}`),
        '',
      );
      writeFileSync(join(ut, 'A8_facit.md'), md.join('\n'));
    }
  });
});
