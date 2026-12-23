import type { INestApplication } from '@nestjs/common';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { currentStep, totpCode } from '../src/auth/totp';
import { AiUnavailableError, FakeProvider } from '../src/intelligence/ai/provider';
import { runAi } from '../src/intelligence/ai/client';
import { migrate } from '../src/scripts/migrate';
import { ADMIN_EMAIL, ADMIN_PW, login, startApp } from './helpers';

/** Granskning inför drift 2026-12-23: inloggning, uppladdning, sessionskaka, AI som hänger och migrering. */
let app: INestApplication;
let stop: () => Promise<void>;
let db: Client;
let agent: Awaited<ReturnType<typeof login>>;
let company: string;

beforeAll(async () => {
  process.env.OUTBOX_DIR = mkdtempSync(join(tmpdir(), 'gr-sak-'));
  for (const k of ['BREVO_API_KEY', 'SMTP_HOST']) delete process.env[k];
  ({ app, stop } = await startApp('fastighet_test_granskning_sak'));
  db = new Client({ connectionString: process.env.DATABASE_URL });
  await db.connect();
  agent = await login(app);
  company = (await agent.get('/auth/me').expect(200)).body.companies[0].companyId;
  await agent.post('/auth/switch-company').send({ companyId: company }).expect(200);
});
afterAll(async () => {
  delete process.env.AI_PROVIDER;
  delete process.env.AI_TIMEOUT_MS;
  FakeProvider.responder = null;
  await db.end();
  await stop();
});

describe('sessioner', () => {
  it('sessionskakan kan inte läsas av skript och skickas inte från andra sajter', async () => {
    const r = await request(app.getHttpServer()).post('/auth/login').send({ email: ADMIN_EMAIL, password: ADMIN_PW }).expect(200);
    const cookie = String(r.headers['set-cookie']);
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=(Lax|Strict)/i);
  });

  it('en utloggad session går inte att använda igen', async () => {
    const r = await request(app.getHttpServer()).post('/auth/login').send({ email: ADMIN_EMAIL, password: ADMIN_PW }).expect(200);
    const cookie = String(r.headers['set-cookie']).split(';')[0];
    await request(app.getHttpServer()).get('/auth/me').set('cookie', cookie).expect(200);
    await request(app.getHttpServer()).post('/auth/logout').set('cookie', cookie);
    await request(app.getHttpServer()).get('/auth/me').set('cookie', cookie).expect(401);
  });
});

describe('uppladdning', () => {
  it('html och skript som utger sig för att vara pdf eller bild avvisas', async () => {
    const p = (await agent.post('/properties').send({ name: 'Fil', designation: 'Malmö F 1', category: 'mixed' }).expect(201)).body.id;
    const wo = await agent.post('/work-orders').send({ propertyId: p, title: 'Filtest', category: 'other' });
    expect(wo.status, JSON.stringify(wo.body)).toBe(201);
    const files: [string, string][] = [['x.pdf', 'application/pdf'], ['x.png', 'image/png'], ['x.html', 'text/html'], ['x.svg', 'image/svg+xml']];
    const html = Buffer.from('<html><script>alert(1)</script></html>');
    for (const [path, field] of [[`/work-orders/${wo.body.id}/photos`, 'photos'], [`/companies/${company}/logo`, 'file']]) {
      for (const [filename, contentType] of files) {
        const r = await agent.post(path).attach(field, html, { filename, contentType });
        expect([400, 413, 415], `${path} ${filename} ${r.status} ${JSON.stringify(r.body)}`).toContain(r.status);
      }
      // Kontroll: en riktig bild tas emot, så att det är innehållet som avgör
      const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
      const ok = await agent.post(path).attach(field, png, { filename: 'ok.png', contentType: 'image/png' });
      expect(ok.status, `${path} ${JSON.stringify(ok.body)}`).toBeLessThan(300);
    }
    const saved = (await db.query(`select count(*)::int n from document where entity_type = 'work_order'`)).rows[0].n;
    expect(saved).toBe(1);
  });
});

describe('sökning med sql i texten', () => {
  it('ger inget fel och ändrar inget', async () => {
    const before = (await db.query('select count(*)::int n from customer')).rows[0].n;
    for (const q of ["' or 1=1 --", "'; delete from customer; --", '%', '\\', "a' union select password_hash from app_user --"]) {
      for (const path of ['/customers', '/contracts', '/invoices', '/objects', '/suppliers']) {
        const r = await agent.get(path).query({ q, search: q });
        expect(r.status, `${path} ${q}`).toBeLessThan(500);
        expect(r.text).not.toMatch(/scrypt|\$argon|password_hash/);
      }
    }
    expect((await db.query('select count(*)::int n from customer')).rows[0].n).toBe(before);
  });
});

describe('AI som inte svarar', () => {
  it('ett anrop som aldrig besvaras avbryts vid tidsgränsen', async () => {
    process.env.AI_PROVIDER = 'fake';
    process.env.AI_TIMEOUT_MS = '300';
    FakeProvider.responder = () => new Promise(() => undefined);
    await db.query(`insert into automation_setting (company_id, automation_key, autonomy) values ($1, 'ai_payment_match', 4) on conflict (company_id, automation_key) do update set autonomy = 4`, [company]);
    const groupId = (await db.query('select group_id from company where id = $1', [company])).rows[0].group_id;
    const call = runAi({ userId: '', groupId, companyIds: [company] }, { companyId: company, feature: 'ai_payment_match', tier: 'fast', system: 's', parts: ['hej'], schema: z.object({ a: z.string() }) });
    await expect(Promise.race([call, new Promise((ok) => setTimeout(() => ok('hänger'), 3000))])).rejects.toBeInstanceOf(AiUnavailableError);
  });
});

describe('migrering', () => {
  it('två instanser som startar samtidigt migrerar bara en gång', async () => {
    const base = process.env.DATABASE_URL!.replace(/\/[^/]*$/, '/');
    await db.query('drop database if exists fastighet_test_granskning_mig with (force)');
    await db.query('create database fastighet_test_granskning_mig');
    const url = `${base}fastighet_test_granskning_mig`;
    await Promise.all([migrate(url, () => undefined), migrate(url, () => undefined), migrate(url, () => undefined)]);
    const c = new Client({ connectionString: url });
    await c.connect();
    const { rows } = await c.query('select count(*)::int n, count(distinct name)::int d from schema_migrations');
    await c.end();
    expect(rows[0].n).toBe(rows[0].d);
    expect(rows[0].n).toBeGreaterThan(45);
  });
});

describe('tvåstegsverifiering', () => {
  it('fel koder låser kontot även om angriparen har lösenordet och tar nya biljetter', async () => {
    const setup = await agent.post('/account/mfa/setup').send({ password: ADMIN_PW });
    expect(setup.status, JSON.stringify(setup.body)).toBeLessThan(300);
    const secret = setup.body.secret.replace(/\s/g, '');
    await agent.post('/account/mfa/enable').send({ code: totpCode(secret, currentStep()) }).expect(200);
    const http = request(app.getHttpServer());
    let locked = false;
    for (let i = 0; i < 25 && !locked; i++) {
      // Varje försök från en ny IP-adress, så att bara kontospärren kan stoppa
      await db.query('delete from rate_limit_hit');
      const s = await http.post('/auth/login').send({ email: ADMIN_EMAIL, password: ADMIN_PW });
      if (s.status === 401) {
        locked = true;
        break;
      }
      await http.post('/auth/login/mfa').send({ ticket: s.body.ticket, code: '000000' });
    }
    expect(locked).toBe(true);
  });
});
