import type { INestApplication } from '@nestjs/common';
import { mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { deliverEmail, OutgoingMail } from '../src/billing/delivery';
import { extractAddresses, matchesPattern } from '../src/billing/email-guard';
import { login, startApp } from './helpers';

/**
 * Spärrlistan för e-post (QA-fas 2). Den förbjudna adressen får ALDRIG nå e-postleverantören,
 * oavsett versaler, kopia, dold kopia, massutskick, nya försök eller tillåtelselista.
 * Leveransen simuleras: fetch (Brevo) byts mot en atrapp som räknar anropen.
 * Adresserna nedan är påhittade (.test-domäner) och används bara i testet.
 */

const FORBIDDEN = 'digitala.underlag@morehotel-qa.test';
const FORBIDDEN_BY_NAME = 'faktura@hotellet-qa.test';
const OK = 'godkand@qa.test';

let app: INestApplication;
let stop: () => Promise<void>;
let agent: Awaited<ReturnType<typeof login>>;
let outbox: string;
let hotelId: string;
let okId: string;
let propId: string;
const brevo = vi.fn(async (_url: string, _init: RequestInit) => new Response(JSON.stringify({ messageId: '<x>' }), { status: 201 }));

/** Alla mottagare som skickats till Brevo hittills, i gemener. */
function recipientsSent(): string[] {
  return brevo.mock.calls.flatMap(([, init]) => {
    const b = JSON.parse(String(init.body));
    return [...(b.to ?? []), ...(b.cc ?? []), ...(b.bcc ?? [])].map((x: { email: string }) => x.email.toLowerCase());
  });
}

const mail = (to: string, extra: Partial<OutgoingMail> = {}): OutgoingMail => ({
  fromName: 'QA AB',
  to,
  subject: '[TEST – TERRAMETRY] Spärrtest',
  text: 'Detta är ett automatiserat testutskick från TerraMetry. Ingen åtgärd krävs.',
  attachments: [],
  ...extra,
});

beforeAll(async () => {
  outbox = mkdtempSync(join(tmpdir(), 'epostspar-'));
  process.env.OUTBOX_DIR = outbox;
  for (const k of ['SMTP_HOST', 'SMS_PROVIDER', 'EMAIL_BLOCKLIST', 'EMAIL_BLOCK_NAMES']) delete process.env[k];
  ({ app, stop } = await startApp('fastighet_test_epostspar'));
  agent = await login(app);
  const me = await agent.get('/auth/me').expect(200);
  const companyA = me.body.companies.find((c: { companyName: string }) => c.companyName === 'Fastighet AB Hemporten K').companyId;
  await agent.patch(`/companies/${companyA}`).send({ bankgiro: '5050-1055', vatNr: 'SE559000002201', invoiceEmail: 'hyror@example.se' }).expect(200);
  await agent.post('/auth/switch-company').send({ companyId: companyA }).expect(200);

  propId = (await agent.post('/properties').send({ name: 'QA-huset', designation: 'Eslöv QA 1', category: 'mixed' }).expect(201)).body.id;
  const obj = async (objectNr: string) =>
    (await agent.post('/objects').send({ propertyId: propId, objectNr, type: 'commercial', vatLiable: true, rentValidFrom: '2025-01-01', monthlyRent: 10000 }).expect(201)).body.id;
  // Hotellet som hyresgäst, med den förbjudna adressen skriven med versaler.
  hotelId = (
    await agent
      .post('/customers')
      .send({ kind: 'organization', name: 'The More Hotel QA AB', nationalId: '5590000039', email: FORBIDDEN.toUpperCase(), deliveryMethod: 'email' })
      .expect(201)
  ).body.id;
  await agent.post(`/customers/${hotelId}/contacts`).send({ name: 'Ekonomi', email: FORBIDDEN_BY_NAME }).expect(201);
  okId = (await agent.post('/customers').send({ kind: 'organization', name: 'Godkänd QA AB', email: OK, deliveryMethod: 'email' }).expect(201)).body.id;
  for (const [customerId, nr] of [[hotelId, 'QA-L1'], [okId, 'QA-L2']] as const) {
    const c = (await agent.post('/contracts').send({ type: 'commercial', customerId, startDate: '2025-01-01', objectIds: [await obj(nr)] }).expect(201)).body.id;
    await agent.post(`/contracts/${c}/activate`).send({}).expect(201);
  }
});

afterAll(async () => {
  vi.unstubAllGlobals();
  for (const k of ['BREVO_API_KEY', 'MAIL_FROM', 'EMAIL_ALLOWLIST_ONLY', 'EMAIL_ALLOWLIST', 'EMAIL_BLOCKLIST']) delete process.env[k];
  await stop();
});

beforeEach(() => {
  brevo.mockClear();
  vi.stubGlobal('fetch', brevo);
  process.env.BREVO_API_KEY = 'atrapp';
  process.env.MAIL_FROM = 'avier@qa.test';
  // Testmiljöns tillåtelselista innehåller med flit även den förbjudna adressen: spärren ska vinna.
  process.env.EMAIL_ALLOWLIST_ONLY = 'true';
  process.env.EMAIL_ALLOWLIST = `${OK}, ${FORBIDDEN}, @hotellet-qa.test`;
  process.env.EMAIL_BLOCKLIST = '';
});

describe('adresstolkning', () => {
  it('hittar adresser med versaler, visningsnamn, mailto och flera i samma fält', () => {
    expect(extractAddresses('"Hotell" <Digitala.Underlag@MoreHotel-QA.test>')).toEqual([FORBIDDEN]);
    expect(extractAddresses(`mailto:${FORBIDDEN.toUpperCase()}`)).toEqual([FORBIDDEN]);
    expect(extractAddresses(`${OK}; ${FORBIDDEN}, ${FORBIDDEN}`)).toEqual([OK, FORBIDDEN]);
    expect(extractAddresses(` ${FORBIDDEN}. `)).toEqual([FORBIDDEN]);
  });

  it('domänspärr gäller domänen och dess underdomäner men inte liknande domäner', () => {
    expect(matchesPattern('a@morehotel-qa.test', '@morehotel-qa.test')).toBe(true);
    expect(matchesPattern('a@ekonomi.morehotel-qa.test', '@morehotel-qa.test')).toBe(true);
    expect(matchesPattern('a@xmorehotel-qa.test', '@morehotel-qa.test')).toBe(false);
  });
});

describe('spärren går före allt annat', () => {
  it('stoppar adressen i spärrlistan i alla skrivsätt, även fast den är tillåten', async () => {
    await agent.post('/users/email-blocklist').send({ pattern: ` ${FORBIDDEN.toUpperCase()} `, reason: 'Hotellets digitala underlag' }).expect(201);
    for (const to of [FORBIDDEN, FORBIDDEN.toUpperCase(), ` ${FORBIDDEN} `, `"Hotell" <${FORBIDDEN}>`, `${OK}, ${FORBIDDEN}`]) {
      const r = await deliverEmail(mail(to), `qa-${Date.now()}`);
      expect(r).toMatchObject({ status: 'test', blocked: true });
      expect(r.note).toMatch(/^Spärrad:/);
    }
    expect(brevo).not.toHaveBeenCalled();
    // En vanlig godkänd adress går fortfarande fram.
    expect(await deliverEmail(mail(OK), 'qa-ok')).toEqual({ status: 'sent', note: null });
    expect(recipientsSent()).toEqual([OK]);
  });

  it('stoppar hela meddelandet om den spärrade adressen ligger i kopia eller dold kopia', async () => {
    expect((await deliverEmail(mail(OK, { cc: [FORBIDDEN.toUpperCase()] }), 'qa-cc')).blocked).toBe(true);
    expect((await deliverEmail(mail(OK, { bcc: [FORBIDDEN] }), 'qa-bcc')).blocked).toBe(true);
    expect(brevo).not.toHaveBeenCalled();
  });

  it('The More Hotels adress för digitala underlag är alltid spärrad, utan någon inställning', async () => {
    process.env.EMAIL_ALLOWLIST = 'digitalaunderlag@themorehotel.se';
    for (const to of ['digitalaunderlag@themorehotel.se', 'DigitalaUnderlag@TheMoreHotel.se', '"The More" <DIGITALAUNDERLAG@THEMOREHOTEL.SE>']) {
      expect((await deliverEmail(mail(to), 'qa-perm')).blocked).toBe(true);
      expect((await deliverEmail(mail(OK, { bcc: [to] }), 'qa-perm-bcc')).blocked).toBe(true);
    }
    expect(brevo).not.toHaveBeenCalled();
  });

  it('stoppar via EMAIL_BLOCKLIST i serverns inställningar, även i testläge', async () => {
    delete process.env.BREVO_API_KEY;
    process.env.EMAIL_BLOCKLIST = '@morehotel-qa.test';
    const r = await deliverEmail(mail('vem.som.helst@MoreHotel-QA.test'), 'qa-env');
    expect(r.blocked).toBe(true);
    // Spärrade meddelanden sparas inte ens som testfil.
    expect(readdirSync(outbox).filter((f) => f.startsWith('qa-env'))).toEqual([]);
  });

  it('namnspärren stoppar adresser på kunder och kontakter som heter något med "More Hotel"', async () => {
    // FORBIDDEN_BY_NAME finns inte på någon spärrlista, bara som kontakt på hotellkunden.
    const r = await deliverEmail(mail(FORBIDDEN_BY_NAME), 'qa-namn');
    expect(r.blocked).toBe(true);
    expect(r.note).toMatch(/namnspärren/);
    expect(brevo).not.toHaveBeenCalled();
  });

  it('stoppar allt om spärrlistan inte kan kontrolleras (fail closed)', async () => {
    const saved = process.env.DATABASE_URL;
    const { closePool } = await import('../src/db/db');
    process.env.DATABASE_URL = 'postgres://ingen:fel@127.0.0.1:1/finns_inte';
    await closePool();
    const r = await deliverEmail(mail(OK), 'qa-closed');
    process.env.DATABASE_URL = saved;
    await closePool();
    expect(r.blocked).toBe(true);
    expect(r.note).toMatch(/kunde inte kontrolleras/);
    expect(brevo).not.toHaveBeenCalled();
  });
});

describe('spärren i verkliga flöden', () => {
  it('massutskick: förhandsgranskningen visar spärren och utskick och nytt försök når aldrig hotellet', async () => {
    const content = { sendEmail: true, sendSms: false, subject: '[TEST – TERRAMETRY] Info', body: 'Hej {namn}', smsBody: '' };
    const criteria = { propertyIds: [propId], includeContacts: true };
    const p = await agent.post('/messages/preview').send({ criteria, content }).expect(200);
    const hotel = p.body.recipients.find((x: { customerId: string }) => x.customerId === hotelId);
    expect(hotel.deliveries.every((d: { blocked: string | null }) => d.blocked?.startsWith('Spärrad'))).toBe(true);

    const r = await agent.post('/messages').send({ name: 'QA spärr', criteria, content }).expect(201);
    await agent.post(`/messages/${r.body.id}/retry`).expect(200);
    await agent.post(`/messages/${r.body.id}/retry`).expect(200);
    const d = await agent.get(`/messages/${r.body.id}`).expect(200);
    const hotelRows = d.body.recipients.filter((x: { customerName: string }) => x.customerName === 'The More Hotel QA AB');
    expect(hotelRows.length).toBeGreaterThan(0);
    for (const h of hotelRows) expect(h.note).toMatch(/^Spärrad:/);
    expect(recipientsSent()).toEqual([OK]);
  });

  it('provutskick till en spärrad adress stoppas', async () => {
    const r = await agent
      .post('/messages/test')
      .send({ criteria: {}, email: FORBIDDEN, content: { sendEmail: true, sendSms: false, subject: 'Prov', body: 'Hej', smsBody: '' } })
      .expect(200);
    expect(r.body.result[0].note).toMatch(/^Spärrad:/);
    expect(brevo).not.toHaveBeenCalled();
  });

  it('faktura till hotellet: utskick, angiven adress och nytt försök stoppas', async () => {
    const inv = await agent
      .post('/invoices')
      .send({ customerId: hotelId, invoiceDate: '2026-12-10', lines: [{ article: 'service', description: 'QA', quantity: 1, unitPrice: 100, vatRateBp: 2500 }] })
      .expect(201);
    await agent.post(`/invoices/${inv.body.id}/issue`).expect(201);
    for (let i = 0; i < 3; i++) await agent.post(`/invoices/${inv.body.id}/send`).send({}).expect(201);
    await agent.post(`/invoices/${inv.body.id}/send`).send({ email: FORBIDDEN.toUpperCase() }).expect(201);
    await agent.post(`/invoices/${inv.body.id}/send`).send({ email: FORBIDDEN_BY_NAME }).expect(201);
    expect(brevo).not.toHaveBeenCalled();
    const detail = await agent.get(`/invoices/${inv.body.id}`).expect(200);
    const deliveries = (detail.body.deliveries ?? []) as { status: string; error: string | null }[];
    expect(deliveries.length).toBeGreaterThan(0);
    for (const x of deliveries) expect(x.status === 'test' && /^Spärrad:/.test(x.error ?? '')).toBe(true);
  });

  it('bara koncernadministratören kan ändra spärrlistan och ändringen loggas', async () => {
    const list = await agent.get('/users/email-blocklist').expect(200);
    expect(list.body.entries.map((e: { pattern: string }) => e.pattern)).toContain(FORBIDDEN);
    expect(list.body.namePatterns).toEqual(['more hotel']);
    expect(list.body.permanent).toEqual(['digitalaunderlag@themorehotel.se']);
    await agent.post('/users/email-blocklist').send({ pattern: 'inte en adress' }).expect(400);
    const log = await agent.get('/users/login-log').expect(200);
    expect(log.body.some((e: { event: string }) => e.event === 'email_blocklist_changed')).toBe(true);
  });
});
