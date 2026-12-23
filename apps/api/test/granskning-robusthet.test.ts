import type { INestApplication } from '@nestjs/common';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { login, startApp } from './helpers';

/**
 * Granskning inför drift 2026-12-23: avbrott, samtidighet och fel i externa tjänster.
 * E-posttjänsten är en lokal låtsasserver. Ingenting lämnar maskinen.
 */
let app: INestApplication;
let stop: () => Promise<void>;
let agent: Awaited<ReturnType<typeof login>>;
let db: Client;
let companyA: string;
let propertyId: string;
let n = 0;

/** Låtsas-Brevo: sparar mottagarna och kan ställas in på att svara fel eller inte alls. */
let brevo: Server;
let inbox: { to: string; subject: string }[] = [];
let mode: (nr: number) => 'ok' | 'error' | 'hang' = () => 'ok';
let onMail: (nr: number) => Promise<void> = async () => undefined;

beforeAll(async () => {
  process.env.OUTBOX_DIR = mkdtempSync(join(tmpdir(), 'gr-rob-'));
  brevo = createServer((req, res) => {
    let raw = '';
    req.on('data', (d) => (raw += d));
    req.on('end', async () => {
      const m = JSON.parse(raw);
      inbox.push({ to: m.to[0].email, subject: m.subject });
      const nr = inbox.length;
      await onMail(nr);
      const what = mode(nr);
      if (what === 'hang') return;
      res.statusCode = what === 'ok' ? 201 : 500;
      res.setHeader('content-type', 'application/json');
      res.end(what === 'ok' ? '{"messageId":"x"}' : '{"message":"tillfälligt fel"}');
    });
  });
  await new Promise<void>((r) => brevo.listen(0, '127.0.0.1', r));
  process.env.BREVO_API_KEY = 'test';
  process.env.BREVO_API_URL = `http://127.0.0.1:${(brevo.address() as AddressInfo).port}/`;
  process.env.MAIL_TIMEOUT_MS = '700';
  delete process.env.SMTP_HOST;
  delete process.env.EMAIL_ALLOWLIST_ONLY;
  ({ app, stop } = await startApp('fastighet_test_granskning_rob'));
  db = new Client({ connectionString: process.env.DATABASE_URL });
  await db.connect();
  agent = await login(app);
  const me = await agent.get('/auth/me').expect(200);
  companyA = me.body.companies.find((c: { companyName: string }) => c.companyName === 'Fastighet AB Hemporten K').companyId;
  await agent.patch(`/companies/${companyA}`).send({ bankgiro: '5050-1055', vatNr: 'SE559000002201', invoiceEmail: 'hyror@qa.test', reminderFee: 60, reminderFeeAgreed: true, reminderGraceDays: 0 }).expect(200);
  await agent.post('/auth/switch-company').send({ companyId: companyA }).expect(200);
  propertyId = (await agent.post('/properties').send({ name: 'Granskning', designation: 'Malmö G 2', category: 'mixed' }).expect(201)).body.id;
});

afterAll(async () => {
  for (const k of ['BREVO_API_KEY', 'BREVO_API_URL', 'MAIL_TIMEOUT_MS']) delete process.env[k];
  brevo.closeAllConnections();
  brevo.close();
  await db.end();
  await stop();
});

beforeEach(() => {
  inbox = [];
  mode = () => 'ok';
  onMail = async () => undefined;
});

async function contract(rent: number, startDate: string, extra: Record<string, unknown> = {}) {
  n += 1;
  const commercial = extra.type === 'commercial';
  const objectId = (await agent.post('/objects').send({ propertyId, objectNr: `R${n}`, type: commercial ? 'commercial' : 'apartment', areaM2: 50, monthlyRent: rent, rentValidFrom: '2020-01-01' }).expect(201)).body.id;
  const customerId = (await agent.post('/customers').send({ kind: 'person', name: `Robust Nr${n}`, email: `robust${n}@qa.test` }).expect(201)).body.id;
  const k = await agent.post('/contracts').send({ type: 'residential', customerId, startDate, objectIds: [objectId], ...extra });
  expect(k.status, JSON.stringify(k.body)).toBe(201);
  await agent.post(`/contracts/${k.body.id}/activate`).send({}).expect(201);
  const line = (await db.query('select id from contract_line where contract_id = $1', [k.body.id])).rows[0].id as string;
  return { id: k.body.id as string, customerId: customerId as string, line };
}
async function approved(customerIds: string[], periodMonth: string, invoiceDate = '2026-12-23') {
  const r = await agent.post('/billing-runs').send({ invoiceDate, customerIds, periodMonth });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  const run = (await agent.get(`/billing-runs/${r.body.id}`).expect(200)).body;
  const a = await agent.post(`/billing-runs/${run.id}/approve`).send({ fingerprint: run.fingerprint, acknowledgeWarnings: true });
  expect(a.body.ok, JSON.stringify(a.body)).toBe(true);
  return run.id as string;
}
const together = <T>(times: number, fn: () => PromiseLike<T>) => Promise.all(Array.from({ length: times }, async () => fn()));

describe('utskick av avier', () => {
  it('avbryts databasen mitt i utskicket skickas ingen avi två gånger', async () => {
    const ks = [];
    for (let i = 0; i < 4; i++) ks.push(await contract(5000, '2027-01-01'));
    const run = await approved(ks.map((k) => k.customerId), '2027-01');
    // Efter andra mejlet dör alla databasanslutningar, som när servern startas om
    onMail = async (nr) => {
      if (nr === 2) await db.query(`select pg_terminate_backend(pid) from pg_stat_activity where datname = current_database() and pid <> pg_backend_pid()`);
    };
    await agent.post(`/billing-runs/${run}/send`).send({}).then(() => undefined, () => undefined);
    onMail = async () => undefined;
    await new Promise((r) => setTimeout(r, 300));
    await agent.post(`/billing-runs/${run}/send`).send({});
    const count = new Map<string, number>();
    for (const m of inbox) count.set(m.to, (count.get(m.to) ?? 0) + 1);
    expect([...count.values()].filter((x) => x > 1)).toEqual([]);
  });

  it('en e-posttjänst som inte svarar ger ett tydligt fel inom rimlig tid och hindrar inte övriga avier', async () => {
    const ks = [await contract(5000, '2027-01-01'), await contract(5000, '2027-01-01'), await contract(5000, '2027-01-01')];
    const run = await approved(ks.map((k) => k.customerId), '2027-01');
    mode = (nr) => (nr === 1 ? 'hang' : 'ok');
    const t0 = Date.now();
    const r = await Promise.race([agent.post(`/billing-runs/${run}/send`).send({}).then((x) => x.body), new Promise((ok) => setTimeout(() => ok('hänger'), 6000))]);
    expect(r).not.toBe('hänger');
    expect(Date.now() - t0).toBeLessThan(5000);
    expect(r).toMatchObject({ sent: 2, failed: 1 });
  });

  it('två samtidiga klick på Skicka skickar varje avi en gång', async () => {
    const ks = [await contract(5000, '2027-01-01'), await contract(5000, '2027-01-01')];
    const run = await approved(ks.map((k) => k.customerId), '2027-01');
    await together(3, () => agent.post(`/billing-runs/${run}/send`).send({}));
    expect(inbox.map((m) => m.to).sort()).toEqual([...new Set(inbox.map((m) => m.to))].sort());
    expect(inbox).toHaveLength(2);
  });

  it('dubbelklick på Skicka för en enskild faktura skickar den en gång', async () => {
    const k = await contract(5000, '2027-01-01');
    await approved([k.customerId], '2027-01');
    const inv = (await db.query(`select id from invoice where contract_id = $1`, [k.id])).rows[0].id;
    await together(3, () => agent.post(`/invoices/${inv}/send`).send({}));
    expect(inbox).toHaveLength(1);
  });
});

describe('påminnelser', () => {
  it('samtidiga klick på skicka påminnelser skickar varje påminnelse en gång', async () => {
    const k = await contract(5000, '2026-11-01');
    await approved([k.customerId], '2026-11', '2026-11-01');
    const inv = (await db.query(`select id from invoice where contract_id = $1`, [k.id])).rows[0].id;
    const rs = await together(3, () => agent.post('/reminders').send({ reminderDate: '2026-12-22', invoiceIds: [inv], chargeFee: true, send: true }));
    expect(rs.every((r) => r.status < 500), JSON.stringify(rs.map((r) => [r.status, r.body]))).toBe(true);
    const ids = (await db.query('select id, status, fee_invoice_id from reminder where invoice_id = $1', [inv])).rows;
    expect(ids).toHaveLength(1);
    await db.query(`update reminder set status = 'queued' where invoice_id = $1`, [inv]);
    inbox = [];
    await together(4, () => agent.post('/reminders/send').send({ ids: [ids[0].id] }));
    expect(inbox.length).toBeLessThanOrEqual(1);
    const fees = (await db.query(`select count(*)::int n from invoice where customer_id = $1 and kind = 'invoice'`, [k.customerId])).rows[0].n;
    expect(fees).toBe(1);
  });
});

describe('samtidiga ändringar av hyran', () => {
  it('samma hyresändring tre gånger samtidigt ger en ny hyresrad, inte tre', async () => {
    const k = await contract(10000, '2027-01-01');
    const rs = await together(3, () => agent.post(`/contracts/${k.id}/lines/${k.line}/change`).send({ validFrom: '2027-04-01', amount: 10300 }));
    expect(rs.every((r) => r.status < 500)).toBe(true);
    const active = (await db.query(`select sum(amount_ore)::bigint s, count(*)::int n from contract_line where contract_id = $1 and valid_from <= '2027-05-01' and (valid_to is null or valid_to >= '2027-05-01')`, [k.id])).rows[0];
    expect([Number(active.s), active.n]).toEqual([1_030_000, 1]);
  });

  it('samma indexuppräkning tre gånger samtidigt ger ett indextillägg', async () => {
    await agent.put('/kpi/2025/10').send({ value: 400 }).expect(200);
    await agent.put('/kpi/2026/10').send({ value: 410 }).expect(200);
    const k = await contract(10000, '2026-01-01', { type: 'commercial', indexClause: { baseYear: 2025, baseMonth: 10, sharePct: 100 } });
    const rs = await together(3, () => agent.post(`/contracts/${k.id}/index`).send({ year: 2027 }));
    expect(rs.every((r) => r.status < 500), JSON.stringify(rs.map((r) => [r.status, r.body]))).toBe(true);
    const idx = (await db.query(`select amount_ore::bigint a from contract_line where contract_id = $1 and article = 'index'`, [k.id])).rows.map((r) => Number(r.a));
    expect(idx).toEqual([25_000]);
  });
});

describe('avtal och datum', () => {
  it('ett aviserat avtal kan inte makuleras så att avin blir kvar utan avtal', async () => {
    const k = await contract(7000, '2027-02-01');
    await approved([k.customerId], '2027-02');
    const r = await agent.post(`/contracts/${k.id}/cancel`).send({ reason: 'ångrat sig' });
    const open = Number((await db.query(`select sum(b.balance_ore)::bigint s from invoice_balance b join invoice i on i.id = b.invoice_id where i.contract_id = $1`, [k.id])).rows[0].s);
    expect(r.status === 409 || open === 0, `status ${r.status}, obetalt ${open}`).toBe(true);
  });

  it('datum som inte finns ger ett begripligt fel, aldrig 500', async () => {
    const k = await contract(7000, '2027-01-01');
    const out = [
      await agent.post(`/contracts/${k.id}/terminate`).send({ terminationReceived: '2027-02-31', terminatedBy: 'tenant' }),
      await agent.post(`/contracts/${k.id}/terminate`).send({ terminationReceived: '2027-02-01', terminatedBy: 'tenant', endDate: '2027-02-30' }),
      await agent.post(`/contracts/${k.id}/extend`).send({ endDate: '2027-13-01' }),
      await agent.post(`/contracts/${k.id}/lines/${k.line}/end`).send({ validTo: '2027-02-30' }),
      await agent.post(`/contracts/${k.id}/lines/${k.line}/change`).send({ validFrom: '2027-02-30', amount: 1 }),
      await agent.post('/billing-runs').send({ periodMonth: '2027-13' }),
      await agent.post('/billing-runs').send({ periodMonth: '2027-00' }),
      await agent.post('/payments').send({ customerId: k.customerId, amount: 1, paymentDate: '2027-02-30' }),
    ].map((r) => r.status);
    expect(out.filter((s) => s < 400 || s >= 500)).toEqual([]);
  });
});

describe('ränta och bokföring', () => {
  it('ingen ränta tas ut på ränta som debiterats på en hyresavi', async () => {
    await agent.patch(`/companies/${companyA}`).send({ lateInterestReference: false, lateInterestRate: 10, lateInterestFrom: '2026-01-01' }).expect(200);
    const k = await contract(10000, '2026-10-01');
    await agent.post(`/contracts/${k.id}/charges`).send({ article: 'interest', description: 'Dröjsmålsränta', amount: 1000, billFrom: '2026-10-01' }).expect(201);
    await approved([k.customerId], '2026-10', '2026-09-20');
    const inv = (await db.query(`select id, due_date::text d, total_ore::bigint t from invoice where contract_id = $1`, [k.id])).rows[0];
    expect(Number(inv.t)).toBe(1_100_000);
    const { interestCandidates } = await import('../src/collection/late-interest');
    const { getPool } = await import('../src/db/db');
    const c = await getPool().connect();
    const list = await interestCandidates(c, companyA, '2026-12-23', [inv.id]).finally(() => c.release());
    const days = Math.round((Date.parse('2026-12-23') - Date.parse(inv.d)) / 86_400_000);
    // Facit: 10 000 kr * 10 % * dagar / 365
    expect(list[0].amountOre).toBe(Math.round((1_000_000 * 0.1 * days) / 365));
  });

  it('ett senare startdatum för bokföringen återför inte det som redan exporterats', async () => {
    const cfg = (await agent.get('/accounting/settings').expect(200)).body;
    await agent.post('/accounting/sie/exports').send({ from: '2026-01-01', to: '2026-12-31' }).expect(201);
    await agent.put('/accounting/settings').send({ ...cfg, startDate: '2027-01-01' }).expect(200);
    const p = (await agent.get('/accounting/sie/preview?from=2027-01-01&to=2027-01-31').expect(200)).body;
    expect(p.vouchers.filter((v: { correction: boolean }) => v.correction)).toEqual([]);
  });
});

describe('såld fastighet', () => {
  it('körningen varnar när hyra aviseras efter försäljningsdagen', async () => {
    const k = await contract(6000, '2027-01-01');
    const suggest = async (periodMonth: string) => {
      const r = await agent.post('/billing-runs').send({ invoiceDate: '2026-12-23', customerIds: [k.customerId], periodMonth }).expect(201);
      const run = (await agent.get(`/billing-runs/${r.body.id}`).expect(200)).body;
      await agent.delete(`/billing-runs/${r.body.id}`).expect(204);
      return (run.issues as { kind: string; severity: string }[]).filter((i) => i.kind === 'sold_property');
    };
    await db.query(`update property set sold_date = '2027-03-15' where id = $1`, [propertyId]);
    try {
      expect(await suggest('2027-02')).toHaveLength(0);
      expect(await suggest('2027-03')).toMatchObject([{ severity: 'warning' }]);
      expect(await suggest('2027-04')).toMatchObject([{ severity: 'warning' }]);
    } finally {
      await db.query('update property set sold_date = null where id = $1', [propertyId]);
    }
  });
});

describe('fakturalistan', () => {
  it('statusfiltret söker i alla fakturor, inte bara de senaste', async () => {
    const k = await contract(7000, '2027-01-01');
    for (const m of ['2027-01', '2027-02', '2027-03']) await approved([k.customerId], m);
    const ids = (await db.query('select id from invoice where contract_id = $1 order by period_from', [k.id])).rows.map((r) => r.id as string);
    await agent.post(`/invoices/${ids[0]}/payments`).send({ amount: 7000, paymentDate: '2026-12-20' }).expect(201);
    await agent.post(`/invoices/${ids[1]}/payments`).send({ amount: 100, paymentDate: '2026-12-20' }).expect(201);
    const all = (await agent.get('/invoices?limit=5000').expect(200)).body as { id: string; state: string }[];
    expect(new Set(all.map((r) => r.state)).size).toBeGreaterThan(2);
    const groups: Record<string, string[]> = { open: ['unpaid', 'partially_paid', 'overdue'], paid: ['paid', 'overpaid'] };
    for (const state of ['open', 'paid', 'overdue', 'draft', 'unpaid', 'partially_paid', 'credited', 'credit_note']) {
      const expected = all.filter((r) => (groups[state] ?? [state]).includes(r.state)).map((r) => r.id);
      const got = ((await agent.get(`/invoices?limit=5000&state=${state}`).expect(200)).body as { id: string }[]).map((r) => r.id);
      expect(got, state).toEqual(expected);
      if (expected.length) {
        // Listan kapas efter filtret: den äldsta träffen finns kvar även när gränsen är låg
        const few = ((await agent.get(`/invoices?limit=${expected.length}&state=${state}`).expect(200)).body as { id: string }[]).map((r) => r.id);
        expect(few, state).toEqual(expected);
      }
    }
  });
});

describe('dubbelklick på betalning', () => {
  it('en delbetalning som skickas tre gånger registreras en gång', async () => {
    const k = await contract(9000, '2027-01-01');
    await approved([k.customerId], '2027-01');
    const inv = (await db.query(`select id from invoice where contract_id = $1`, [k.id])).rows[0].id;
    const a = await together(3, () => agent.post(`/invoices/${inv}/payments`).send({ amount: 3000, paymentDate: '2026-12-22' }));
    expect(a.map((r) => r.status).sort()).toEqual([201, 409, 409]);
    const b = await together(3, () => agent.post('/payments').send({ customerId: k.customerId, amount: 1000, paymentDate: '2026-12-22' }));
    expect(b.map((r) => r.status).sort()).toEqual([201, 409, 409]);
    const paid = (await db.query('select sum(amount_ore)::int s from payment where customer_id = $1', [k.customerId])).rows[0].s;
    expect(paid).toBe(400_000);
  });
});

describe('uppsägning, startdatum och utskick som avbryts', () => {
  it('återkallad uppsägning ger tillbaka avtalets tidigare slutdatum', async () => {
    const k = await contract(7000, '2027-01-01', { endDate: '2028-12-31' });
    await agent.post(`/contracts/${k.id}/terminate`).send({ terminationReceived: '2027-02-01', terminatedBy: 'tenant', endDate: '2027-06-30' }).expect(201);
    const r = await agent.post(`/contracts/${k.id}/withdraw-termination`).send({}).expect(201);
    expect(r.body.endDate).toBe('2028-12-31');
    await agent.post(`/contracts/${k.id}/terminate`).send({ terminationReceived: '2027-02-01', terminatedBy: 'tenant', endDate: '2027-06-30' }).expect(201);
    expect((await agent.post(`/contracts/${k.id}/withdraw-termination`).send({ endDate: null }).expect(201)).body.endDate).toBeNull();
  });

  it('en sändning som avbröts blir misslyckad med förklaring och skickas inte om av sig själv', async () => {
    const k = await contract(5000, '2027-01-01');
    const run = await approved([k.customerId], '2027-01');
    await db.query(`update invoice_delivery set status = 'sending', claimed_at = now() - interval '20 minutes' where invoice_id in (select id from invoice where contract_id = $1)`, [k.id]);
    const { failInterrupted } = await import('../src/billing/outbox');
    expect(await failInterrupted()).toBeGreaterThanOrEqual(1);
    await agent.post(`/billing-runs/${run}/send`).send({}).expect(201);
    expect(inbox).toHaveLength(0);
    const d = (await db.query(`select d.status, d.error from invoice_delivery d join invoice i on i.id = d.invoice_id where i.contract_id = $1`, [k.id])).rows[0];
    expect(d.status).toBe('failed');
    expect(d.error).toMatch(/osäkert/);
  });

  it('automatisk körning som rullas tillbaka har inte skickat någon avi', async () => {
    const k = await contract(5000, '2027-01-01');
    // Körningen stoppas i samma ögonblick som den ska sparas
    await db.query(`create function app.qa_fail() returns trigger language plpgsql as $$ begin raise exception 'avbrott'; end $$`);
    await db.query(`create constraint trigger qa_fail after update on billing_run deferrable initially deferred for each row when (new.status = 'issued') execute function app.qa_fail()`);
    try {
      const r = await agent.post('/billing-runs').send({ invoiceDate: '2026-12-23', customerIds: [k.customerId], periodMonth: '2027-01', autoSend: true });
      expect(r.status).toBe(500);
      expect(inbox).toHaveLength(0);
    } finally {
      await db.query('drop trigger qa_fail on billing_run');
      await db.query('drop function app.qa_fail()');
    }
    const ok = await agent.post('/billing-runs').send({ invoiceDate: '2026-12-23', customerIds: [k.customerId], periodMonth: '2027-01', autoSend: true });
    expect(ok.status).toBe(201);
    // Första aviseringen ger bara en upplysning, så körningen skickas
    expect([inbox.length, ok.body.autoResult], JSON.stringify(ok.body)).toEqual([1, null]);
  });

  it('en vilande databasanslutning som stängs fäller inte API:et', async () => {
    const seen: unknown[] = [];
    const h = (e: unknown) => seen.push(e);
    process.on('uncaughtException', h);
    await together(5, () => agent.get('/contracts'));
    await db.query(`select pg_terminate_backend(pid) from pg_stat_activity where datname = current_database() and pid <> pg_backend_pid()`);
    await new Promise((r) => setTimeout(r, 300));
    process.off('uncaughtException', h);
    expect(seen).toEqual([]);
    await agent.get('/contracts').expect(200);
  });
});
