import { BadRequestException } from '@nestjs/common';
import PDFDocument from 'pdfkit';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { Doc, footer, ink, L, muted } from '../billing/invoice-pdf';
import { companyInfo, type BillTo, type CompanyInfo } from '../billing/invoice-store';
import { header } from '../payments/letters-pdf';
import { criteriaSchema, MERGE_FIELDS, merge, selectTenants, unknownFields, valuesFor } from './messages';

/**
 * Brev till hyresgäster: samma urval och kopplingsfält som Utskick, men resultatet
 * är en PDF med ett brev per hyresgäst som skrivs ut och skickas med vanlig post.
 * Adressen hamnar där fönsterkuvertets ruta sitter.
 */

export const letterCriteriaSchema = criteriaSchema.extend({
  /** Bara de här hyresgästerna (till exempel ett brev till en enda hyresgäst). Tomt = alla som matchar urvalet. */
  customerIds: z.array(z.string().uuid()).max(10000).default([]),
});
export type LetterCriteria = z.output<typeof letterCriteriaSchema>;

export const letterContentSchema = z.object({
  subject: z.string().max(200).default(''),
  body: z.string().max(20000).default(''),
});

export const letterPreviewSchema = z.object({ criteria: letterCriteriaSchema.prefault({}), content: letterContentSchema.prefault({}) });

export const letterCreateSchema = letterPreviewSchema
  .extend({
    name: z.string().trim().min(1, 'Ge brevet ett namn').max(200),
    templateId: z.string().uuid().nullable().optional(),
    excludeCustomerIds: z.array(z.string().uuid()).max(10000).default([]),
  })
  .superRefine((v, ctx) => letterIssues(v.content).forEach((i) => ctx.addIssue({ code: 'custom', ...i })));

function letterIssues(c: z.output<typeof letterContentSchema>): { path: string[]; message: string }[] {
  const out: { path: string[]; message: string }[] = [];
  if (!c.subject.trim()) out.push({ path: ['content', 'subject'], message: 'Skriv en rubrik' });
  if (!c.body.trim()) out.push({ path: ['content', 'body'], message: 'Skriv brevets text' });
  for (const key of ['subject', 'body'] as const) {
    const bad = unknownFields(c[key]);
    if (bad.length) out.push({ path: ['content', key], message: `Okänt kopplingsfält: ${bad.map((b) => `{${b}}`).join(', ')}` });
  }
  return out;
}

export interface LetterAddress {
  careOf: string | null;
  addressLine: string | null;
  postalCode: string | null;
  city: string | null;
  country: string;
}

/**
 * Postadress per hyresgäst. Kundens egen adress gäller i första hand. Saknas den
 * (vanligt för hyresgäster som bor i objektet) används adressen till objektet de hyr,
 * med fastighetens postnummer och ort.
 */
export async function addressesFor(client: PoolClient, customerIds: string[]): Promise<Map<string, { address: LetterAddress; source: 'customer' | 'object' | null }>> {
  if (!customerIds.length) return new Map();
  const { rows } = await client.query(
    `select c.id, c.care_of, c.address_line, c.postal_code, c.city, c.country,
            o.address_line as obj_address, p.postal_code as obj_postal, p.city as obj_city
     from customer c
     left join lateral (
       select coalesce(ro.address_line, pr.address_line) as address_line, pr.id as property_id
       from contract k
       join contract_object x on x.contract_id = k.id
       join rental_object ro on ro.id = x.object_id
       join property pr on pr.id = ro.property_id
       where k.customer_id = c.id and k.status in ('active','terminated')
         and (k.end_date is null or k.end_date >= current_date)
       order by (ro.type in ('apartment','hotel_apartment')) desc, k.start_date
       limit 1
     ) o on true
     left join property p on p.id = o.property_id
     where c.id = any($1::uuid[])`,
    [customerIds],
  );
  const out = new Map<string, { address: LetterAddress; source: 'customer' | 'object' | null }>();
  for (const r of rows) {
    const own = !!r.address_line?.trim() && !!r.postal_code?.trim();
    const fromObject = !own && !!r.obj_address?.trim() && !!r.obj_postal?.trim();
    out.set(r.id, {
      address: own
        ? { careOf: r.care_of, addressLine: r.address_line, postalCode: r.postal_code, city: r.city, country: r.country ?? 'SE' }
        : fromObject
          ? { careOf: null, addressLine: r.obj_address, postalCode: r.obj_postal, city: r.obj_city, country: 'SE' }
          : { careOf: null, addressLine: r.address_line ?? null, postalCode: r.postal_code ?? null, city: r.city ?? null, country: r.country ?? 'SE' },
      source: own ? 'customer' : fromObject ? 'object' : null,
    });
  }
  return out;
}

async function tenantsFor(client: PoolClient, companyId: string, c: LetterCriteria) {
  const all = await selectTenants(client, companyId, c);
  if (!c.customerIds.length) return all;
  const only = new Set(c.customerIds);
  return all.filter((t) => only.has(t.customerId));
}

/** Vilka som får brevet, adressen och texten för var och en. Inget sparas. */
export async function letterPreview(client: PoolClient, companyId: string, input: z.output<typeof letterPreviewSchema>) {
  const co = await companyInfo(client, companyId);
  const tenants = await tenantsFor(client, companyId, input.criteria);
  const addresses = await addressesFor(client, tenants.map((t) => t.customerId));
  const recipients = tenants.map((t) => {
    const v = valuesFor(t, co.name);
    const a = addresses.get(t.customerId);
    return {
      customerId: t.customerId,
      customerNr: t.customerNr,
      name: t.name,
      properties: t.properties,
      objects: t.objects,
      address: a?.address ?? null,
      addressSource: a?.source ?? null,
      subject: merge(input.content.subject, v),
      body: merge(input.content.body, v),
    };
  });
  return {
    recipients,
    summary: { tenants: recipients.length, missingAddress: recipients.filter((r) => !r.addressSource).length },
    issues: letterIssues(input.content).map((i) => i.message),
    fields: MERGE_FIELDS,
    company: { name: co.name, addressLine: co.addressLine, postalCode: co.postalCode, city: co.city },
  };
}

/** Sparar brevet och en rad per hyresgäst med den text som hamnar i brevet. */
export async function createLetter(client: PoolClient, companyId: string, input: z.output<typeof letterCreateSchema>) {
  const preview = await letterPreview(client, companyId, input);
  const excluded = new Set(input.excludeCustomerIds);
  const recipients = preview.recipients.filter((r) => !excluded.has(r.customerId));
  if (!recipients.length) throw new BadRequestException('Inga hyresgäster matchar urvalet');

  await client.query('select pg_advisory_xact_lock(hashtext($1))', [`letter:${companyId}`]);
  const nr = (await client.query('select coalesce(max(letter_nr), 0) + 1 as nr from letter where company_id = $1', [companyId])).rows[0].nr;
  const { rows } = await client.query(
    `insert into letter (company_id, letter_nr, name, subject, body, criteria, template_id, recipient_count)
     values ($1, $2, $3, $4, $5, $6, $7, $8) returning id, letter_nr as "letterNr"`,
    [
      companyId,
      nr,
      input.name,
      input.content.subject,
      input.content.body,
      JSON.stringify({ ...input.criteria, excludeCustomerIds: input.excludeCustomerIds }),
      input.templateId ?? null,
      recipients.length,
    ],
  );
  const letterId = rows[0].id as string;
  const col = <K extends keyof (typeof recipients)[number]>(k: K) => recipients.map((r) => r[k]);
  await client.query(
    `insert into letter_recipient (company_id, letter_id, customer_id, customer_nr, customer_name, address, missing_address, subject, body)
     select $1, $2, * from unnest($3::uuid[], $4::int[], $5::text[], $6::jsonb[], $7::boolean[], $8::text[], $9::text[])`,
    [
      companyId,
      letterId,
      col('customerId'),
      col('customerNr'),
      col('name'),
      recipients.map((r) => JSON.stringify(r.address ?? {})),
      recipients.map((r) => !r.addressSource),
      col('subject'),
      col('body'),
    ],
  );
  return { id: letterId, letterNr: rows[0].letterNr as number };
}

// -------------------------------------------------------------------- PDF

export interface PrintedLetter {
  customerNr: number | null;
  customerName: string;
  address: Partial<LetterAddress>;
  subject: string;
  body: string;
  date: string;
}

/** Brev som PDF, ett eller flera per fil. Varje brev börjar på en ny sida. */
export function renderLettersPdf(company: CompanyInfo, letters: PrintedLetter[], title: string): Promise<Buffer> {
  // Större marginal nedtill så att långa brev inte skriver över sidfoten.
  const doc = new PDFDocument({ size: 'A4', bufferPages: true, margins: { top: 56, bottom: 100, left: L, right: L }, info: { Title: title } });
  const chunks: Buffer[] = [];
  doc.on('data', (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((resolve) => doc.on('end', () => resolve(Buffer.concat(chunks))));
  letters.forEach((l, i) => {
    if (i > 0) doc.addPage();
    drawLetter(doc, company, l);
  });
  const range = doc.bufferedPageRange();
  for (let p = 0; p < range.count; p++) {
    doc.switchToPage(p);
    footer(doc, { company }, 1, 1);
  }
  doc.end();
  return done;
}

function drawLetter(doc: Doc, c: CompanyInfo, l: PrintedLetter) {
  const width = doc.page.width - 2 * L;
  const billTo: BillTo = {
    customerNr: l.customerNr ?? 0,
    kind: 'person',
    name: l.customerName,
    nationalId: null,
    vatNr: null,
    careOf: l.address.careOf ?? null,
    addressLine: l.address.addressLine ?? null,
    postalCode: l.address.postalCode ?? null,
    city: l.address.city ?? null,
    country: l.address.country ?? 'SE',
    reference: null,
    email: null,
    peppolId: null,
  };
  let y = header(doc, c, '', billTo, [
    ['Datum', l.date],
    ['Kundnummer', l.customerNr ? String(l.customerNr) : null],
  ]);
  y += 10;
  doc.font('Helvetica-Bold').fontSize(14).fillColor(ink).text(l.subject, L, y, { width });
  doc.moveDown(0.8);
  doc.font('Helvetica').fontSize(10.5).fillColor(ink).text(l.body, L, doc.y, { width, lineGap: 3, paragraphGap: 2 });
  if (!l.address.addressLine) {
    // Syns bara på utskriften, så att brev utan adress inte postas av misstag.
    doc.font('Helvetica').fontSize(8).fillColor(muted).text('Adress saknas', L + 10, 120, { width: 230 });
  }
}

/** Brev som är sparade i databasen, i namnordning. */
export async function printedLetters(client: PoolClient, letterId: string, recipientId?: string): Promise<PrintedLetter[]> {
  const { rows } = await client.query(
    `select r.customer_nr as "customerNr", r.customer_name as "customerName", r.address, r.subject, r.body,
            to_char(l.created_at at time zone 'Europe/Stockholm', 'YYYY-MM-DD') as date
     from letter_recipient r join letter l on l.id = r.letter_id
     where r.letter_id = $1 and ($2::uuid is null or r.id = $2)
     order by r.customer_name, r.customer_nr`,
    [letterId, recipientId ?? null],
  );
  return rows;
}
