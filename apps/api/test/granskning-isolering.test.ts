import type { INestApplication } from '@nestjs/common';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hashPassword } from '../src/auth/password';
import { withContext } from '../src/db/db';
import { login, startApp } from './helpers';

/**
 * Granskning inför drift 2026-12-23: kan en användare i ett annat bolag, eller en framtida extern
 * kund (egen koncern), läsa eller ändra bolag A:s uppgifter? Alla endpoints i routern anropas med
 * riktiga id:n från bolag A, och databasen jämförs rad för rad före och efter.
 */
type Agent = Awaited<ReturnType<typeof login>>;
type Method = (p: string) => request.Test;
let app: INestApplication;
let stop: () => Promise<void>;
let db: Client;
let companyA: string;
let companyB: string;
let companyX: string;
let groupA: string;
let groupX: string;
let routes: { method: string; path: string }[] = [];
let tables: string[] = [];
const PW = 'Granskning-lösen-2026';
const MARK = 'HEMLIGT-A';
// Hela personnumret: bara de fyra sista siffrorna finns av en slump i ungefär var femtonde lista med id:n.
const SECRET = /HEMLIGT-A|hemlig@qa\.test|811218[-+]?9876/;
const ids = new Map<string, string[]>();

async function hashes() {
  const out: Record<string, string> = {};
  for (const t of tables) {
    out[t] = (await db.query(`select md5(coalesce(string_agg(x::text, '|' order by x::text), '')) h from ${t} x where company_id = $1`, [companyA])).rows[0].h;
  }
  out.company = (await db.query(`select md5(string_agg(x::text, '|')) h from company x where id = $1`, [companyA])).rows[0].h;
  return out;
}

beforeAll(async () => {
  process.env.OUTBOX_DIR = mkdtempSync(join(tmpdir(), 'gr-iso-'));
  for (const k of ['BREVO_API_KEY', 'SMTP_HOST']) delete process.env[k];
  ({ app, stop } = await startApp('fastighet_test_granskning_iso'));
  db = new Client({ connectionString: process.env.DATABASE_URL });
  await db.connect();
  const router = app.getHttpAdapter().getInstance() as { router: { stack: { route?: { path: string; methods: Record<string, boolean> } }[] } };
  routes = router.router.stack.filter((l) => l.route).flatMap((l) => Object.keys(l.route!.methods).map((m) => ({ method: m, path: l.route!.path })));

  const a = await login(app);
  const me = await a.get('/auth/me').expect(200);
  [companyA, companyB] = me.body.companies.map((c: { companyId: string }) => c.companyId);
  await a.patch(`/companies/${companyA}`).send({ bankgiro: '5050-1055', vatNr: 'SE559000002201', invoiceEmail: 'hyror@qa.test' }).expect(200);
  await a.post('/auth/switch-company').send({ companyId: companyA }).expect(200);
  const made = async (path: string, body: Record<string, unknown>) => {
    const r = await a.post(path).send(body);
    expect(r.status, `${path} ${JSON.stringify(r.body)}`).toBeLessThan(300);
    return r.body as Record<string, string>;
  };
  const p = await made('/properties', { name: `${MARK} fastighet`, designation: 'Malmö I 1', category: 'mixed' });
  const o = await made('/objects', { propertyId: p.id, objectNr: 'I1', type: 'apartment', areaM2: 50, monthlyRent: 9000, rentValidFrom: '2020-01-01', description: MARK });
  const c = await made('/customers', { kind: 'person', name: `${MARK} Hyresgäst`, email: 'hemlig@qa.test', nationalId: '19811218-9876' });
  const k = await made('/contracts', { type: 'residential', customerId: c.id, startDate: '2026-10-01', objectIds: [o.id], notes: MARK });
  await made(`/contracts/${k.id}/activate`, {});
  await made(`/contracts/${k.id}/deposits`, { kind: 'deposit', amount: 9000, note: MARK });
  await made(`/contracts/${k.id}/charges`, { article: 'other', description: MARK, amount: 100, billFrom: '2030-01-01' });
  for (const month of ['2026-10', '2026-11']) {
    const r = await made('/billing-runs', { periodMonth: month, invoiceDate: `${month}-01` });
    const run = (await a.get(`/billing-runs/${r.id}`).expect(200)).body;
    await made(`/billing-runs/${r.id}/approve`, { fingerprint: run.fingerprint, acknowledgeWarnings: true });
  }
  await made('/billing-runs', { periodMonth: '2027-02', invoiceDate: '2026-12-23' });
  await made('/payments', { customerId: c.id, amount: 9000, paymentDate: '2026-10-15', reference: MARK });
  const late = (await db.query(`select id from invoice where company_id = $1 and period_from = '2026-11-01'`, [companyA])).rows[0].id;
  await made('/reminders', { reminderDate: '2026-12-22', invoiceIds: [late], chargeFee: false });
  const sup = await made('/suppliers', { name: `${MARK} leverantör`, email: 'lev@qa.test' });
  await made('/supplier-invoices', { supplierId: sup.id, invoiceNr: 'A-1', invoiceDate: '2026-12-01', dueDate: '2026-12-31', total: 1250, lines: [{ accountNumber: (await db.query(`select number from account where company_id = $1 and number like '5%' limit 1`, [companyA])).rows[0].number, net: 1000, vat: 250, description: MARK }] }).catch(() => undefined);
  await a.post('/work-orders').send({ propertyId: p.id, title: `${MARK} ärende`, category: 'other' });
  await a.post('/tasks').send({ title: `${MARK} uppgift` });
  await a.post('/keys').send({ keyNr: 'N1', description: MARK, propertyId: p.id });
  await a.post('/messages/templates').send({ name: MARK, subject: MARK, body: MARK });
  await a.post('/notices').send({ title: MARK, body: MARK, publishFrom: '2026-12-01' });
  await a.post('/interests').send({ name: MARK, email: 'i@qa.test' });
  await a.post('/accounting/sie/exports').send({ from: '2026-10-01', to: '2026-10-31' });

  // B: annat bolag i samma koncern, med alla rättigheter i sitt eget bolag
  await a.post('/auth/switch-company').send({ companyId: companyB }).expect(200);
  await a.post('/users').send({ email: 'b@qa.test', name: 'Bolag B', password: PW, roleKey: 'group_admin' }).expect(201);
  // X: en annan koncern, som en framtida extern kund. Koncernadministratör i sin egen koncern.
  groupA = (await db.query('select group_id from company where id = $1', [companyA])).rows[0].group_id;
  groupX = (await db.query(`insert into company_group (name) values ('Extern kund') returning id`)).rows[0].id;
  companyX = (await db.query(`insert into company (group_id, name, org_nr) values ($1, 'Extern Fastighets AB', '556036-0793') returning id`, [groupX])).rows[0].id;
  await db.query(`insert into app_user (group_id, email, name, password_hash, is_group_admin) values ($1, 'x@qa.test', 'Extern', $2, true)`, [groupX, await hashPassword(PW)]);

  tables = (
    await db.query(
      `select c.relname t from pg_class c join pg_namespace n on n.oid = c.relnamespace
       where n.nspname = 'public' and c.relkind in ('r','p') and not c.relispartition
         and exists (select 1 from information_schema.columns k where k.table_name = c.relname and k.column_name = 'company_id' and k.table_schema = 'public') order by 1`,
    )
  ).rows.map((r) => r.t);
  for (const t of tables) {
    const hasId = (await db.query(`select 1 from information_schema.columns where table_name = $1 and column_name = 'id'`, [t])).rowCount;
    if (!hasId) continue;
    const list = (await db.query(`select id::text from ${t} where company_id = $1 limit 2`, [companyA])).rows.map((r) => r.id as string).filter((x) => /^[0-9a-f-]{36}$/.test(x));
    if (list.length) ids.set(t, list);
  }
  ids.set('company', [companyA]);
}, 60_000);

afterAll(async () => {
  await db.end();
  await stop();
});

describe('databasens egen spärr', () => {
  it('alla tabeller med bolagsuppgifter har radnivåsäkerhet för både läsning och skrivning', async () => {
    const { rows } = await db.query(
      `select c.relname, c.relrowsecurity as rls,
              (select count(*)::int from pg_policy p where p.polrelid = c.oid) as policies
       from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relname = any($1)`,
      [tables],
    );
    expect(rows.length).toBeGreaterThan(60);
    expect(rows.filter((r) => !r.rls || !r.policies).map((r) => r.relname)).toEqual([]);
  });

  it('med ett annat bolag som kontext syns inga rader och inga kan ändras, flyttas eller läggas in', async () => {
    const seen: string[] = [];
    const changed: string[] = [];
    let withRows = 0;
    for (const [companyIds, groupId] of [[[companyB], groupA], [[companyX], groupX], [[], groupX]] as [string[], string][]) {
      for (const t of tables) {
        const n = Number((await db.query(`select count(*) from ${t} where company_id = $1`, [companyA])).rows[0].count);
        if (!n) continue;
        withRows += 1;
        await withContext({ userId: '', groupId, companyIds }, async (_db, client) => {
          const attempt = async (sql: string, params: unknown[]) => {
            await client.query('savepoint s');
            try {
              return (await client.query(sql, params)).rowCount ?? 0;
            } catch {
              await client.query('rollback to s');
              return 0; // nekad av behörighet eller regel
            }
          };
          if (await attempt(`select 1 from ${t} where company_id = $1`, [companyA])) seen.push(t);
          if (await attempt(`update ${t} set company_id = company_id where company_id = $1`, [companyA])) changed.push(`update ${t}`);
          if (await attempt(`delete from ${t} where company_id = $1`, [companyA])) changed.push(`delete ${t}`);
        });
      }
    }
    expect(withRows).toBeGreaterThan(60);
    expect(seen).toEqual([]);
    expect(changed).toEqual([]);
  });
});

describe('kontroll av själva testet', () => {
  it('bolag A:s egen administratör ser markeringen, så att ett läckage hade upptäckts', async () => {
    const a = await login(app);
    await a.post('/auth/switch-company').send({ companyId: companyA }).expect(200);
    const customer = await a.get(`/customers/${ids.get('customer')![0]}`).expect(200);
    expect(customer.text).toMatch(/811218[-+]?9876/); // personnumret hade också upptäckts
    let hits = 0;
    for (const r of routes) {
      if (r.method !== 'get' || /^\/(auth|account|health|public|portal)/.test(r.path)) continue;
      for (const id of r.path.includes(':') ? [...ids.values()].map((v) => v[0]) : ['']) {
        const res = await a.get(r.path.replace(/:[A-Za-z]+/g, id));
        if ((res.text ?? '').includes(MARK)) {
          hits += 1;
          break;
        }
      }
    }
    expect(hits).toBeGreaterThan(25);
    console.log(`markeringen syns i ${hits} endpoints för bolag A, ${ids.size} tabeller med rader`);
  }, 120_000);

  it('en annan koncern ser inte koncernens användare, bolag eller logg', async () => {
    const x = await login(app, 'x@qa.test', PW);
    for (const path of ['/users', '/companies', '/audit-log', '/auth/me']) {
      const res = await x.get(path);
      expect(res.status, path).toBe(200);
      expect(res.text, path).not.toMatch(/admin@example\.se|b@qa\.test|Dahlqvist|Hemporten/);
    }
  });
});

describe.each([
  ['administratör i ett annat bolag i samma koncern', 'b@qa.test'],
  ['administratör i en annan koncern', 'x@qa.test'],
])('alla endpoints med bolag A:s id:n: %s', (_name, email) => {
  it('inget läcker och inget ändras', async () => {
    const agent: Agent = await login(app, email, PW);
    const own = (await agent.get('/auth/me').expect(200)).body.companies;
    expect(own.map((c: { companyId: string }) => c.companyId)).not.toContain(companyA);
    await agent.post('/auth/switch-company').send({ companyId: own[0].companyId }).expect(200);
    const before = await hashes();
    const leaks: string[] = [];
    const crash: string[] = [];
    let calls = 0;
    const pick = (t: string) => ids.get(t)![0];
    const any = [...ids.keys()];
    const f = (t: string) => (ids.has(t) ? pick(t) : pick('contract'));
    // Kroppar som pekar på bolag A:s kunder, avtal, objekt med mera
    const body = {
      companyId: companyA, customerId: f('customer'), contractId: f('contract'), propertyId: f('property'), objectId: f('rental_object'),
      invoiceId: f('invoice'), invoiceIds: [f('invoice')], supplierId: f('supplier'), ids: ids.get('reminder') ?? [], objectIds: [f('rental_object')],
      customerIds: [f('customer')], propertyIds: [f('property')], contractIds: [f('contract')], amount: 1, paymentDate: '2026-12-01', startDate: '2026-12-01',
      reminderDate: '2026-12-22', type: 'other', kind: 'person', name: 'intrång', title: 'intrång', description: 'intrång', reason: 'intrång', periodMonth: '2027-02',
      year: 2027, entityType: 'contract', entityId: f('contract'), validFrom: '2027-01-01', from: '2026-01-01', to: '2026-12-31',
    };
    const query = `?companyId=${companyA}&customerId=${f('customer')}&contractId=${f('contract')}&propertyId=${f('property')}&objectId=${f('rental_object')}&invoiceId=${f('invoice')}&entityType=contract&entityId=${f('contract')}&ids=${(ids.get('reminder') ?? []).join(',')}`;
    for (const r of routes) {
      if (/^\/(auth|account|health|public|portal)/.test(r.path)) continue;
      const params = (r.path.match(/:[A-Za-z]+/g) ?? []).length;
      const sets = params ? any.map((t) => [pick(t)]) : [[]];
      for (const set of sets) {
        const path = r.path.replace(/:[A-Za-z]+/g, () => set[0]);
        for (const suffix of r.method === 'get' && !params ? ['', query] : ['']) {
          const req = (agent as unknown as Record<string, Method>)[r.method](path + suffix);
          const res = r.method === 'get' ? await req : await req.send(body);
          calls += 1;
          const text = Buffer.isBuffer(res.body) ? res.body.toString('latin1') : `${res.text ?? ''}`;
          if (SECRET.test(text)) leaks.push(`${r.method} ${path}${suffix.slice(0, 30)}`);
          if (path === '/audit-log') {
            const foreign = (res.body as { companyId: string }[]).filter((x) => !own.some((c: { companyId: string }) => c.companyId === x.companyId));
            if (foreign.length) leaks.push(`${foreign.length} främmande rader i loggen`);
          }
          if (res.status >= 500) crash.push(`${r.method} ${path} → ${res.status}`);
        }
      }
    }
    const after = await hashes();
    expect(leaks).toEqual([]);
    expect(Object.keys(before).filter((t) => before[t] !== after[t])).toEqual([]);
    expect([...new Set(crash)]).toEqual([]);
    expect(calls).toBeGreaterThan(5000);
    console.log(`${email}: ${calls} anrop`);
  }, 240_000);
});
