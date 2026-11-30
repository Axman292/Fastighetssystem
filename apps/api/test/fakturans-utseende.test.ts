import type { INestApplication } from '@nestjs/common';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { accentHex, tint } from '../src/billing/letterhead';
import { login, startApp } from './helpers';

/**
 * Fakturans utseende är klart när ett bolag kan ladda upp en logotyp som hamnar
 * överst till vänster på avier, fakturor, kreditfakturor och påminnelser, välja
 * accentfärg och skriva kontaktuppgifter och ett standardmeddelande, och se
 * resultatet som en exempel-PDF innan det sparas.
 */

let app: INestApplication;
let stop: () => Promise<void>;
let agent: Awaited<ReturnType<typeof login>>;
let companyId: string;
const logo = readFileSync(join(__dirname, 'fixtures', 'exempel-logotyp.png'));

const pdfOf = (res: { body: Buffer; headers: Record<string, string> }) => {
  expect(res.headers['content-type']).toContain('application/pdf');
  return res.body.toString('latin1');
};
// Läser svaret som Buffer (PDF och bilder)
const binary = ((res: NodeJS.ReadableStream, cb: (err: Error | null, body: Buffer) => void) => {
  const chunks: Buffer[] = [];
  res.on('data', (c: Buffer) => chunks.push(c));
  res.on('end', () => cb(null, Buffer.concat(chunks)));
}) as unknown as Parameters<import('supertest').Test['parse']>[0];

beforeAll(async () => {
  ({ app, stop } = await startApp('fastighet_test_fakturans_utseende'));
  agent = await login(app);
  const me = await agent.get('/auth/me').expect(200);
  companyId = me.body.companies[0].companyId;
  await agent.post('/auth/switch-company').send({ companyId }).expect(200);
});

afterAll(async () => {
  await stop();
});

describe('accentfärg', () => {
  it('tar bolagets färg, en färg ur paletten, en egen färg eller ingen', () => {
    expect(accentHex({ invoiceAccent: 'company', color: 'petrol' })).toBe('#1d6b74');
    expect(accentHex({ invoiceAccent: 'terrakotta', color: 'petrol' })).toBe('#b0502f');
    expect(accentHex({ invoiceAccent: '#ABCDEF', color: null })).toBe('#abcdef');
    expect(accentHex({ invoiceAccent: 'none', color: 'petrol' })).toBeNull();
    // Saknar bolaget färg blir det grönt
    expect(accentHex({ invoiceAccent: 'company', color: null })).toBe('#2e6b52');
  });

  it('gör en ljus ton för betalningsrutan', () => {
    expect(tint('#000000', 0)).toBe('#ffffff');
    expect(tint('#1d6b74', 1)).toBe('#1d6b74');
  });
});

describe('inställningar', () => {
  it('sparar färg, logotypens storlek, kontaktuppgifter och meddelande', async () => {
    const r = await agent
      .patch(`/companies/${companyId}`)
      .send({ invoiceAccent: '#1D6B74', invoiceLogoSize: 'large', invoiceShowName: false, invoicePhone: '040-12 34 56', invoiceWebsite: 'www.exempel.se', invoiceMessage: 'Glöm inte att anmäla fel via felanmälan på hemsidan.' })
      .expect(200);
    expect(r.body).toMatchObject({ invoiceAccent: '#1d6b74', invoiceLogoSize: 'large', invoiceShowName: false, invoicePhone: '040-12 34 56', invoiceWebsite: 'www.exempel.se' });
  });

  it('säger tydligt till om färgkoden är fel', async () => {
    const r = await agent.patch(`/companies/${companyId}`).send({ invoiceAccent: 'lila' }).expect(400);
    expect(r.body.fields[0]).toMatchObject({ path: 'invoiceAccent' });
  });

  it('tömmer kontaktuppgifter med tom text', async () => {
    const r = await agent.patch(`/companies/${companyId}`).send({ invoiceWebsite: '' }).expect(200);
    expect(r.body.invoiceWebsite).toBeNull();
  });
});

describe('logotyp', () => {
  it('tar emot en PNG och visar den igen', async () => {
    const r = await agent.post(`/companies/${companyId}/logo`).attach('file', logo, 'exempel-logotyp.png').expect(201);
    expect(r.body.invoiceLogoName).toBe('exempel-logotyp.png');
    const img = await agent.get(`/companies/${companyId}/logo`).buffer(true).parse(binary).expect(200);
    expect(img.headers['content-type']).toBe('image/png');
    expect(Buffer.compare(img.body, logo)).toBe(0);
  });

  it('nekar SVG med en förklaring om hur man gör', async () => {
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"></svg>');
    const r = await agent.post(`/companies/${companyId}/logo`).attach('file', svg, { filename: 'logo.svg', contentType: 'image/svg+xml' }).expect(400);
    expect(r.body.message).toContain('PNG');
  });

  it('nekar filer som inte är bilder', async () => {
    const r = await agent.post(`/companies/${companyId}/logo`).attach('file', Buffer.from('hej'), 'logo.png').expect(400);
    expect(r.body.message).toContain('PNG- eller JPG');
  });

  it('skickar inte med bilden när fakturauppgifterna läses som JSON', async () => {
    const list = await agent.get('/companies').expect(200);
    expect(JSON.stringify(list.body)).not.toContain('content');
  });
});

describe('förhandsvisning', () => {
  it('ritar logotypen på avi, faktura, kreditfaktura och påminnelse', async () => {
    for (const kind of ['rent_notice', 'invoice', 'credit_note', 'reminder']) {
      const r = await agent.post(`/companies/${companyId}/invoice-preview`).send({ kind }).buffer(true).parse(binary).expect(201);
      const pdf = pdfOf(r);
      expect(pdf.startsWith('%PDF')).toBe(true);
      // Bilden ligger i PDF:en som en bild (XObject)
      expect(pdf).toMatch(/\/Subtype \/Image/);
    }
  });

  it('visar osparade inställningar utan att spara dem', async () => {
    const r = await agent
      .post(`/companies/${companyId}/invoice-preview`)
      .send({ kind: 'rent_notice', settings: { invoiceAccent: 'none', invoiceMessage: 'Bara ett test' } })
      .buffer(true)
      .parse(binary)
      .expect(201);
    expect(pdfOf(r).length).toBeGreaterThan(1000);
    const c = await agent.get(`/companies/${companyId}`).expect(200);
    expect(c.body.invoiceAccent).toBe('#1d6b74');
  });

  it('fungerar utan logotyp när den tagits bort', async () => {
    const d = await agent.delete(`/companies/${companyId}/logo`).expect(200);
    expect(d.body.invoiceLogoName).toBeNull();
    await agent.get(`/companies/${companyId}/logo`).expect(404);
    const r = await agent.post(`/companies/${companyId}/invoice-preview`).send({ kind: 'invoice' }).buffer(true).parse(binary).expect(201);
    expect(pdfOf(r)).not.toMatch(/\/Subtype \/Image/);
  });
});
