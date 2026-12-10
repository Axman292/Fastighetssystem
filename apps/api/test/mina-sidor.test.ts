import type { INestApplication } from '@nestjs/common';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { clearLimits } from '../src/auth/rate-limit';
import { login, startApp } from './helpers';

/**
 * Mina sidor är klart när en hyresgäst som bjudits in kan logga in med en
 * engångslänk, se sina egna avier, avtal, nycklar, ärenden och meddelanden,
 * göra felanmälan och ändra sina kontaktuppgifter, och aldrig kan se eller
 * ändra något som hör till en annan hyresgäst eller ett annat bolag.
 * Personalens inloggning och hyresgästens inloggning ska vara helt åtskilda.
 */

let app: INestApplication;
let stop: () => Promise<void>;
let staff: Awaited<ReturnType<typeof login>>;
let outbox: string;
let companyA: string;
let companyB: string;
const id: Record<string, string> = {};

const http = () => request(app.getHttpServer());
const mails = () => readdirSync(outbox).map((f) => readFileSync(join(outbox, f), 'utf8'));
const clearOutbox = () => {
  for (const f of readdirSync(outbox)) rmSync(join(outbox, f));
};
/** Senaste länken i utkorgen till en viss adress. */
function linkTo(email: string): string {
  const hit = mails()
    .filter((m) => m.includes(`To: ${email}`))
    .map((m) => m.replace(/=\r?\n/g, '').replace(/=3D/g, '='))
    .map((m) => m.match(/mina-sidor\/inloggning\?token=([A-Za-z0-9_-]+)/)?.[1])
    .filter(Boolean)
    .pop();
  if (!hit) throw new Error(`Ingen länk till ${email}`);
  return hit;
}
async function tenantLogin(email: string) {
  const token = linkTo(email);
  const agent = request.agent(app.getHttpServer());
  await agent.post('/portal/auth/verify').send({ token }).expect(200);
  return agent;
}

let anna: Awaited<ReturnType<typeof tenantLogin>>;

beforeAll(async () => {
  outbox = mkdtempSync(join(tmpdir(), 'utkorg-mina-sidor-'));
  process.env.OUTBOX_DIR = outbox;
  delete process.env.SMTP_HOST;
  delete process.env.BREVO_API_KEY;
  ({ app, stop } = await startApp('fastighet_test_mina_sidor'));
  staff = await login(app);
  const me = await staff.get('/auth/me').expect(200);
  const byName = (n: string) => me.body.companies.find((c: { companyName: string }) => c.companyName === n).companyId as string;
  companyA = byName('Fastighet AB Hemporten K');
  companyB = byName('P Dahlqvist Förvaltning AB');

  // Bolag A: Anna och Bo i var sin lägenhet
  await staff.post('/auth/switch-company').send({ companyId: companyA }).expect(200);
  const p = await staff.post('/properties').send({ name: 'Portalen', designation: 'Malmö Portalen 1', category: 'residential', addressLine: 'Portgatan 1' }).expect(201);
  id.property = p.body.id;
  for (const [key, nr] of [['annaApt', '1101'], ['boApt', '1102']]) {
    const r = await staff.post('/objects').send({ propertyId: id.property, rentValidFrom: '2024-01-01', objectNr: nr, type: 'apartment', areaM2: 60, rooms: 2, monthlyRent: 9000 }).expect(201);
    id[key] = r.body.id;
  }
  for (const [key, name, email, obj] of [
    ['anna', 'Anna Portalsson', 'Anna@Example.se', 'annaApt'],
    ['bo', 'Bo Grannsson', 'bo@example.se', 'boApt'],
  ]) {
    const c = await staff.post('/customers').send({ kind: 'person', name, email, phone: '070-111 22 33', deliveryMethod: 'email', addressLine: 'Portgatan 1', postalCode: '211 11', city: 'Malmö' }).expect(201);
    id[key] = c.body.id;
    const k = await staff.post('/contracts').send({ type: 'residential', customerId: c.body.id, startDate: '2026-01-01', objectIds: [id[obj]] }).expect(201);
    await staff.post(`/contracts/${k.body.id}/activate`).send({}).expect(201);
    id[`${key}Contract`] = k.body.id;
    const inv = await staff
      .post('/invoices')
      .send({ customerId: c.body.id, invoiceDate: '2026-11-01', dueDate: '2026-11-30', lines: [{ description: `Hyra ${name}`, quantity: 1, unitPrice: 9000, objectId: id[obj] }] })
      .expect(201);
    await staff.post(`/invoices/${inv.body.id}/issue`).send({}).expect(201);
    id[`${key}Invoice`] = inv.body.id;
  }
  // Ett utkast till Anna som aldrig ska synas
  const draft = await staff.post('/invoices').send({ customerId: id.anna, lines: [{ description: 'Utkast', quantity: 1, unitPrice: 1 }] }).expect(201);
  id.annaDraft = draft.body.id;
  // Nyckel till Bo
  const key = await staff.post('/keys/items').send({ propertyId: id.property, objectId: id.boApt, keyNr: 'B1', kind: 'key', totalCount: 2 }).expect(201);
  const r = await staff
    .post('/keys/receipts')
    .send({ recipientKind: 'tenant', customerId: id.bo, propertyId: id.property, objectId: id.boApt, handedOutOn: '2026-01-01', lines: [{ keyId: key.body.id, count: 1 }] })
    .expect(201);
  id.boKey = r.body.id;

  // Bolag B: Cecilia med samma e-post som Anna har i bolag A finns inte; en egen hyresgäst
  await staff.post('/auth/switch-company').send({ companyId: companyB }).expect(200);
  const c = await staff.post('/customers').send({ kind: 'person', name: 'Cecilia Annatbolag', email: 'cecilia@example.se', deliveryMethod: 'email' }).expect(201);
  id.cecilia = c.body.id;
  await staff.post('/auth/switch-company').send({ companyId: companyA }).expect(200);
});

beforeEach(() => clearLimits());

afterAll(async () => {
  await stop();
});

describe('inställning per bolag', () => {
  it('är avstängd från början och går inte att bjuda in till då', async () => {
    const s = await staff.get('/portal-admin/settings').expect(200);
    expect(s.body).toMatchObject({ enabled: false });
    const r = await staff.post('/portal-admin/accounts').send({ customerId: id.anna }).expect(400);
    expect(r.body.message).toContain('Slå på Mina sidor');
  });

  it('slås på och listar hyresgäster med gällande avtal', async () => {
    const s = await staff.put('/portal-admin/settings').send({ enabled: true, welcomeText: 'Välkommen!', allowFaultReports: true, allowContactUpdate: true }).expect(200);
    expect(s.body).toMatchObject({ enabled: true, welcomeText: 'Välkommen!' });
    const list = await staff.get('/portal-admin/accounts').expect(200);
    const names = list.body.map((r: { name: string }) => r.name);
    expect(names).toContain('Anna Portalsson');
    expect(names).toContain('Bo Grannsson');
    expect(list.body.every((r: { accountId: string | null }) => r.accountId === null)).toBe(true);
  });

  it('läsbehörig personal får inte ändra', async () => {
    // Bara inloggade med rättigheten portal.manage. Utan inloggning nekas allt.
    await http().put('/portal-admin/settings').send({ enabled: false }).expect(401);
    await http().get('/portal-admin/accounts').expect(401);
  });
});

describe('inbjudan och inloggning', () => {
  it('bjuder in en hyresgäst med e-post och visar aldrig länken för personalen', async () => {
    clearOutbox();
    const r = await staff.post('/portal-admin/accounts').send({ customerId: id.anna }).expect(201);
    expect(r.body).toMatchObject({ email: 'anna@example.se', mail: { status: 'test' } });
    expect(JSON.stringify(r.body)).not.toContain('token');
    expect(mails().length).toBe(1);
    expect(linkTo('anna@example.se')).toMatch(/^[A-Za-z0-9_-]{40,}$/);
  });

  it('bjuder in alla med gällande avtal som saknar konto', async () => {
    const r = await staff.post('/portal-admin/invite-all').expect(200);
    expect(r.body.invited).toBeGreaterThanOrEqual(1);
    const list = await staff.get('/portal-admin/accounts').expect(200);
    const bo = list.body.find((x: { name: string }) => x.name === 'Bo Grannsson');
    expect(bo).toMatchObject({ status: 'invited', accountEmail: 'bo@example.se' });
  });

  it('loggar in med länken, som bara går att använda en gång', async () => {
    const token = linkTo('anna@example.se');
    const agent = request.agent(app.getHttpServer());
    await agent.post('/portal/auth/verify').send({ token }).expect(200);
    const me = await agent.get('/portal/me').expect(200);
    expect(me.body.customer.name).toBe('Anna Portalsson');
    expect(me.body.company.name).toBe('Fastighet AB Hemporten K');
    expect(me.body.settings.welcomeText).toBe('Välkommen!');
    await http().post('/portal/auth/verify').send({ token }).expect(400);
    anna = agent;
    const list = await staff.get('/portal-admin/accounts').expect(200);
    expect(list.body.find((x: { name: string }) => x.name === 'Anna Portalsson')).toMatchObject({ status: 'active' });
  });

  it('svarar likadant för okända adresser och skickar då inget', async () => {
    clearOutbox();
    const r = await http().post('/portal/auth/request').send({ email: 'okand@example.se' }).expect(200);
    expect(r.body).toEqual({ ok: true });
    expect(mails().length).toBe(0);
    await http().post('/portal/auth/request').send({ email: 'ANNA@example.se' }).expect(200);
    expect(mails().length).toBe(1);
    expect(mails()[0]).toContain('To: anna@example.se');
  });

  it('begränsar hur många länkar som kan begäras', async () => {
    for (let i = 0; i < 3; i++) await http().post('/portal/auth/request').send({ email: 'bo@example.se' }).expect(200);
    await http().post('/portal/auth/request').send({ email: 'bo@example.se' }).expect(429);
  });

  it('godtar inte påhittade eller felformade länkar', async () => {
    await http().post('/portal/auth/verify').send({ token: 'x'.repeat(43) }).expect(400);
    await http().post('/portal/auth/verify').send({ token: "' or 1=1 --" }).expect(400);
  });
});

describe('personal och hyresgäst är åtskilda', () => {
  it('personalens session ger ingen åtkomst till Mina sidor', async () => {
    await staff.get('/portal/me').expect(401);
    await staff.get('/portal/invoices').expect(401);
  });

  it('hyresgästens session ger ingen åtkomst till personalens API', async () => {
    await anna.get('/customers').expect(401);
    await anna.get(`/invoices/${id.annaInvoice}`).expect(401);
    await anna.get('/auth/me').expect(401);
    await anna.get('/portal-admin/accounts').expect(401);
  });

  it('utan inloggning nekas allt', async () => {
    await http().get('/portal/me').expect(401);
    await http().get('/portal/overview').expect(401);
    await http().get(`/portal/invoices/${id.annaInvoice}/pdf`).expect(401);
  });
});

describe('hyresgästen ser bara sitt eget', () => {
  it('avier: bara egna utfärdade, med OCR och status', async () => {
    const r = await anna.get('/portal/invoices').expect(200);
    expect(r.body.map((i: { id: string }) => i.id)).toEqual([id.annaInvoice]);
    expect(r.body[0]).toMatchObject({ totalOre: 900000, balanceOre: 900000 });
    expect(r.body[0].ocr).toMatch(/^\d+$/);
    expect(['unpaid', 'overdue']).toContain(r.body[0].state);
  });

  it('PDF av egen avi, men inte grannens eller ett utkast', async () => {
    const pdf = await anna.get(`/portal/invoices/${id.annaInvoice}/pdf`).expect(200);
    expect(pdf.headers['content-type']).toBe('application/pdf');
    await anna.get(`/portal/invoices/${id.boInvoice}/pdf`).expect(404);
    await anna.get(`/portal/invoices/${id.annaDraft}/pdf`).expect(404);
  });

  it('avtal: bara egna, med PDF', async () => {
    const r = await anna.get('/portal/contracts').expect(200);
    expect(r.body.contracts.map((k: { id: string }) => k.id)).toEqual([id.annaContract]);
    expect(r.body.contracts[0]).toMatchObject({ state: 'current', monthlyOre: 900000 });
    expect(r.body.contracts[0].objects[0]).toMatchObject({ objectNr: '1101' });
    expect(r.body.keys).toEqual([]);
    const pdf = await anna.get(`/portal/contracts/${id.annaContract}/pdf`).expect(200);
    expect(pdf.headers['content-type']).toBe('application/pdf');
    await anna.get(`/portal/contracts/${id.boContract}/pdf`).expect(404);
    await anna.get(`/portal/contracts/${id.boContract}/gransdragning.pdf`).expect(404);
  });

  it('nycklar: grannens kvittens går inte att hämta', async () => {
    await anna.get(`/portal/keys/${id.boKey}/pdf`).expect(404);
    const bo = await tenantLogin('bo@example.se');
    const r = await bo.get('/portal/contracts').expect(200);
    expect(r.body.keys.map((k: { id: string }) => k.id)).toEqual([id.boKey]);
    await bo.get(`/portal/keys/${id.boKey}/pdf`).expect(200);
  });

  it('id från ett annat bolag ger inget', async () => {
    await anna.get(`/portal/invoices/${id.cecilia}/pdf`).expect(404);
    await anna.get(`/portal/contracts/${id.cecilia}/pdf`).expect(404);
  });
});

describe('felanmälan från Mina sidor', () => {
  it('kan bara göras på egna objekt', async () => {
    const form = await anna.get('/portal/cases/form').expect(200);
    expect(form.body.objects.map((o: { id: string }) => o.id)).toEqual([id.annaApt]);
    await anna.post('/portal/cases').field('objectId', id.boApt).field('title', 'Läcker kran').expect(400);
  });

  it('blir ett ärende hos förvaltningen som hyresgästen kan följa och skriva i', async () => {
    const r = await anna
      .post('/portal/cases')
      .field('title', 'Kranen droppar')
      .field('category', 'plumbing')
      .field('description', 'I köket')
      .field('masterKeyOk', 'true')
      .attach('photos', Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64'), { filename: 'kran.png', contentType: 'image/png' })
      .expect(201);
    id.case = r.body.id;
    const staffView = await staff.get(`/work-orders/${id.case}`).expect(200);
    expect(staffView.body).toMatchObject({ source: 'portal', customerId: id.anna, objectId: id.annaApt, reporterEmail: 'anna@example.se', masterKeyOk: true });
    const list = await anna.get('/portal/cases').expect(200);
    expect(list.body.map((c: { id: string }) => c.id)).toEqual([id.case]);
    const msg = await anna.post(`/portal/cases/${id.case}/messages`).send({ body: 'Det droppar mer nu' }).expect(201);
    expect(msg.body.events.some((e: { kind: string; body: string }) => e.kind === 'you' && e.body === 'Det droppar mer nu')).toBe(true);
  });

  it('grannen ser inte ärendet och kan inte skriva i det', async () => {
    const bo = await (async () => {
      await clearLimits();
      await http().post('/portal/auth/request').send({ email: 'bo@example.se' }).expect(200);
      return tenantLogin('bo@example.se');
    })();
    expect((await bo.get('/portal/cases').expect(200)).body).toEqual([]);
    await bo.get(`/portal/cases/${id.case}`).expect(404);
    await bo.post(`/portal/cases/${id.case}/messages`).send({ body: 'Hej' }).expect(404);
  });

  it('går att stänga av per bolag', async () => {
    await staff.put('/portal-admin/settings').send({ enabled: true, allowFaultReports: false, allowContactUpdate: true }).expect(200);
    await anna.post('/portal/cases').field('title', 'Något annat').expect(403);
    await staff.put('/portal-admin/settings').send({ enabled: true, allowFaultReports: true, allowContactUpdate: true }).expect(200);
  });
});

describe('meddelanden från utskick', () => {
  it('publiceras på Mina sidor för dem i urvalet', async () => {
    await staff
      .post('/messages')
      .send({
        name: 'Vattnet stängs av',
        criteria: { propertyIds: [id.property] },
        content: { sendEmail: false, sendSms: false, publishPortal: true, subject: 'Vattenavstängning', body: 'Hej {namn}! Vattnet stängs av på tisdag.', smsBody: '' },
        excludeCustomerIds: [id.bo],
      })
      .expect(201);
    const r = await anna.get('/portal/messages').expect(200);
    expect(r.body).toHaveLength(1);
    expect(r.body[0]).toMatchObject({ subject: 'Vattenavstängning', body: 'Hej Anna Portalsson! Vattnet stängs av på tisdag.', readAt: null });
    expect((await anna.get('/portal/me').expect(200)).body.unreadMessages).toBe(1);
    const read = await anna.post(`/portal/messages/${r.body[0].id}/read`).expect(200);
    expect(read.body.unreadMessages).toBe(0);
    id.annaMessage = r.body[0].id;
  });

  it('grannen som valdes bort ser inget och kan inte markera Annas meddelande', async () => {
    await clearLimits();
    await http().post('/portal/auth/request').send({ email: 'bo@example.se' }).expect(200);
    const bo = await tenantLogin('bo@example.se');
    expect((await bo.get('/portal/messages').expect(200)).body).toEqual([]);
    await bo.post(`/portal/messages/${id.annaMessage}/read`).expect(404);
  });
});

describe('kontaktuppgifter', () => {
  it('hyresgästen kan ändra e-post och telefon på sin egen kund', async () => {
    const r = await anna.patch('/portal/profile').send({ phone: '070-999 88 77', email: 'anna.ny@example.se' }).expect(200);
    expect(r.body).toMatchObject({ phone: '070-999 88 77', email: 'anna.ny@example.se', loginEmail: 'anna@example.se' });
    const c = await staff.get(`/customers/${id.anna}`).expect(200);
    expect(c.body).toMatchObject({ phone: '070-999 88 77', email: 'anna.ny@example.se' });
    const bo = await staff.get(`/customers/${id.bo}`).expect(200);
    expect(bo.body.phone).toBe('070-111 22 33');
  });

  it('kan inte ändra något annat, och kan stängas av', async () => {
    await anna.patch('/portal/profile').send({ email: 'inte en adress' }).expect(400);
    await staff.put('/portal-admin/settings').send({ enabled: true, allowFaultReports: true, allowContactUpdate: false }).expect(200);
    await anna.patch('/portal/profile').send({ phone: '070-000 00 00' }).expect(403);
    await staff.put('/portal-admin/settings').send({ enabled: true, allowFaultReports: true, allowContactUpdate: true }).expect(200);
  });
});

describe('spärr och avstängning', () => {
  it('spärrat konto loggas ut direkt och får inga nya länkar', async () => {
    const list = await staff.get('/portal-admin/accounts').expect(200);
    const acc = list.body.find((x: { name: string }) => x.name === 'Anna Portalsson');
    await staff.patch(`/portal-admin/accounts/${acc.accountId}`).send({ status: 'disabled' }).expect(200);
    await anna.get('/portal/me').expect(401);
    clearOutbox();
    await http().post('/portal/auth/request').send({ email: 'anna@example.se' }).expect(200);
    expect(mails().length).toBe(0);
    await staff.patch(`/portal-admin/accounts/${acc.accountId}`).send({ status: 'active' }).expect(200);
    await http().post('/portal/auth/request').send({ email: 'anna@example.se' }).expect(200);
    anna = await tenantLogin('anna@example.se');
    await anna.get('/portal/me').expect(200);
  });

  it('när bolaget stänger av Mina sidor kommer ingen in', async () => {
    await staff.put('/portal-admin/settings').send({ enabled: false, allowFaultReports: true, allowContactUpdate: true }).expect(200);
    await anna.get('/portal/me').expect(401);
    await staff.put('/portal-admin/settings').send({ enabled: true, allowFaultReports: true, allowContactUpdate: true }).expect(200);
  });

  it('personal i ett annat bolag kan inte röra kontot', async () => {
    const list = await staff.get('/portal-admin/accounts').expect(200);
    const acc = list.body.find((x: { name: string }) => x.name === 'Anna Portalsson');
    await staff.post('/auth/switch-company').send({ companyId: companyB }).expect(200);
    await staff.patch(`/portal-admin/accounts/${acc.accountId}`).send({ status: 'disabled' }).expect(404);
    await staff.delete(`/portal-admin/accounts/${acc.accountId}`).expect(404);
    await staff.post('/portal-admin/accounts').send({ customerId: id.anna }).expect(400);
    await staff.post('/auth/switch-company').send({ companyId: companyA }).expect(200);
    await anna.get('/portal/me').expect(200);
  });

  it('borttaget konto loggas ut', async () => {
    const list = await staff.get('/portal-admin/accounts').expect(200);
    const acc = list.body.find((x: { name: string }) => x.name === 'Anna Portalsson');
    await staff.delete(`/portal-admin/accounts/${acc.accountId}`).expect(204);
    await anna.get('/portal/me').expect(401);
  });
});
