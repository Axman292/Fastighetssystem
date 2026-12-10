import 'reflect-metadata';
import type { AddressInfo } from 'node:net';
import { createApp } from '../app';
import { closePool } from '../db/db';
import { buildBgMax } from '../payments/bgmax';

/**
 * Syntetisk testkoncern för kvalitetssäkring och belastningstester (QA_TEST_PLAN.md, QA-SEED).
 *
 * Bygger via API:et (samma regler som för en användare) en koncern med tre bolag, tio fastigheter,
 * 300 objekt av alla typer, 250 aktiva avtal, 50 avslutade och 25 framtida, depositioner,
 * bankgarantier, rabatter, 30 leverantörer och avier med inbetalningar månad för månad.
 *
 * - Allt märks med "QA" i namnet och e-post på domänen qa.test, som aldrig kan ta emot post.
 * - Personnummer har serienummer 98xx (som demodata) och organisationsnummer är påhittade.
 * - Körs bara om bolaget "QA Syd Fastigheter AB" saknas, så den kan köras igen utan dubbletter.
 * - Får ALDRIG köras mot en miljö med riktiga data. Skriptet vägrar om e-post skickas på riktigt.
 *
 * Miljövariabler: QA_SCALE (1 = 300 objekt, 2 = 600 …), QA_FROM / QA_TO (månader för avier, ÅÅÅÅ-MM).
 *   pnpm --filter api build && node apps/api/dist/scripts/seed-qa.js
 */

type Json = Record<string, unknown>;

class Session {
  private cookies = new Map<string, string>();
  constructor(private base: string) {}
  async call<T = Json>(method: string, path: string, body?: unknown, raw?: { name: string; content: Buffer }): Promise<T> {
    let payload: FormData | string | undefined;
    const headers: Record<string, string> = { cookie: [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ') };
    if (raw) {
      const form = new FormData();
      form.append('file', new Blob([new Uint8Array(raw.content)]), raw.name);
      payload = form;
    } else if (body !== undefined) {
      headers['content-type'] = 'application/json';
      payload = JSON.stringify(body);
    }
    const res = await fetch(this.base + path, { method, headers, body: payload });
    for (const c of res.headers.getSetCookie()) {
      const [pair] = c.split(';');
      const i = pair.indexOf('=');
      this.cookies.set(pair.slice(0, i), pair.slice(i + 1));
    }
    const text = await res.text();
    if (!res.ok) throw new Error(`${method} ${path} gav ${res.status}: ${text.slice(0, 400)}`);
    return (text ? JSON.parse(text) : {}) as T;
  }
  get = <T = Json>(p: string) => this.call<T>('GET', p);
  post = <T = Json>(p: string, b: unknown = {}) => this.call<T>('POST', p, b);
  patch = <T = Json>(p: string, b: unknown) => this.call<T>('PATCH', p, b);
  upload = <T = Json>(p: string, name: string, content: Buffer) => this.call<T>('POST', p, undefined, { name, content });
}

function luhn(nine: string): string {
  let sum = 0;
  for (let i = 0; i < 9; i++) {
    let d = Number(nine[i]) * (i % 2 === 0 ? 2 : 1);
    if (d > 9) d -= 9;
    sum += d;
  }
  return nine + ((10 - (sum % 10)) % 10);
}

// Deterministisk slump: samma data varje körning.
let seed = 4711;
const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
const pick = <T>(a: readonly T[]) => a[Math.floor(rnd() * a.length)];

const FIRST = ['Anna', 'Erik', 'Maria', 'Lars', 'Karin', 'Johan', 'Eva', 'Per', 'Sara', 'Nils', 'Lena', 'Olof', 'Åsa', 'Örjan', 'Ingrid', 'Björn'];
const LAST = ['Qvist', 'Testsson', 'Provberg', 'Exempelsson', 'Låtsasdal', 'Fiktivgren', 'Påhittad', 'Simulén', 'Övningsbo', 'Kontrollberg'];
const STREETS = ['Testgatan', 'Provvägen', 'Övningsallén', 'Facitgatan', 'Kontrollvägen'];

function months(from: string, to: string): string[] {
  const out: string[] = [];
  let [y, m] = from.split('-').map(Number);
  while (`${y}-${String(m).padStart(2, '0')}` <= to) {
    out.push(`${y}-${String(m).padStart(2, '0')}`);
    m += 1;
    if (m === 13) [y, m] = [y + 1, 1];
  }
  return out;
}

export async function seedQa(email: string, password: string, log = console.log): Promise<Record<string, number>> {
  if (process.env.BREVO_API_KEY || process.env.SMTP_HOST) {
    throw new Error('seed-qa körs bara där e-post inte skickas på riktigt (BREVO_API_KEY och SMTP_HOST ska saknas).');
  }
  const scale = Math.max(1, Number(process.env.QA_SCALE ?? 1));
  const from = process.env.QA_FROM ?? '2025-01';
  const to = process.env.QA_TO ?? '2026-12';
  const app = await createApp();
  app.useLogger(['error']);
  await app.listen(0, '127.0.0.1');
  const s = new Session(`http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}`);
  const stats: Record<string, number> = { companies: 0, properties: 0, objects: 0, customers: 0, contracts: 0, suppliers: 0, invoices: 0, payments: 0 };
  try {
    await s.post('/auth/login', { email, password });
    const existing = await s.get<{ name: string }[]>('/companies');
    if (existing.some((c) => c.name === 'QA Syd Fastigheter AB')) {
      log('QA-koncernen finns redan, inget lades till.');
      return stats;
    }

    const COMPANIES = [
      { name: 'QA Syd Fastigheter AB', org: '55990001', bankgiro: '5050-1055' },
      { name: 'QA Kontor och Handel AB', org: '55990002', bankgiro: '5050-1063' },
      { name: 'QA Hotell och Parkering AB', org: '55990003', bankgiro: '5050-1071' },
    ];
    let custSerial = 9800;
    let objNr = 1;
    for (const [ci, c] of COMPANIES.entries()) {
      const co = await s.post<{ id: string }>('/companies', {
        name: c.name,
        orgNr: luhn(c.org + String(ci + 1)),
        bankgiro: c.bankgiro,
        vatNr: `SE${luhn(c.org + String(ci + 1))}01`,
        invoiceEmail: `ekonomi${ci + 1}@qa.test`,
        reminderFee: 60,
        lateInterestReference: true,
        lateInterestMargin: 8,
      });
      stats.companies++;
      await s.post('/auth/switch-company', { companyId: co.id });

      // Leverantörer
      for (let i = 0; i < 10; i++) {
        await s.post('/suppliers', { name: `QA Leverantör ${ci + 1}-${i + 1} AB`, email: `lev${ci}${i}@qa.test` });
        stats.suppliers++;
      }

      // Fastigheter och objekt
      const propCount = ci === 0 ? 4 : 3;
      const perProp = Math.round((100 * scale) / propCount);
      const objects: { id: string; type: string; vat: boolean }[] = [];
      for (let p = 0; p < propCount; p++) {
        const prop = await s.post<{ id: string }>('/properties', {
          name: `QA ${['Eken', 'Björken', 'Linden', 'Almen'][p]} ${ci + 1}`,
          designation: `Eslöv QA ${ci + 1}:${p + 1}`,
          category: 'mixed',
          addressLine: `${pick(STREETS)} ${p + 1}`,
          postalCode: '241 30',
          city: 'Eslöv',
        });
        stats.properties++;
        for (let o = 0; o < perProp; o++) {
          const r = rnd();
          const type =
            ci === 2
              ? r < 0.4 ? 'hotel_room' : r < 0.8 ? 'parking' : 'storage'
              : ci === 1
                ? r < 0.35 ? 'office' : r < 0.6 ? 'commercial' : r < 0.75 ? 'restaurant' : r < 0.9 ? 'parking' : 'storage'
                : r < 0.75 ? 'apartment' : r < 0.85 ? 'commercial' : r < 0.95 ? 'parking' : 'storage';
          const vat = ['office', 'commercial', 'restaurant', 'hotel_room'].includes(type) && rnd() < 0.85;
          const rent =
            type === 'parking' ? 450 + Math.floor(rnd() * 600) : type === 'storage' ? 150 + Math.floor(rnd() * 400) : 4000 + Math.floor(rnd() * 26000) + Math.floor(rnd() * 100) / 100;
          const obj = await s.post<{ id: string }>('/objects', {
            propertyId: prop.id,
            objectNr: `QA${ci + 1}-${String(objNr++).padStart(4, '0')}`,
            type,
            areaM2: type === 'parking' ? null : 15 + Math.floor(rnd() * 200),
            monthlyRent: rent,
            vatLiable: vat,
            rentValidFrom: '2024-01-01',
          });
          objects.push({ id: obj.id, type, vat });
          stats.objects++;
        }
      }

      // Hyresgäster och avtal: 83 % aktiva sedan 2025, 17 % avslutade 2025, och 8 % framtida på de lediga.
      const nActive = Math.round(objects.length * 0.83);
      const customers: string[] = [];
      const newCustomer = async (business: boolean) => {
        const name = business ? `QA ${pick(LAST)} ${pick(['Konsult', 'Handel', 'Bygg', 'Café'])} AB` : `${pick(FIRST)} ${pick(LAST)}`;
        const id = (
          await s.post<{ id: string }>('/customers', {
            kind: business ? 'organization' : 'person',
            name,
            nationalId: business
              ? luhn(`5599${String(custSerial++).padStart(5, '0')}`)
              : `19${luhn(`${60 + (custSerial % 40)}${String(1 + (custSerial % 12)).padStart(2, '0')}${String(1 + (custSerial % 28)).padStart(2, '0')}98${custSerial++ % 10}`)}`,
            email: `kund${custSerial}@qa.test`,
            phone: rnd() < 0.8 ? `070-${String(1000000 + custSerial).slice(-7)}` : undefined,
            addressLine: `${pick(STREETS)} ${1 + Math.floor(rnd() * 80)}`,
            postalCode: '241 30',
            city: 'Eslöv',
            deliveryMethod: rnd() < 0.85 ? 'email' : 'post',
          })
        ).id;
        stats.customers++;
        return id;
      };
      const contract = async (body: Json, extra?: (id: string) => Promise<void>) => {
        const k = await s.post<{ id: string }>('/contracts', body);
        await s.post(`/contracts/${k.id}/activate`, {});
        if (extra) await extra(k.id);
        stats.contracts++;
        return k.id;
      };
      for (let i = 0; i < objects.length; i++) {
        const o = objects[i];
        const business = o.vat || ['office', 'commercial', 'restaurant'].includes(o.type);
        // Var tionde hyresgäst får ett objekt till (flera objekt per hyresgäst).
        const cust = i > 0 && i % 10 === 0 && customers.length ? customers[customers.length - 1] : await newCustomer(business);
        customers.push(cust);
        const type = o.type === 'apartment' ? 'residential' : o.type === 'parking' ? 'parking' : o.type === 'storage' ? 'storage' : 'commercial';
        const active = i < nActive;
        await contract(
          {
            type,
            customerId: cust,
            startDate: '2025-01-01',
            endDate: active ? undefined : '2025-12-31',
            objectIds: [o.id],
            billingInterval: type === 'commercial' && rnd() < 0.4 ? 'quarter' : 'month',
          },
          async (id) => {
            if (rnd() < 0.3) await s.post(`/contracts/${id}/deposits`, { kind: type === 'commercial' ? 'bank_guarantee' : 'deposit', amount: 10000, receivedDate: '2024-12-20' });
            if (rnd() < 0.05) await s.post(`/contracts/${id}/charges`, { article: 'discount', description: 'QA rabatt', amount: -200, billFrom: '2025-01-01', billTo: '2025-06-30' });
          },
        );
        // Framtida avtal på hälften av de objekt vars avtal avslutades.
        if (!active && i % 2 === 0) await contract({ type, customerId: await newCustomer(business), startDate: '2027-02-01', objectIds: [o.id] });
      }

      // Avisering och inbetalningar månad för månad. 95 % betalar hela avin via bankfil.
      for (const month of months(from, to)) {
        const run = await s.post<{ id: string }>('/billing-runs', { periodMonth: month, invoiceDate: `${month}-01` });
        const d = await s.get<{ fingerprint: string; invoices: unknown[] }>(`/billing-runs/${run.id}`);
        if (!d.invoices.length) {
          await s.call('DELETE', `/billing-runs/${run.id}`);
          continue;
        }
        await s.post(`/billing-runs/${run.id}/approve`, { fingerprint: d.fingerprint, acknowledgeWarnings: true });
        const done = await s.get<{ invoices: { ocr: string | null; totalOre: number; invoiceNr: number | null }[] }>(`/billing-runs/${run.id}`);
        const mine = done.invoices.filter((x) => x.ocr && x.invoiceNr);
        stats.invoices += mine.length;
        const payments = mine
          .filter(() => rnd() < 0.95)
          .map((x, i) => ({ reference: x.ocr as string, amountOre: x.totalOre, serial: `${month.replace('-', '')}${String(i).padStart(6, '0')}` }));
        if (payments.length) {
          const file = buildBgMax({ bankgiro: c.bankgiro, date: `${month}-27`, payments });
          const up = await s.upload<{ id: string }>('/bank-files', `qa-${ci}-${month}.txt`, Buffer.from(file, 'latin1'));
          await s.post(`/bank-files/${up.id}/book`);
          stats.payments += payments.length;
        }
      }
      log(`${c.name}: ${objects.length} objekt, ${customers.length} hyresgäster.`);
    }
    log(`QA-koncernen upplagd: ${JSON.stringify(stats)}`);
    return stats;
  } finally {
    await app.close();
  }
}

if (require.main === module) {
  const email = process.env.SEED_ADMIN_EMAIL ?? 'admin@example.se';
  const password = process.env.SEED_ADMIN_PASSWORD;
  if (!password) throw new Error('SEED_ADMIN_PASSWORD saknas');
  seedQa(email, password)
    .then(() => closePool())
    .catch(async (err) => {
      console.error(err);
      await closePool().catch(() => undefined);
      process.exit(1);
    });
}
