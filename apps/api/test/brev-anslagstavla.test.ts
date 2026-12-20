import type { INestApplication } from '@nestjs/common';
import { mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { noticeState } from '../src/messages/notices';
import { today } from '../src/common/money';
import { login, startApp } from './helpers';

/**
 * Meddelanden: brev som skrivs ut som PDF och anslagstavlan som hyresgästerna ser på Mina sidor.
 */

let app: INestApplication;
let stop: () => Promise<void>;
let staff: Awaited<ReturnType<typeof login>>;
let outbox: string;
let companyA: string;
let companyB: string;
const id: Record<string, string> = {};

const http = () => request(app.getHttpServer());
const binary = (res: request.Response, cb: (err: Error | null, body: Buffer) => void) => {
  const chunks: Buffer[] = [];
  res.on('data', (c: Buffer) => chunks.push(c));
  res.on('end', () => cb(null, Buffer.concat(chunks)));
};

function linkTo(email: string): string {
  const hit = readdirSync(outbox)
    .map((f) => readFileSync(join(outbox, f), 'utf8'))
    .filter((m) => m.includes(`To: ${email}`))
    .map((m) => m.replace(/=\r?\n/g, '').replace(/=3D/g, '='))
    .map((m) => m.match(/mina-sidor\/inloggning\?token=([A-Za-z0-9_-]+)/)?.[1])
    .filter(Boolean)
    .pop();
  if (!hit) throw new Error(`Ingen länk till ${email}`);
  return hit;
}

function addDays(d: string, n: number) {
  const x = new Date(`${d}T12:00:00Z`);
  x.setUTCDate(x.getUTCDate() + n);
  return x.toISOString().slice(0, 10);
}

const content = {
  subject: 'Stambyte i {fastighet}',
  body: 'Hej {förnamn}!\n\nVi byter stammar i {fastighet} ({adress}).\n\nVänliga hälsningar\n{bolag}',
};

beforeAll(async () => {
  outbox = mkdtempSync(join(tmpdir(), 'utkorg-brev-'));
  process.env.OUTBOX_DIR = outbox;
  for (const k of ['BREVO_API_KEY', 'SMTP_HOST', 'EMAIL_ALLOWLIST_ONLY']) delete process.env[k];
  ({ app, stop } = await startApp('fastighet_test_brev'));
  staff = await login(app);
  const me = await staff.get('/auth/me').expect(200);
  const byName = (n: string) => me.body.companies.find((c: { companyName: string }) => c.companyName === n).companyId as string;
  companyA = byName('Fastighet AB Hemporten K');
  companyB = byName('P Dahlqvist Förvaltning AB');
  await staff.post('/auth/switch-company').send({ companyId: companyA }).expect(200);

  id.kornet = (await staff.post('/properties').send({ name: 'Kornet', designation: 'Malmö Kornet 6', category: 'residential', addressLine: 'Kornvägen 6', postalCode: '211 20', city: 'Malmö' }).expect(201)).body.id;
  id.ugglan = (await staff.post('/properties').send({ name: 'Ugglan', designation: 'Malmö Ugglan 11', category: 'residential' }).expect(201)).body.id;
  const obj = async (propertyId: string, body: Record<string, unknown>) =>
    (await staff.post('/objects').send({ propertyId, rentValidFrom: '2024-01-01', monthlyRent: 5000, type: 'apartment', ...body }).expect(201)).body.id;
  const a1 = await obj(id.kornet, { objectNr: '1001', apartmentNr: '1102', addressLine: 'Kornvägen 6A' });
  const a2 = await obj(id.kornet, { objectNr: '1002' });
  const b1 = await obj(id.ugglan, { objectNr: '2001' });

  const mk = async (key: string, body: Record<string, unknown>) => {
    id[key] = (await staff.post('/customers').send({ kind: 'person', deliveryMethod: 'email', ...body }).expect(201)).body.id;
  };
  // Anna har egen adress, Bertil saknar adress (bor i objektet), Cecilia hyr i Ugglan som saknar postnummer
  await mk('anna', { name: 'Anna Andersson', email: 'anna@example.se', addressLine: 'Annagatan 1', postalCode: '222 22', city: 'Lund' });
  await mk('bertil', { name: 'Bertil Berg', email: 'bertil@example.se' });
  await mk('cecilia', { name: 'Cecilia Carlsson', email: 'cecilia@example.se' });
  const contract = async (customerId: string, objectId: string) => {
    const k = (await staff.post('/contracts').send({ type: 'residential', customerId, startDate: '2025-01-01', objectIds: [objectId] }).expect(201)).body.id;
    await staff.post(`/contracts/${k}/activate`).send({}).expect(201);
  };
  await contract(id.anna, a1);
  await contract(id.bertil, a2);
  await contract(id.cecilia, b1);
});

afterAll(async () => stop());

describe('brev', () => {
  it('förhandsgranskar med kopplingsfält och adress för fönsterkuvert', async () => {
    const r = await staff.post('/letters/preview').send({ criteria: {}, content }).expect(200);
    expect(r.body.recipients.map((x: { name: string }) => x.name)).toEqual(['Anna Andersson', 'Bertil Berg', 'Cecilia Carlsson']);
    const [anna, bertil, cecilia] = r.body.recipients;
    expect(anna.subject).toBe('Stambyte i Kornet');
    expect(anna.body).toContain('Hej Anna!');
    expect(anna.body).toContain('Kornvägen 6A');
    expect(anna.body).toContain('Fastighet AB Hemporten K');
    expect(anna).toMatchObject({ addressSource: 'customer', address: { addressLine: 'Annagatan 1', postalCode: '222 22', city: 'Lund' } });
    // Ingen egen adress: objektets adress med fastighetens postnummer och ort
    expect(bertil).toMatchObject({ addressSource: 'object', address: { addressLine: 'Kornvägen 6', postalCode: '211 20', city: 'Malmö' } });
    expect(cecilia.addressSource).toBeNull();
    expect(r.body.summary).toEqual({ tenants: 3, missingAddress: 1 });
    expect(r.body.issues).toEqual([]);
  });

  it('kan begränsas till en fastighet eller en enda hyresgäst', async () => {
    const p = await staff.post('/letters/preview').send({ criteria: { propertyIds: [id.ugglan] }, content }).expect(200);
    expect(p.body.recipients.map((x: { name: string }) => x.name)).toEqual(['Cecilia Carlsson']);
    const one = await staff.post('/letters/preview').send({ criteria: { customerIds: [id.bertil] }, content }).expect(200);
    expect(one.body.recipients.map((x: { name: string }) => x.name)).toEqual(['Bertil Berg']);
  });

  it('säger till om tom text och okända kopplingsfält', async () => {
    const r = await staff.post('/letters/preview').send({ criteria: {}, content: { subject: '', body: 'Hej {okänt}' } }).expect(200);
    expect(r.body.issues).toEqual(['Skriv en rubrik', 'Okänt kopplingsfält: {okänt}']);
    await staff.post('/letters').send({ name: 'Fel', criteria: {}, content: { subject: '', body: 'x' } }).expect(400);
  });

  it('sparar brevet, visar det på hyresgästen och skriver ut PDF', async () => {
    const r = await staff.post('/letters').send({ name: 'Stambyte 2027', criteria: {}, content, excludeCustomerIds: [id.cecilia] }).expect(201);
    expect(r.body.letterNr).toBe(1);
    id.letter = r.body.id;

    const d = await staff.get(`/letters/${id.letter}`).expect(200);
    expect(d.body).toMatchObject({ name: 'Stambyte 2027', recipientCount: 2, printedAt: null });
    expect(d.body.recipients.map((x: { customerName: string }) => x.customerName)).toEqual(['Anna Andersson', 'Bertil Berg']);
    id.annaLetter = d.body.recipients[0].id;

    const list = await staff.get('/letters').expect(200);
    expect(list.body[0]).toMatchObject({ letterNr: 1, recipientCount: 2, missingAddress: 0 });

    const forAnna = await staff.get(`/letters/customer/${id.anna}`).expect(200);
    expect(forAnna.body).toHaveLength(1);
    expect(forAnna.body[0]).toMatchObject({ letterName: 'Stambyte 2027', subject: 'Stambyte i Kornet' });

    const one = await staff.get(`/letters/${id.letter}/pdf?mottagare=${id.annaLetter}`).buffer(true).parse(binary).expect(200);
    expect(one.headers['content-type']).toBe('application/pdf');
    expect((one.body as Buffer).subarray(0, 5).toString()).toBe('%PDF-');
    // Ett enskilt brev markerar inte hela brevutskicket som utskrivet
    expect((await staff.get(`/letters/${id.letter}`).expect(200)).body.printedAt).toBeNull();

    const all = await staff.get(`/letters/${id.letter}/pdf`).buffer(true).parse(binary).expect(200);
    expect((all.body as Buffer).length).toBeGreaterThan((one.body as Buffer).length);
    expect((await staff.get(`/letters/${id.letter}`).expect(200)).body.printedAt).not.toBeNull();
  });

  it('ett långt brev flyter över på flera sidor', async () => {
    const long = { subject: 'Långt brev', body: Array.from({ length: 120 }, (_, i) => `Rad ${i + 1} med lite text om {fastighet}.`).join('\n') };
    const r = await staff.post('/letters').send({ name: 'Långt', criteria: { customerIds: [id.anna] }, content: long }).expect(201);
    const pdf = await staff.get(`/letters/${r.body.id}/pdf`).buffer(true).parse(binary).expect(200);
    const pages = (pdf.body as Buffer).toString('latin1').match(/\/Type \/Page\b/g)?.length ?? 0;
    expect(pages).toBeGreaterThanOrEqual(2);
    await staff.delete(`/letters/${r.body.id}`).expect(204);
    await staff.get(`/letters/${r.body.id}`).expect(404);
  });

  it('andra bolag ser inte brevet', async () => {
    await staff.post('/auth/switch-company').send({ companyId: companyB }).expect(200);
    await staff.delete(`/letters/${id.letter}`).expect(404);
    await staff.post('/auth/switch-company').send({ companyId: companyA }).expect(200);
    await http().get('/letters').expect(401);
  });
});

describe('anslagstavla', () => {
  const t = today();

  it('räknar ut om ett anslag är aktuellt, kommande eller avslutat', () => {
    expect(noticeState({ publishFrom: '2026-01-01', publishUntil: null }, '2026-06-01')).toBe('active');
    expect(noticeState({ publishFrom: '2026-07-01', publishUntil: null }, '2026-06-01')).toBe('upcoming');
    expect(noticeState({ publishFrom: '2026-01-01', publishUntil: '2026-05-31' }, '2026-06-01')).toBe('expired');
    expect(noticeState({ publishFrom: '2026-06-01', publishUntil: '2026-06-01' }, '2026-06-01')).toBe('active');
  });

  it('skapar anslag för bolaget och för en fastighet', async () => {
    id.all = (await staff.post('/notices').send({ title: 'Julstängt', body: 'Kontoret är stängt i jul.', publishFrom: t }).expect(201)).body.id;
    id.kornetNotice = (await staff.post('/notices').send({ title: 'Tvättstugan renoveras', body: 'Vecka 3.', propertyId: id.kornet, pinned: true, publishFrom: t, publishUntil: addDays(t, 30) }).expect(201)).body.id;
    id.ugglanNotice = (await staff.post('/notices').send({ title: 'Hissen byts', body: 'I Ugglan.', propertyId: id.ugglan, publishFrom: t }).expect(201)).body.id;
    id.future = (await staff.post('/notices').send({ title: 'Kommande', body: 'Senare.', publishFrom: addDays(t, 10) }).expect(201)).body.id;
    id.old = (await staff.post('/notices').send({ title: 'Gammalt', body: 'Förr.', publishFrom: addDays(t, -10), publishUntil: addDays(t, -1) }).expect(201)).body.id;

    const list = await staff.get('/notices').expect(200);
    const byTitle = Object.fromEntries(list.body.map((n: { title: string; state: string }) => [n.title, n]));
    expect(byTitle['Tvättstugan renoveras']).toMatchObject({ state: 'active', propertyName: 'Kornet', pinned: true });
    expect(byTitle['Kommande'].state).toBe('upcoming');
    expect(byTitle['Gammalt'].state).toBe('expired');
    expect(list.body[0].title).toBe('Tvättstugan renoveras');
  });

  it('kontrollerar datum och fastighet', async () => {
    const r = await staff.post('/notices').send({ title: 'X', body: 'Y', publishFrom: t, publishUntil: addDays(t, -1) }).expect(400);
    expect(JSON.stringify(r.body)).toContain('Sista dag');
    await staff.post('/auth/switch-company').send({ companyId: companyB }).expect(200);
    await staff.post('/notices').send({ title: 'X', body: 'Y', propertyId: id.kornet, publishFrom: t }).expect(400);
    await staff.patch(`/notices/${id.all}`).send({ title: 'X', body: 'Y', publishFrom: t }).expect(404);
    await staff.post('/auth/switch-company').send({ companyId: companyA }).expect(200);
  });

  it('hyresgästen ser bara aktuella anslag för bolaget och sin egen fastighet på Mina sidor', async () => {
    await staff.put('/portal-admin/settings').send({ enabled: true, allowFaultReports: true, allowContactUpdate: true }).expect(200);
    await staff.post('/portal-admin/accounts').send({ customerId: id.anna }).expect(201);
    const anna = request.agent(app.getHttpServer());
    await anna.post('/portal/auth/verify').send({ token: linkTo('anna@example.se') }).expect(200);

    const r = await anna.get('/portal/notices').expect(200);
    expect(r.body.map((n: { title: string }) => n.title)).toEqual(['Tvättstugan renoveras', 'Julstängt']);
    const o = await anna.get('/portal/overview').expect(200);
    expect(o.body.notices).toHaveLength(2);

    // Ändra och ta ner
    await staff.patch(`/notices/${id.kornetNotice}`).send({ title: 'Tvättstugan renoveras v. 4', body: 'Vecka 4.', propertyId: id.kornet, pinned: true, publishFrom: t }).expect(200);
    await staff.post(`/notices/${id.all}/end`).expect(200);
    const after = await anna.get('/portal/notices').expect(200);
    expect(after.body.map((n: { title: string }) => n.title)).toEqual(['Tvättstugan renoveras v. 4']);
    const ended = (await staff.get('/notices').expect(200)).body.find((n: { id: string }) => n.id === id.all);
    expect(ended.state).toBe('expired');

    await staff.delete(`/notices/${id.kornetNotice}`).expect(204);
    expect((await anna.get('/portal/notices').expect(200)).body).toEqual([]);
    await http().get('/portal/notices').expect(401);
  });
});
