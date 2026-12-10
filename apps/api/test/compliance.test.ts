import type { INestApplication } from '@nestjs/common';
import { mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { today } from '../src/common/money';
import { addDays, addMonths, digestText, itemStatus, nextDueAfter } from '../src/compliance/compliance';
import { login, startApp } from './helpers';

/**
 * Myndighetskrav och egenkontroll är klara när krav kan läggas på fastigheter
 * (fritt eller från mallar), när påminnelser dyker upp inom framförhållningen,
 * när en registrerad kontroll flyttar fram nästa datum, när anmärkningar
 * bevakas tills de åtgärdats, när protokoll kan laddas upp och när
 * sammanfattningen skickas till valda mottagare.
 */

let app: INestApplication;
let stop: () => Promise<void>;
let agent: Awaited<ReturnType<typeof login>>;
let outbox: string;
let companyA: string;
let companyB: string;
const id: Record<string, string> = {};
const now = today();

beforeAll(async () => {
  outbox = mkdtempSync(join(tmpdir(), 'utkorg-myndighetskrav-'));
  process.env.OUTBOX_DIR = outbox;
  delete process.env.SMTP_HOST;
  delete process.env.BREVO_API_KEY;
  ({ app, stop } = await startApp('fastighet_test_myndighetskrav'));
  agent = await login(app);
  const me = await agent.get('/auth/me').expect(200);
  id.admin = me.body.user.id;
  companyA = me.body.companies.find((c: { companyName: string }) => c.companyName === 'Fastighet AB Hemporten K').companyId;
  companyB = me.body.companies.find((c: { companyName: string }) => c.companyName !== 'Fastighet AB Hemporten K').companyId;
  await agent.post('/auth/switch-company').send({ companyId: companyA }).expect(200);
  const p = await agent.post('/properties').send({ name: 'Kornet', designation: 'Malmö Kornet 6', category: 'residential' }).expect(201);
  id.property = p.body.id;
  const p2 = await agent.post('/properties').send({ name: 'Hjärpen', designation: 'Malmö Hjärpen 9', category: 'residential' }).expect(201);
  id.property2 = p2.body.id;
  await agent.put(`/properties/${id.property}/technical`).send({ ovkDate: addMonths(now, -12), energyDeclarationDate: addMonths(now, -60) }).expect(200);
  const s = await agent.post('/suppliers').send({ name: 'Ventkontroll Syd AB', email: 'ovk@example.se' }).expect(201);
  id.supplier = s.body.id;
});

afterAll(async () => {
  await stop();
});

describe('regler utan databas', () => {
  it('lägger till månader och stannar på månadens sista dag', () => {
    expect(addMonths('2026-01-31', 1)).toBe('2026-02-28');
    expect(addMonths('2024-01-31', 1)).toBe('2024-02-29');
    expect(addMonths('2026-11-15', 36)).toBe('2029-11-15');
    expect(nextDueAfter('2026-05-10', 12)).toBe('2027-05-10');
    expect(nextDueAfter('2026-05-10', null)).toBeNull();
  });

  it('räknar status ur nästa datum och framförhållning', () => {
    const base = { active: true, lastDone: null, leadDays: 30, intervalMonths: 12 };
    expect(itemStatus({ ...base, nextDue: '2026-01-01' }, '2026-02-01')).toBe('overdue');
    expect(itemStatus({ ...base, nextDue: '2026-02-20' }, '2026-02-01')).toBe('due');
    expect(itemStatus({ ...base, nextDue: '2026-06-01' }, '2026-02-01')).toBe('ok');
    expect(itemStatus({ ...base, nextDue: null }, '2026-02-01')).toBe('no_date');
    expect(itemStatus({ ...base, intervalMonths: null, nextDue: null, lastDone: '2025-01-01' }, '2026-02-01')).toBe('done');
    expect(itemStatus({ ...base, active: false, nextDue: '2026-01-01' }, '2026-02-01')).toBe('inactive');
  });
});

describe('krav och mallar', () => {
  it('lägger standardkontroller på flera fastigheter och tar datum från Teknik och underhåll', async () => {
    const r = await agent
      .post('/compliance/standard')
      .send({ propertyIds: [id.property, id.property2], templateKeys: ['ovk', 'sba', 'energideklaration'], responsibleUserId: id.admin })
      .expect(201);
    expect(r.body).toEqual({ created: 6, skipped: 0 });
    const again = await agent.post('/compliance/standard').send({ propertyIds: [id.property], templateKeys: ['ovk', 'hiss'] }).expect(201);
    expect(again.body).toEqual({ created: 1, skipped: 1 });

    const items = (await agent.get(`/compliance/items?propertyId=${id.property}`).expect(200)).body;
    const ovk = items.find((i: { templateKey: string }) => i.templateKey === 'ovk');
    expect(ovk).toMatchObject({ lastDone: addMonths(now, -12), nextDue: addMonths(now, 24), intervalMonths: 36, responsibleName: expect.any(String) });
    expect(ovk.checklist.length).toBeGreaterThan(3);
    const energy = items.find((i: { templateKey: string }) => i.templateKey === 'energideklaration');
    expect(energy).toMatchObject({ nextDue: addMonths(now, 60), status: 'ok' });
    const sba = items.find((i: { templateKey: string }) => i.templateKey === 'sba');
    expect(sba).toMatchObject({ nextDue: null, status: 'no_date' });
    id.ovk = ovk.id;
    id.sba = sba.id;
  });

  it('skapar ett eget krav och räknar nästa datum från senast utförd', async () => {
    const r = await agent
      .post('/compliance/items')
      .send({
        propertyId: id.property,
        name: 'Takskyddsanordningar',
        category: 'other',
        kind: 'self',
        intervalMonths: 12,
        leadDays: 30,
        lastDone: addDays(addMonths(now, -12), 10),
        checklist: ['Takstegar', 'Glidskydd'],
        supplierId: id.supplier,
      })
      .expect(201);
    expect(r.body).toMatchObject({ name: 'Takskyddsanordningar', nextDue: addDays(now, 10), status: 'due', kindLabel: 'Egenkontroll', supplierName: 'Ventkontroll Syd AB' });
    id.tak = r.body.id;
  });

  it('kräver att fastighet och leverantör hör till valt bolag', async () => {
    await agent.post('/compliance/items').send({ propertyId: id.property, name: 'X', supplierId: '00000000-0000-0000-0000-000000000001' }).expect(400);
    await agent.post('/auth/switch-company').send({ companyId: companyB }).expect(200);
    await agent.post('/compliance/items').send({ propertyId: id.property, name: 'X' }).expect(400);
    const list = (await agent.get('/compliance/items').expect(200)).body;
    expect(list).toHaveLength(0);
    await agent.post('/auth/switch-company').send({ companyId: companyA }).expect(200);
  });
});

describe('påminnelser och kontroller', () => {
  it('visar krav inom framförhållningen och krav utan datum', async () => {
    const alerts = (await agent.get('/compliance/alerts').expect(200)).body;
    const kinds = alerts.map((a: { kind: string; itemName: string }) => `${a.kind}:${a.itemName}`);
    expect(kinds).toContain('due:Takskyddsanordningar');
    expect(kinds).toContain('no_date:Systematiskt brandskyddsarbete (SBA)');
    expect(kinds).not.toContain('due:OVK, obligatorisk ventilationskontroll');
    const s = (await agent.get('/compliance/summary').expect(200)).body;
    expect(s).toMatchObject({ total: 8, due: 1, noDate: 5, within30: 1, propertiesWithout: 0 });
  });

  it('registrerar en kontroll med anmärkningar, flyttar fram datumet och bevakar åtgärden', async () => {
    const performed = addDays(now, -2);
    const r = await agent
      .post(`/compliance/items/${id.tak}/inspections`)
      .send({
        performedDate: performed,
        performedBy: 'Fastighetsskötare Ola',
        result: 'remarks',
        summary: 'Glidskydd saknas på gårdshuset',
        checklist: [
          { text: 'Takstegar', status: 'ok' },
          { text: 'Glidskydd', status: 'remark', note: 'Saknas på gårdshuset' },
        ],
      })
      .expect(201);
    expect(r.body).toMatchObject({ lastDone: performed, nextDue: addMonths(performed, 12), status: 'ok', openRemarks: 1, lastResult: 'remarks' });
    const x = r.body.inspections[0];
    expect(x).toMatchObject({ remedyDue: addDays(performed, 30), signedByName: expect.any(String) });
    id.inspection = x.id;

    const alerts = (await agent.get('/compliance/alerts').expect(200)).body;
    expect(alerts.find((a: { kind: string }) => a.kind === 'remark')).toMatchObject({ itemId: id.tak, date: addDays(performed, 30), label: 'Anmärkning' });
    expect(alerts.find((a: { kind: string; itemId: string }) => a.kind === 'due' && a.itemId === id.tak)).toBeUndefined();

    const done = await agent.post(`/compliance/inspections/${id.inspection}/remedied`).send({ remediedAt: now, note: 'Glidskydd monterat' }).expect(201);
    expect(done.body.openRemarks).toBe(0);
    expect((await agent.get('/compliance/alerts').expect(200)).body.find((a: { kind: string }) => a.kind === 'remark')).toBeUndefined();
  });

  it('flyttar inte datumet när en äldre kontroll registreras i efterhand', async () => {
    const r = await agent.post(`/compliance/items/${id.tak}/inspections`).send({ performedDate: addMonths(now, -12), result: 'approved' }).expect(201);
    expect(r.body.nextDue).toBe(addMonths(addDays(now, -2), 12));
    expect(r.body.inspections).toHaveLength(2);
    await agent.post(`/compliance/items/${id.tak}/inspections`).send({ performedDate: addDays(now, 1), result: 'approved' }).expect(400);
  });

  it('en underskriven kontroll kan inte tas bort men makuleras, och datumen räknas om (SECURITY_REVIEW 26)', async () => {
    const del = await agent.delete(`/compliance/inspections/${id.inspection}`).expect(409);
    expect(del.body.message).toContain('Makulera');
    await agent.post(`/compliance/inspections/${id.inspection}/void`).send({ reason: '' }).expect(400);
    const r = await agent.post(`/compliance/inspections/${id.inspection}/void`).send({ reason: 'Registrerad på fel krav' }).expect(201);
    expect(r.body).toMatchObject({ lastDone: addMonths(now, -12), nextDue: now, openRemarks: 0 });
    // Kontrollen finns kvar i historiken, märkt som makulerad
    expect(r.body.inspections).toHaveLength(2);
    expect(r.body.inspections.find((x: { id: string }) => x.id === id.inspection)).toMatchObject({ voidReason: 'Registrerad på fel krav', voidedByName: expect.any(String) });
    await agent.post(`/compliance/inspections/${id.inspection}/void`).send({ reason: 'Igen' }).expect(409);
    await agent.post(`/compliance/inspections/${id.inspection}/remedied`).send({ remediedAt: null }).expect(400);
  });

  it('återställer kravets ursprungliga datum när den enda kontrollen tas bort (SECURITY_REVIEW 22)', async () => {
    const soon = addDays(now, 5);
    const item = (
      await agent.post('/compliance/items').send({ propertyId: id.property, name: 'QA OVK', intervalMonths: 36, nextDue: soon }).expect(201)
    ).body;
    // Ej underskriven kontroll (felregistrering) kan tas bort
    const added = await agent.post(`/compliance/items/${item.id}/inspections`).send({ performedDate: now, result: 'approved', sign: false }).expect(201);
    expect(added.body.nextDue).toBe(addMonths(now, 36));
    const removed = await agent.delete(`/compliance/inspections/${added.body.inspectionId}`).expect(200);
    expect(removed.body).toMatchObject({ lastDone: null, nextDue: soon });
    await agent.delete(`/compliance/items/${item.id}`).expect(204);
  });

  it('två samtidiga kontroller på samma krav: den senaste vinner (SECURITY_REVIEW 21)', async () => {
    const item = (await agent.post('/compliance/items').send({ propertyId: id.property, name: 'QA Hiss', intervalMonths: 12, nextDue: now }).expect(201)).body;
    const older = addDays(now, -30);
    const newer = addDays(now, -1);
    for (let i = 0; i < 5; i++) {
      await Promise.all([
        agent.post(`/compliance/items/${item.id}/inspections`).send({ performedDate: older, result: 'approved' }),
        agent.post(`/compliance/items/${item.id}/inspections`).send({ performedDate: newer, result: 'approved' }),
      ]);
    }
    const d = (await agent.get(`/compliance/items/${item.id}`).expect(200)).body;
    expect(d.lastDone).toBe(newer);
    expect(d.nextDue).toBe(addMonths(newer, 12));
  });

  it('visar beräknade framtida tillfällen i kalendern', async () => {
    const cal = (await agent.get(`/compliance/calendar?from=${now}&to=${addDays(now, 800)}`).expect(200)).body;
    const tak = cal.filter((e: { itemId: string }) => e.itemId === id.tak);
    expect(tak.map((e: { date: string }) => e.date)).toEqual([now, addMonths(now, 12), addMonths(now, 24)]);
    expect(tak[1].projected).toBe(true);
    const ics = await agent.get('/compliance/calendar.ics').expect(200);
    expect(ics.text).toContain('BEGIN:VCALENDAR');
    expect(ics.text).toContain('Takskyddsanordningar');
  });

  it('kan inte ta bort ett krav med historik, men ett utan', async () => {
    await agent.delete(`/compliance/items/${id.tak}`).expect(400);
    const hiss = (await agent.get(`/compliance/items?propertyId=${id.property}`).expect(200)).body.find((i: { templateKey: string }) => i.templateKey === 'hiss');
    await agent.delete(`/compliance/items/${hiss.id}`).expect(204);
  });
});

describe('protokoll och dokument', () => {
  it('laddar upp ett protokoll på en kontroll och hämtar det', async () => {
    const r = await agent.post(`/compliance/items/${id.ovk}/inspections`).send({ performedDate: now, performedBy: 'Ventkontroll Syd AB', result: 'approved' }).expect(201);
    expect(r.body.nextDue).toBe(addMonths(now, 36));
    const up = await agent
      .post(`/compliance/items/${id.ovk}/documents`)
      .field('inspectionId', r.body.inspectionId)
      .field('description', 'OVK-protokoll')
      .attach('files', Buffer.from('%PDF-1.4 testprotokoll'), { filename: 'ovk-protokoll.pdf', contentType: 'application/pdf' })
      .expect(201);
    expect(up.body.documents).toHaveLength(1);
    expect(up.body.documents[0]).toMatchObject({ fileName: 'ovk-protokoll.pdf', inspectionId: r.body.inspectionId, description: 'OVK-protokoll' });
    const dl = await agent.get(`/compliance/items/${id.ovk}/documents/${up.body.documents[0].id}`).expect(200);
    expect(dl.headers['content-type']).toContain('application/pdf');
    // Protokollet på en underskriven kontroll kan inte tas bort
    await agent.delete(`/compliance/items/${id.ovk}/documents/${up.body.documents[0].id}`).expect(409);
    // Ett dokument på kravet (inte på en kontroll) kan tas bort
    const loose = await agent
      .post(`/compliance/items/${id.ovk}/documents`)
      .attach('files', Buffer.from('%PDF-1.4 ritning'), { filename: 'ritning.pdf', contentType: 'application/pdf' })
      .expect(201);
    const looseDoc = loose.body.documents.find((d: { fileName: string }) => d.fileName === 'ritning.pdf');

    await agent
      .post(`/compliance/items/${id.ovk}/documents`)
      .attach('files', Buffer.from('MZ'), { filename: 'virus.exe', contentType: 'application/x-msdownload' })
      .expect(400);
    // En fil som säger sig vara PDF men inte är det avvisas
    await agent
      .post(`/compliance/items/${id.ovk}/documents`)
      .attach('files', Buffer.from('MZ\x90\x00 inte en pdf'), { filename: 'faktura.pdf', contentType: 'application/pdf' })
      .expect(400);
    const del = await agent.delete(`/compliance/items/${id.ovk}/documents/${looseDoc.id}`).expect(200);
    expect(del.body.documents).toHaveLength(1);
  });
});

describe('sammanfattning och startsida', () => {
  it('skickar sammanfattningen till valda mottagare', async () => {
    const s = await agent.put('/compliance/settings').send({ defaultLeadDays: 45, digestEnabled: true, digestFrequency: 'weekly', digestWeekday: 1, recipientIds: [id.admin] }).expect(200);
    expect(s.body).toMatchObject({ defaultLeadDays: 45, digestEnabled: true });
    expect(s.body.users.find((u: { id: string }) => u.id === id.admin).selected).toBe(true);
    const r = await agent.post('/compliance/digest/send').send({}).expect(201);
    expect(r.body.test).toBe(1);
    const mail = readdirSync(outbox)
      .filter((f) => f.startsWith('myndighetskrav-'))
      .map((f) => readFileSync(join(outbox, f), 'utf8'))[0];
    expect(mail).toContain('Takskyddsanordningar');
  });

  it('formulerar sammanfattningen i grupper', () => {
    const t = digestText(
      [
        {
          key: 'a', kind: 'due', label: 'Försenad', date: '2026-01-01', overdue: true, severity: 'high', itemId: 'x', itemName: 'OVK', category: 'ventilation',
          categoryLabel: 'Ventilation', propertyId: 'p', propertyName: 'Kornet', buildingName: null, companyId: 'c', companyName: 'AB', responsibleName: 'Axel',
          supplierName: null, message: 'Skulle ha gjorts.', inspectionId: null,
        },
      ],
      '2026-02-01',
      'https://exempel.se',
      false,
    );
    expect(t).toContain('FÖRSENAT (1)');
    expect(t).toContain('https://exempel.se/myndighetskrav');
  });

  it('visar ett kort på startsidan', async () => {
    const dash = (await agent.get('/dashboard').expect(200)).body;
    expect(dash.extras.find((e: { key: string }) => e.key === 'compliance')).toMatchObject({ href: '/myndighetskrav', value: '1' });
  });
});

describe('skydd mot att historik och protokoll försvinner (A10)', () => {
  it('databasen stoppar radering av underskrivna kontroller även förbi API:et', async () => {
    const { Client } = await import('pg');
    const db = new Client({ connectionString: process.env.DATABASE_URL });
    await db.connect();
    try {
      const x = (await db.query(`select id from compliance_inspection where signed_at is not null limit 1`)).rows[0];
      await expect(db.query(`delete from compliance_inspection where id = $1`, [x.id])).rejects.toThrow('underskriven');
      const d = (
        await db.query(
          `select d.id from document d join compliance_inspection x on x.id = d.entity_id where d.entity_type = 'compliance_inspection' and x.signed_at is not null limit 1`,
        )
      ).rows[0];
      await expect(db.query(`delete from document where id = $1`, [d.id])).rejects.toThrow('underskriven');
    } finally {
      await db.end();
    }
  });

  it('en fastighet med utförda kontroller kan inte tas bort', async () => {
    const r = await agent.delete(`/properties/${id.property}`).expect(400);
    expect(r.body.message).toContain('myndighetskontroller');
  });

  it('för stora uppladdningar stoppas innan filerna läses in (SECURITY_REVIEW 28)', async () => {
    const big = Buffer.alloc(31 * 1024 * 1024, 0x20);
    big.write('%PDF-1.4');
    const r = await agent.post(`/compliance/items/${id.ovk}/documents`).attach('files', big, { filename: 'stor.pdf', contentType: 'application/pdf' });
    expect(r.status).toBe(413);
    expect(r.body.message).toContain('30 MB');
  });
});
