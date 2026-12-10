import type { INestApplication } from '@nestjs/common';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { login, startApp } from './helpers';

/**
 * QA fas 7: behörighetsmatris. Alla endpoints i API:t hämtas ur routern och anropas
 * som oinloggad och som läsbehörig. Ingen skrivning får lyckas, och inget anrop får ge 500.
 * Fångar nya endpoints automatiskt, eftersom listan byggs från koden och inte för hand.
 */

type Route = { method: string; path: string };
let app: INestApplication;
let stop: () => Promise<void>;
let routes: Route[] = [];
const PW = 'Läsbehörig-QA-lösen-2026';

/** Endpoints som medvetet är öppna utan inloggning (publika formulär, inloggning, Mina sidor-inloggning, hälsa). */
const PUBLIC = [
  /^\/health/,
  /^\/auth\/(login|login\/mfa|logout|password\/forgot|password\/set|token\/)/,
  /^\/public\//,
  /^\/portal\/auth\//,
  /^\/work-orders\/public/,
  /^\/felanmalan/,
  /^\/arbetsorder/,
  /^\/vacancies\/public/,
  /^\/intresse/,
];

const FAKE_ID = '00000000-0000-4000-8000-000000000001';
const fill = (path: string) => path.replace(/:[A-Za-z]+/g, FAKE_ID);

beforeAll(async () => {
  process.env.OUTBOX_DIR = mkdtempSync(join(tmpdir(), 'qa-beh-'));
  for (const k of ['BREVO_API_KEY', 'SMTP_HOST']) delete process.env[k];
  ({ app, stop } = await startApp('fastighet_test_qa_behorighet'));
  const express = app.getHttpAdapter().getInstance() as { router?: { stack: unknown[] }; _router?: { stack: unknown[] } };
  const stack = (express.router ?? express._router)!.stack as { route?: { path: string; methods: Record<string, boolean> } }[];
  routes = stack
    .filter((l) => l.route)
    .flatMap((l) => Object.keys(l.route!.methods).map((m) => ({ method: m.toUpperCase(), path: l.route!.path })));
  const admin = await login(app);
  const me = await admin.get('/auth/me').expect(200);
  const company = me.body.companies[0].companyId;
  await admin.post('/auth/switch-company').send({ companyId: company }).expect(200);
  await admin.post('/users').send({ email: 'lasare@qa.test', name: 'Läs Behörig', password: PW, roleKey: 'reader' }).expect(201);
});

afterAll(async () => stop());

describe('behörighetsmatris över alla endpoints', () => {
  it('routern har hittats', () => {
    expect(routes.length).toBeGreaterThan(400);
  });

  it('oinloggad: alla skyddade endpoints svarar 401, inget ger 500', async () => {
    const http = request(app.getHttpServer());
    const open: string[] = [];
    const crash: string[] = [];
    for (const r of routes) {
      if (PUBLIC.some((p) => p.test(r.path))) continue;
      const res = await (http as unknown as Record<string, (p: string) => request.Test>)[r.method.toLowerCase()](fill(r.path)).send({});
      if (res.status >= 500) crash.push(`${r.method} ${r.path} → ${res.status}`);
      else if (res.status !== 401) open.push(`${r.method} ${r.path} → ${res.status}`);
    }
    expect(crash).toEqual([]);
    expect(open).toEqual([]);
  });

  it('läsbehörig: ingen skrivning lyckas och inget ger 500', async () => {
    const reader = await login(app, 'lasare@qa.test', PW);
    const me = await reader.get('/auth/me').expect(200);
    await reader.post('/auth/switch-company').send({ companyId: me.body.companies[0].companyId }).expect(200);
    const allowed = new Set(['POST /auth/logout', 'POST /auth/switch-company', 'POST /auth/login', 'POST /auth/login/mfa']);
    const wrote: string[] = [];
    const crash: string[] = [];
    for (const r of routes) {
      if (r.method === 'GET' || PUBLIC.some((p) => p.test(r.path))) continue;
      if (allowed.has(`${r.method} ${r.path}`) || r.path.startsWith('/account')) continue; // eget konto får ändras
      const res = await (reader as unknown as Record<string, (p: string) => request.Test>)[r.method.toLowerCase()](fill(r.path)).send({});
      if (res.status >= 500) crash.push(`${r.method} ${r.path} → ${res.status}`);
      else if (res.status < 300) wrote.push(`${r.method} ${r.path} → ${res.status}`);
    }
    expect(crash).toEqual([]);
    expect(wrote).toEqual([]);
  });

  it('läsbehörig: GET med påhittat id ger aldrig 500', async () => {
    const reader = await login(app, 'lasare@qa.test', PW);
    const crash: string[] = [];
    for (const r of routes) {
      if (r.method !== 'GET') continue;
      const res = await reader.get(fill(r.path));
      if (res.status >= 500) crash.push(`${r.path} → ${res.status}`);
    }
    expect(crash).toEqual([]);
  });

  it('administratör: tomma och felaktiga anrop till alla endpoints ger begripliga fel, aldrig 500', async () => {
    const admin = await login(app);
    const me = await admin.get('/auth/me').expect(200);
    await admin.post('/auth/switch-company').send({ companyId: me.body.companies[0].companyId }).expect(200);
    const crash: string[] = [];
    const bodies: unknown[] = [{}, { amount: -1, date: 'inte-ett-datum', name: 'x'.repeat(10_000), id: "'; drop table invoice; --" }, []];
    for (const r of routes) {
      if (r.path === '/auth/logout' || r.path.startsWith('/account')) continue;
      for (const body of r.method === 'GET' ? [undefined] : bodies) {
        const req = (admin as unknown as Record<string, (p: string) => request.Test>)[r.method.toLowerCase()](fill(r.path));
        const res = body === undefined ? await req : await req.send(body as object);
        if (res.status >= 500) crash.push(`${r.method} ${r.path} ${JSON.stringify(body)?.slice(0, 40)} → ${res.status}`);
      }
    }
    expect(crash).toEqual([]);
  });
});
