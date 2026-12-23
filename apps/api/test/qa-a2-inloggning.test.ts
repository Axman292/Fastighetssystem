import type { INestApplication } from '@nestjs/common';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { clearLimits, isLimited, limitOrThrow } from '../src/auth/rate-limit';
import { startupProblems } from '../src/config/startup-check';
import { login, startApp } from './helpers';

/** A2 Inloggning och drift: spärr i databasen, kontroll vid start, inbjudningslänk bara i testläge. */
let app: INestApplication;
let stop: () => Promise<void>;
let db: Client;

beforeAll(async () => {
  process.env.OUTBOX_DIR = mkdtempSync(join(tmpdir(), 'fs-outbox-a2-'));
  delete process.env.BREVO_API_KEY;
  delete process.env.SMTP_HOST;
  ({ app, stop } = await startApp('fastighet_test_a2'));
  db = new Client({ connectionString: process.env.DATABASE_URL });
  await db.connect();
});

afterAll(async () => {
  delete process.env.BREVO_API_KEY;
  delete process.env.BREVO_API_URL;
  await db.end();
  await stop();
});

beforeEach(() => clearLimits());

describe('spärr mot gissningsförsök i databasen (SECURITY_REVIEW 13)', () => {
  it('20 samtidiga försök mot en gräns på 5 släpper igenom exakt 5', async () => {
    const results = await Promise.allSettled(Array.from({ length: 20 }, () => limitOrThrow('qa-a2:samtidigt', 5, 60_000)));
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(5);
    const rejected = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
    expect(rejected).toHaveLength(15);
    expect(rejected.every((r) => (r.reason as { getStatus?: () => number }).getStatus?.() === 429)).toBe(true);
  });

  it('räknarna ligger kvar i databasen, så de överlever en omstart av servern', async () => {
    for (let i = 0; i < 3; i++) await limitOrThrow('qa-a2:omstart', 3, 60_000);
    // En ny process läser samma tabell: räkna direkt i databasen i stället för i minnet
    const { rows } = await db.query(`select count(*)::int n from rate_limit_hit`);
    expect(rows[0].n).toBe(3);
    expect(await isLimited('qa-a2:omstart', 3, 60_000)).toBe(true);
    await expect(limitOrThrow('qa-a2:omstart', 3, 60_000)).rejects.toThrow('För många försök');
  });

  it('glömt lösenord: fjärde begäran för samma adress stoppas och adressen sparas inte i klartext', async () => {
    const http = request(app.getHttpServer());
    for (let i = 0; i < 3; i++) await http.post('/auth/password/forgot').send({ email: 'gissa@example.se' }).expect(200);
    await http.post('/auth/password/forgot').send({ email: 'gissa@example.se' }).expect(429);
    const { rows } = await db.query(`select key_hash from rate_limit_hit`);
    expect(rows.length).toBeGreaterThan(0);
    expect(JSON.stringify(rows)).not.toContain('gissa');
    expect(rows.every((r: { key_hash: string }) => /^[0-9a-f]{64}$/.test(r.key_hash))).toBe(true);
  });

  it('gamla räkningar utanför tidsfönstret räknas inte', async () => {
    await limitOrThrow('qa-a2:fonster', 1, 60_000);
    await db.query(`update rate_limit_hit set hit_at = now() - interval '2 minutes'`);
    await limitOrThrow('qa-a2:fonster', 1, 60_000);
  });
});

describe('kontroll av inställningar vid start (SECURITY_REVIEW 7 och 12)', () => {
  const full = {
    COOKIE_SECURE: 'true',
    AUTH_SECRET: 'a'.repeat(32),
    APP_SECRET_KEY: 'b'.repeat(32),
    APP_URL: 'https://fastighetssystem-test.onrender.com',
    EMAIL_ALLOWLIST_ONLY: 'true',
  };

  it('lokalt och i tester krävs inget', () => {
    expect(startupProblems({})).toEqual([]);
    expect(startupProblems({ COOKIE_SECURE: 'false' })).toEqual([]);
  });

  it('driftsatt med allt ifyllt startar', () => {
    expect(startupProblems(full)).toEqual([]);
    expect(startupProblems({ ...full, COOKIE_SECURE: undefined, NODE_ENV: 'production' })).toEqual([]);
  });

  it('driftsatt utan nycklar eller webbadress vägrar starta', () => {
    expect(startupProblems({ ...full, AUTH_SECRET: undefined })).toEqual(['AUTH_SECRET saknas eller är kortare än 16 tecken']);
    expect(startupProblems({ ...full, APP_SECRET_KEY: 'kort' })).toEqual(['APP_SECRET_KEY saknas eller är kortare än 16 tecken']);
    expect(startupProblems({ ...full, APP_URL: '' })).toEqual(['APP_URL saknas']);
    expect(startupProblems({ ...full, APP_URL: 'http://exempel.se' })).toEqual(['APP_URL måste börja med https://']);
    expect(startupProblems({ NODE_ENV: 'production' })).toHaveLength(4);
  });

  it('utskicksspärren måste vara uttryckligt vald: tomt eller felstavat startar inte', () => {
    expect(startupProblems({ ...full, EMAIL_ALLOWLIST_ONLY: 'false' })).toEqual([]);
    for (const v of [undefined, '', 'True', 'ja', 'true ']) expect(startupProblems({ ...full, EMAIL_ALLOWLIST_ONLY: v })).toHaveLength(1);
  });

  it('render.yaml sätter alla tre i testmiljön', async () => {
    const { readFileSync } = await import('node:fs');
    const yaml = readFileSync(join(__dirname, '../../../render.yaml'), 'utf8');
    for (const key of ['AUTH_SECRET', 'APP_SECRET_KEY', 'APP_URL']) expect(yaml).toContain(`key: ${key}`);
    expect(yaml).toMatch(/key: APP_URL\s+value: https:\/\//);
  });
});

describe('inbjudningslänk (SECURITY_REVIEW 18)', () => {
  it('visas för koncernadministratören i testläge men inte när e-posten tillfälligt misslyckas', async () => {
    const admin = await login(app);
    const companies = await admin.get('/companies').expect(200);
    await admin.post('/auth/switch-company').send({ companyId: companies.body[0].id }).expect(200);

    const created = await admin.post('/users').send({ name: 'Test Länk', email: 'lank@example.se', roleKey: 'reader' }).expect(201);
    expect(created.body.invite.emailStatus).toBe('test');
    expect(created.body.invite.link).toContain('/nytt-losenord?token=');

    // E-postleverantören svarar inte: en lokal port där ingen lyssnar. Inget lämnar maskinen.
    process.env.BREVO_API_KEY = 'qa-a2-ingen-riktig-nyckel';
    process.env.BREVO_API_URL = 'http://127.0.0.1:9/v3/smtp/email';
    process.env.MAIL_FROM = 'noreply@example.se';
    try {
      const resent = await admin.post(`/users/${created.body.id}/invite`).expect(200);
      expect(resent.body.emailStatus).toBe('failed');
      expect(resent.body.link).toBeNull();
      expect(JSON.stringify(resent.body)).not.toContain('token=');
    } finally {
      delete process.env.BREVO_API_KEY;
      delete process.env.BREVO_API_URL;
      delete process.env.MAIL_FROM;
    }
  });
});

describe('säkerhetsrubriker på API-svar (SECURITY_REVIEW 11)', () => {
  it('skickar nosniff, ramförbud och referrer-policy', async () => {
    const res = await request(app.getHttpServer()).get('/auth/me');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['x-frame-options']).toBe('DENY');
    expect(res.headers['referrer-policy']).toBe('same-origin');
    expect(res.headers['x-powered-by']).toBeUndefined();
  });
});
