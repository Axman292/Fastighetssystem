import type { INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { today } from '../src/common/money';
import { addDays, addMonths } from '../src/compliance/compliance';
import { advance, intervalLabel, nextDueAfter, taskStatus } from '../src/tasks/tasks';
import { login, startApp } from './helpers';

/**
 * Uppgifter är klara när förvaltaren kan lägga upp engångs- och återkommande
 * uppgifter och tilldela dem, när fastighetsskötaren ser och bockar av sina
 * egna (och nästa datum räknas fram), när avbockningen kan ångras, och när
 * rollen Fastighetsskötare inte når något annat i systemet.
 */

let app: INestApplication;
let stop: () => Promise<void>;
let admin: Awaited<ReturnType<typeof login>>;
let jarek: Awaited<ReturnType<typeof login>>;
let companyA: string;
let companyB: string;
const id: Record<string, string> = {};
const now = today();

beforeAll(async () => {
  delete process.env.SMTP_HOST;
  delete process.env.BREVO_API_KEY;
  ({ app, stop } = await startApp('fastighet_test_uppgifter'));
  admin = await login(app);
  const me = await admin.get('/auth/me').expect(200);
  companyA = me.body.companies.find((c: { companyName: string }) => c.companyName === 'Fastighet AB Hemporten K').companyId;
  companyB = me.body.companies.find((c: { companyName: string }) => c.companyName !== 'Fastighet AB Hemporten K').companyId;
  await admin.post('/auth/switch-company').send({ companyId: companyA }).expect(200);
  const p = await admin.post('/properties').send({ name: 'Mazetti', designation: 'Malmö Mazetti 1', category: 'commercial' }).expect(201);
  id.property = p.body.id;
  const u = await admin
    .post('/users')
    .send({ email: 'vaktmastare@example.se', name: 'Vaktmästare Test', password: 'ett-långt-lösenord-1', roleKey: 'caretaker' })
    .expect(201);
  id.jarek = u.body.id;
  jarek = await login(app, 'vaktmastare@example.se', 'ett-långt-lösenord-1');
});

afterAll(async () => {
  await stop();
});

describe('regler utan databas', () => {
  it('skriver intervallet på svenska', () => {
    expect(intervalLabel(10, 'month')).toBe('Var 10:e månad');
    expect(intervalLabel(2, 'week')).toBe('Var 2:a vecka');
    expect(intervalLabel(1, 'week')).toBe('Varje vecka');
    expect(intervalLabel(1, 'year')).toBe('Varje år');
    expect(intervalLabel(11, 'day')).toBe('Var 11:e dag');
    expect(intervalLabel(21, 'day')).toBe('Var 21:a dag');
    expect(intervalLabel(null, null)).toBe('En gång');
  });

  it('räknar nästa datum från utfört datum eller från planerat datum', () => {
    expect(advance('2026-01-31', 1, 'month')).toBe('2026-02-28');
    expect(advance('2026-03-02', 2, 'week')).toBe('2026-03-16');
    const t = { intervalCount: 10, intervalUnit: 'month' as const, scheduleFrom: 'done' as const, nextDue: '2026-03-01' };
    expect(nextDueAfter(t, '2026-03-10')).toBe('2027-01-10');
    // Fasta dagar: varje måndag, bockad sent på onsdagen veckan efter
    const fixed = { intervalCount: 1, intervalUnit: 'week' as const, scheduleFrom: 'due' as const, nextDue: '2026-03-02' };
    expect(nextDueAfter(fixed, '2026-03-04')).toBe('2026-03-09');
    expect(nextDueAfter(fixed, '2026-03-11')).toBe('2026-03-16');
    expect(nextDueAfter({ ...t, intervalCount: null, intervalUnit: null }, '2026-03-10')).toBeNull();
  });

  it('visar uppgiften i att göra-listan inom framförhållningen', () => {
    const base = { active: true, done: false, leadDays: 7 };
    expect(taskStatus({ ...base, nextDue: '2026-03-01' }, '2026-03-05')).toBe('overdue');
    expect(taskStatus({ ...base, nextDue: '2026-03-05' }, '2026-03-05')).toBe('today');
    expect(taskStatus({ ...base, nextDue: '2026-03-10' }, '2026-03-05')).toBe('due');
    expect(taskStatus({ ...base, nextDue: '2026-04-10' }, '2026-03-05')).toBe('upcoming');
    expect(taskStatus({ ...base, nextDue: null }, '2026-03-05')).toBe('no_date');
    expect(taskStatus({ ...base, done: true, nextDue: null }, '2026-03-05')).toBe('done');
  });
});

describe('förvaltaren lägger upp uppgifter', () => {
  it('erbjuder fastighetsskötaren först bland personerna', async () => {
    const r = await admin.get('/tasks/options').expect(200);
    expect(r.body.users[0]).toMatchObject({ id: id.jarek, roleKey: 'caretaker', roleName: 'Fastighetsskötare' });
    expect(r.body.properties.map((p: { id: string }) => p.id)).toContain(id.property);
  });

  it('lägger upp en återkommande uppgift var 10:e månad', async () => {
    const r = await admin
      .post('/tasks')
      .send({
        title: 'Byt batterier i Salto-låsen',
        propertyId: id.property,
        location: 'Alla entréer',
        assigneeUserId: id.jarek,
        intervalCount: 10,
        intervalUnit: 'month',
        nextDue: addDays(now, 3),
        checklist: ['Port 1', 'Port 2', 'Garage'],
      })
      .expect(201);
    id.salto = r.body.id;
    expect(r.body).toMatchObject({ status: 'due', intervalLabel: 'Var 10:e månad', assigneeName: 'Vaktmästare Test', propertyName: 'Mazetti' });
  });

  it('lägger upp en engångsuppgift utan datum och en som ligger långt fram', async () => {
    const a = await admin.post('/tasks').send({ title: 'Laga dörrstängaren i soprummet', propertyId: id.property, assigneeUserId: id.jarek }).expect(201);
    id.oneOff = a.body.id;
    expect(a.body.status).toBe('no_date');
    const b = await admin
      .post('/tasks')
      .send({ title: 'Rensa takbrunnar', propertyId: id.property, assigneeUserId: id.jarek, intervalCount: 1, intervalUnit: 'year', nextDue: addMonths(now, 6) })
      .expect(201);
    expect(b.body.status).toBe('upcoming');
    const c = await admin.post('/tasks').send({ title: 'Ingen ansvarig än', intervalCount: 1, intervalUnit: 'week', nextDue: addDays(now, -2) }).expect(201);
    expect(c.body.status).toBe('overdue');
  });

  it('avvisar en ansvarig som inte finns i bolaget och fastigheter i andra bolag', async () => {
    await admin.post('/auth/switch-company').send({ companyId: companyB }).expect(200);
    const other = await admin.post('/properties').send({ name: 'Annat', designation: 'Lund Annat 1', category: 'residential' }).expect(201);
    await admin.post('/tasks').send({ title: 'Fel', assigneeUserId: id.jarek }).expect(400);
    await admin.post('/auth/switch-company').send({ companyId: companyA }).expect(200);
    await admin.post('/tasks').send({ title: 'Fel', propertyId: other.body.id }).expect(400);
  });

  it('listar att göra och sammanfattar', async () => {
    const todo = await admin.get('/tasks').expect(200);
    expect(todo.body.map((t: { title: string }) => t.title).sort()).toEqual(['Byt batterier i Salto-låsen', 'Ingen ansvarig än', 'Laga dörrstängaren i soprummet']);
    const s = await admin.get('/tasks/summary').expect(200);
    expect(s.body).toMatchObject({ overdue: 1, todo: 3, upcoming: 1, recurring: 3, unassigned: 1 });
    const none = await admin.get('/tasks?status=all&assigneeUserId=none').expect(200);
    expect(none.body).toHaveLength(1);
  });
});

describe('fastighetsskötaren', () => {
  it('ser bara sina egna uppgifter', async () => {
    const r = await jarek.get('/my-work').expect(200);
    expect(r.body.tasks.map((t: { title: string }) => t.title)).toEqual(['Laga dörrstängaren i soprummet', 'Byt batterier i Salto-låsen', 'Rensa takbrunnar']);
    expect(r.body.canCreateIn).toEqual([{ companyId: companyA, companyName: 'Fastighet AB Hemporten K' }]);
  });

  it('når inte resten av systemet', async () => {
    for (const path of ['/dashboard', '/customers', '/invoices', '/contracts', '/properties', '/tasks', '/users', '/suppliers', '/work-orders']) {
      const r = await jarek.get(path);
      expect(r.status, path).toBe(403);
      expect(r.body.code, path).toBe('limited_role');
    }
    await jarek.post('/tasks').send({ title: 'Försök' }).expect(403);
    await jarek.get('/auth/me').expect(200);
    await jarek.get('/account').expect(200);
  });

  it('bockar av en återkommande uppgift och får nästa datum', async () => {
    const r = await jarek
      .post(`/my-work/tasks/${id.salto}/complete`)
      .send({ note: 'Bytte 12 batterier', checklist: [{ text: 'Port 1', done: true }, { text: 'Port 2', done: true }, { text: 'Garage', done: false }] })
      .expect(201);
    expect(r.body.nextDue).toBe(addMonths(now, 10));
    expect(r.body.lastDone).toBe(now);
    expect(r.body.status).toBe('upcoming');
    expect(r.body.completions[0]).toMatchObject({ doneDate: now, note: 'Bytte 12 batterier', doneByName: 'Vaktmästare Test' });
    id.completion = r.body.completions[0].id;
  });

  it('kan ångra sin avbockning', async () => {
    const r = await jarek.delete(`/my-work/tasks/${id.salto}/completions/${id.completion}`).expect(200);
    expect(r.body).toMatchObject({ nextDue: addDays(now, 3), lastDone: null, status: 'due', completions: [] });
    await jarek.post(`/my-work/tasks/${id.salto}/complete`).send({}).expect(201);
  });

  it('bockar av en engångsuppgift som då försvinner från listan', async () => {
    const r = await jarek.post(`/my-work/tasks/${id.oneOff}/complete`).send({ note: 'Justerad' }).expect(201);
    expect(r.body).toMatchObject({ done: true, status: 'done', nextDue: null });
    await jarek.post(`/my-work/tasks/${id.oneOff}/complete`).send({}).expect(400);
    const mine = await jarek.get('/my-work').expect(200);
    expect(mine.body.tasks.map((t: { title: string }) => t.title)).not.toContain('Laga dörrstängaren i soprummet');
    expect(mine.body.recentlyDone.map((t: { title: string }) => t.title)).toContain('Laga dörrstängaren i soprummet');
  });

  it('kan inte bocka av eller öppna andras uppgifter', async () => {
    const other = await admin.post('/tasks').send({ title: 'Förvaltarens egen', propertyId: id.property }).expect(201);
    await jarek.post(`/my-work/tasks/${other.body.id}/complete`).send({}).expect(403);
    await jarek.get(`/my-work/tasks/${other.body.id}`).expect(403);
  });

  it('lägger upp en egen uppgift som tilldelas hen själv', async () => {
    const r = await jarek.post('/my-work/tasks').send({ title: 'Trasig lampa i trapphus B', propertyId: id.property }).expect(201);
    expect(r.body).toMatchObject({ assigneeUserId: id.jarek, companyId: companyA, status: 'no_date' });
  });

  it('ser felanmälningar som tilldelats hen och kan klarmarkera dem', async () => {
    const w = await admin
      .post('/work-orders')
      .send({ propertyId: id.property, title: 'Dörren till cykelrummet går inte i lås', reporterName: 'Hyresgäst Test', reporterPhone: '070-000 00 00', assigneeUserId: id.jarek })
      .expect(201);
    const mine = await jarek.get('/my-work').expect(200);
    expect(mine.body.workOrders.map((x: { id: string }) => x.id)).toContain(w.body.id);
    const d = await jarek.get(`/my-work/work-orders/${w.body.id}`).expect(200);
    expect(d.body).toMatchObject({ title: 'Dörren till cykelrummet går inte i lås', reporterPhone: '070-000 00 00' });
    expect(d.body.costs).toBeUndefined();
    expect(d.body.publicToken).toBeUndefined();
    await jarek.post(`/my-work/work-orders/${w.body.id}/comments`).send({ body: 'Bytt låskista' }).expect(201);
    const done = await jarek.post(`/my-work/work-orders/${w.body.id}/status`).send({ status: 'done', message: 'Klart' }).expect(201);
    expect(done.body.status).toBe('done');
    const full = await admin.get(`/work-orders/${w.body.id}`).expect(200);
    expect(full.body.events.map((e: { body: string }) => e.body)).toContain('Bytt låskista');

    const notMine = await admin.post('/work-orders').send({ propertyId: id.property, title: 'Någon annans' }).expect(201);
    await jarek.get(`/my-work/work-orders/${notMine.body.id}`).expect(404);
  });
});

describe('roller med flera bolag', () => {
  it('en förvaltare med Mina uppgifter når fortfarande allt', async () => {
    await admin.get('/my-work').expect(200);
    await admin.get('/dashboard').expect(200);
  });

  it('en person som är förvaltare i ett bolag och fastighetsskötare i ett annat ser bara förvaltarbolaget', async () => {
    await admin.post('/auth/switch-company').send({ companyId: companyB }).expect(200);
    await admin.post(`/users/${id.jarek}/membership`).send({ roleKey: 'manager' }).expect((r) => expect([200, 201]).toContain(r.status));
    await admin.post('/auth/switch-company').send({ companyId: companyA }).expect(200);
    const agent = await login(app, 'vaktmastare@example.se', 'ett-långt-lösenord-1');
    await agent.post('/auth/switch-company').send({ companyId: 'all' }).expect(200);
    const props = await agent.get('/properties').expect(200);
    expect(props.body.every((p: { companyId?: string }) => !p.companyId || p.companyId === companyB)).toBe(true);
    expect(props.body.map((p: { name: string }) => p.name)).not.toContain('Mazetti');
    await agent.post('/auth/switch-company').send({ companyId: companyA }).expect(200);
    const denied = await agent.get('/properties').expect(403);
    expect(denied.body.code).toBe('limited_role');
    await agent.get('/my-work').expect(200);
  });
});
