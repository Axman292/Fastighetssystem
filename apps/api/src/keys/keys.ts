import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { typeError, withoutDefaults } from '../common/validation';
import { isoDate } from '../common/money';

/**
 * Nyckelkvittenser.
 *
 * Nyckelregistret har en rad per nyckel, tagg, kort eller fjärrkontroll med hur
 * många exemplar som finns. En kvittens lämnar ut exemplar till en hyresgäst,
 * en hantverkare eller någon annan. Återlämnade och borttappade exemplar
 * registreras mot kvittensens rader; ett borttappat exemplar dras av från
 * antalet som finns. Ute och lediga räknas fram ur kvittenserna.
 */

export const KEY_KINDS = ['key', 'tag', 'card', 'remote', 'other'] as const;
export const KEY_KIND_LABEL: Record<(typeof KEY_KINDS)[number], string> = {
  key: 'Nyckel',
  tag: 'Tagg',
  card: 'Kort',
  remote: 'Fjärrkontroll',
  other: 'Övrigt',
};
export const RECIPIENT_KINDS = ['tenant', 'contractor', 'other'] as const;

const text = (max = 200) =>
  z
    .string()
    .trim()
    .max(max)
    .optional()
    .nullable()
    .transform((v) => (v ? v : null));
const uuid = z.string().uuid('Välj ett alternativ');
const optUuid = z
  .string()
  .uuid()
  .optional()
  .nullable()
  .or(z.literal('').transform(() => null))
  .transform((v) => v ?? null);

export const keyItemSchema = z.object({
  propertyId: uuid,
  objectId: optUuid,
  keyNr: z.string().trim().min(1, 'Ange nyckelns märkning').max(60),
  kind: z.enum(KEY_KINDS).default('key'),
  keySystem: text(120),
  description: text(200),
  totalCount: z.number({ error: typeError('Ange antal') }).int().min(0).max(10000).default(1),
  notes: text(1000),
});
export const keyItemUpdateSchema = withoutDefaults(keyItemSchema.omit({ propertyId: true })).partial().extend({ active: z.boolean().optional() });

export const receiptSchema = z
  .object({
    recipientKind: z.enum(RECIPIENT_KINDS),
    customerId: optUuid,
    supplierId: optUuid,
    recipientName: text(120),
    recipientPhone: text(40),
    propertyId: uuid,
    objectId: optUuid,
    contractId: optUuid,
    handedOutOn: isoDate,
    dueBackOn: isoDate.optional().nullable().or(z.literal('').transform(() => null)).transform((v) => v ?? null),
    signed: z.boolean().default(false),
    note: text(1000),
    lines: z
      .array(z.object({ keyId: uuid, count: z.number().int().min(1, 'Minst 1').max(1000) }))
      .min(1, 'Välj minst en nyckel'),
  })
  .superRefine((r, ctx) => {
    if (r.recipientKind === 'tenant' && !r.customerId) ctx.addIssue({ code: 'custom', path: ['customerId'], message: 'Välj hyresgäst' });
    if (r.recipientKind === 'contractor' && !r.supplierId) ctx.addIssue({ code: 'custom', path: ['supplierId'], message: 'Välj hantverkare' });
    if (r.recipientKind === 'other' && !r.recipientName) ctx.addIssue({ code: 'custom', path: ['recipientName'], message: 'Ange vem som får nycklarna' });
    if (r.dueBackOn && r.dueBackOn < r.handedOutOn) ctx.addIssue({ code: 'custom', path: ['dueBackOn'], message: 'Kan inte vara före utlämningen' });
    const ids = r.lines.map((l) => l.keyId);
    if (new Set(ids).size !== ids.length) ctx.addIssue({ code: 'custom', path: ['lines'], message: 'Samma nyckel finns två gånger' });
  });

export const receiptUpdateSchema = z.object({
  signed: z.boolean().optional(),
  dueBackOn: isoDate.optional().nullable().or(z.literal('').transform(() => null)),
  note: text(1000),
});

export const returnSchema = z.object({
  date: isoDate,
  note: text(500),
  lines: z
    .array(z.object({ lineId: uuid, returned: z.number().int().min(0).max(1000).default(0), lost: z.number().int().min(0).max(1000).default(0) }))
    .min(1)
    // Samma kvittensrad två gånger räknades mot samma antal ute (SECURITY_REVIEW 19).
    .refine((l) => new Set(l.map((x) => x.lineId)).size === l.length, 'Samma nyckel finns två gånger'),
});

/** Ute, återlämnat och borttappat per kvittensrad. */
const LINE_SUMS = `
  select l.id as line_id,
         coalesce(sum(r.count) filter (where r.kind = 'returned'), 0)::int as returned,
         coalesce(sum(r.count) filter (where r.kind = 'lost'), 0)::int as lost
  from key_receipt_line l left join key_return r on r.line_id = l.id
  group by l.id`;

export const ITEM_SELECT = `
  select k.id, k.company_id as "companyId", co.name as "companyName", k.property_id as "propertyId", p.name as "propertyName",
         k.object_id as "objectId", o.object_nr as "objectNr", k.key_nr as "keyNr", k.kind, k.key_system as "keySystem",
         k.description, k.total_count as "totalCount", k.notes, k.active,
         coalesce(s.out, 0)::int as "outCount",
         (k.total_count - coalesce(s.out, 0))::int as "availableCount",
         coalesce(s.lost, 0)::int as "lostCount"
  from key_item k
  join company co on co.id = k.company_id
  join property p on p.id = k.property_id
  left join rental_object o on o.id = k.object_id
  left join lateral (
    select sum(l.count - x.returned - x.lost) as out, sum(x.lost) as lost
    from key_receipt_line l join (${LINE_SUMS}) x on x.line_id = l.id
    join key_receipt rr on rr.id = l.receipt_id and rr.voided_at is null
    where l.key_id = k.id
  ) s on true`;

/**
 * Kvittenser med mottagare, nycklar i klartext och vad som är kvar ute.
 * För hyresgäster visas avtalets slutdatum, så att nycklar som ska tillbaka vid
 * avflyttningen syns i tid.
 */
export const RECEIPT_SELECT = `
  select r.id, r.company_id as "companyId", co.name as "companyName", r.receipt_nr as "receiptNr",
         r.recipient_kind as "recipientKind", r.customer_id as "customerId", r.supplier_id as "supplierId",
         coalesce(r.recipient_name, cu.name, su.name) as "recipientName",
         coalesce(r.recipient_phone, cu.phone, su.phone) as "recipientPhone",
         cu.customer_nr as "customerNr",
         r.property_id as "propertyId", p.name as "propertyName", r.object_id as "objectId", o.object_nr as "objectNr",
         r.contract_id as "contractId", ct.contract_nr as "contractNr",
         r.handed_out_on::text as "handedOutOn", r.due_back_on::text as "dueBackOn", r.signed, r.note,
         r.created_at as "createdAt",
         r.voided_at as "voidedAt", r.void_reason as "voidReason", (select name from app_user vu where vu.id = r.voided_by) as "voidedByName",
         t.total::int as "totalCount", (case when r.voided_at is null then t.out else 0 end)::int as "outCount", t.lost::int as "lostCount",
         t.summary, t.last_return::text as "lastReturnOn",
         mv.end_date::text as "moveOutOn"
  from key_receipt r
  join company co on co.id = r.company_id
  join property p on p.id = r.property_id
  left join rental_object o on o.id = r.object_id
  left join customer cu on cu.id = r.customer_id
  left join supplier su on su.id = r.supplier_id
  left join contract ct on ct.id = r.contract_id
  left join lateral (
    select sum(l.count) as total, sum(l.count - x.returned - x.lost) as out, sum(x.lost) as lost,
           string_agg(coalesce(l.key_nr, k.key_nr) || case when l.count > 1 then ' ×' || l.count else '' end, ', ' order by coalesce(l.key_nr, k.key_nr)) as summary,
           (select max(z.occurred_on) from key_return z join key_receipt_line zl on zl.id = z.line_id where zl.receipt_id = r.id) as last_return
    from key_receipt_line l join key_item k on k.id = l.key_id join (${LINE_SUMS}) x on x.line_id = l.id
    where l.receipt_id = r.id
  ) t on true
  left join lateral (
    -- Avflyttning: kvittensens avtal, annars hyresgästens avtal för objektet
    select c.end_date from contract c
    where r.recipient_kind = 'tenant' and c.status in ('active','terminated')
      and (c.id = r.contract_id
           or (r.contract_id is null and c.customer_id = r.customer_id
               and (r.object_id is null or exists (select 1 from contract_object x where x.contract_id = c.id and x.object_id = r.object_id))))
    order by (c.id = r.contract_id) desc, c.start_date desc
    limit 1
  ) mv on true`;

export interface ReceiptFilter {
  status?: string;
  customerId?: string | null;
  supplierId?: string | null;
  objectId?: string | null;
  propertyId?: string | null;
}

export async function listReceipts(client: PoolClient, f: ReceiptFilter) {
  const { rows } = await client.query(
    `select * from (${RECEIPT_SELECT}) q
     where ($1::text is null or $1 = 'all' or ($1 = 'open' and "outCount" > 0) or ($1 = 'closed' and "outCount" = 0))
       and ($2::uuid is null or "customerId" = $2) and ($3::uuid is null or "supplierId" = $3)
       and ($4::uuid is null or "objectId" = $4 or exists (select 1 from key_receipt_line l join key_item k on k.id = l.key_id where l.receipt_id = q.id and k.object_id = $4))
       and ($5::uuid is null or "propertyId" = $5)
     order by "handedOutOn" desc, "receiptNr" desc
     limit 2000`,
    [f.status || null, f.customerId ?? null, f.supplierId ?? null, f.objectId ?? null, f.propertyId ?? null],
  );
  return rows;
}

export async function receiptDetail(client: PoolClient, id: string) {
  const { rows } = await client.query(`${RECEIPT_SELECT} where r.id = $1`, [id]);
  if (!rows[0]) throw new NotFoundException('Kvittensen finns inte');
  const { rows: lines } = await client.query(
    `select l.id, l.key_id as "keyId", coalesce(l.key_nr, k.key_nr) as "keyNr", k.kind, k.key_system as "keySystem",
            coalesce(l.key_description, k.description) as description,
            o.object_nr as "objectNr", l.count, x.returned, x.lost,
            (case when r.voided_at is null then l.count - x.returned - x.lost else 0 end)::int as "outCount"
     from key_receipt_line l join key_receipt r on r.id = l.receipt_id join key_item k on k.id = l.key_id
     left join rental_object o on o.id = k.object_id
     join (${LINE_SUMS}) x on x.line_id = l.id
     where l.receipt_id = $1 order by coalesce(l.key_nr, k.key_nr)`,
    [id],
  );
  const { rows: returns } = await client.query(
    `select z.id, z.line_id as "lineId", coalesce(l.key_nr, k.key_nr) as "keyNr", z.kind, z.count, z.occurred_on::text as "occurredOn", z.note,
            z.created_at as "createdAt", u.name as "createdByName"
     from key_return z join key_receipt_line l on l.id = z.line_id join key_item k on k.id = l.key_id
     left join app_user u on u.id = z.created_by
     where l.receipt_id = $1 order by z.occurred_on, z.created_at`,
    [id],
  );
  return { ...rows[0], lines, returns };
}

type ReceiptInput = z.output<typeof receiptSchema>;

/** Skapar en kvittens. Kontrollerar att nycklarna hör till fastigheten och att det finns lediga exemplar. */
export async function createReceipt(
  client: PoolClient,
  companyId: string,
  d: ReceiptInput,
): Promise<{ id: string; receiptNr: number; warnings: string[] }> {
  const warnings: string[] = [];
  await client.query(`select pg_advisory_xact_lock(hashtext('key_receipt:' || $1))`, [companyId]);
  const prop = await client.query('select 1 from property where id = $1 and company_id = $2', [d.propertyId, companyId]);
  if (!prop.rowCount) throw new BadRequestException('Fastigheten finns inte i bolaget');
  if (d.objectId) {
    const o = await client.query('select 1 from rental_object where id = $1 and property_id = $2', [d.objectId, d.propertyId]);
    if (!o.rowCount) throw new BadRequestException('Objektet hör inte till fastigheten');
  }
  let contractId = d.contractId;
  if (d.recipientKind === 'tenant') {
    const c = await client.query('select 1 from customer where id = $1 and company_id = $2', [d.customerId, companyId]);
    if (!c.rowCount) throw new BadRequestException('Hyresgästen finns inte i bolaget');
    if (contractId) {
      const k = await client.query('select 1 from contract where id = $1 and customer_id = $2', [contractId, d.customerId]);
      if (!k.rowCount) throw new BadRequestException('Avtalet hör inte till hyresgästen');
      if (d.objectId) {
        const x = await client.query('select 1 from contract_object where contract_id = $1 and object_id = $2', [contractId, d.objectId]);
        if (!x.rowCount) throw new BadRequestException('Avtalet omfattar inte objektet');
      }
    } else if (d.objectId) {
      // Koppla till hyresgästens gällande eller kommande avtal för objektet
      const k = await client.query(
        `select c.id from contract c join contract_object x on x.contract_id = c.id
         where c.customer_id = $1 and x.object_id = $2 and c.status in ('active','terminated','draft')
           and (c.end_date is null or c.end_date >= $3::date)
         order by c.start_date desc limit 1`,
        [d.customerId, d.objectId, d.handedOutOn],
      );
      contractId = k.rows[0]?.id ?? null;
    }
  } else if (d.recipientKind === 'contractor') {
    const s = await client.query('select 1 from supplier where id = $1 and company_id = $2', [d.supplierId, companyId]);
    if (!s.rowCount) throw new BadRequestException('Hantverkaren finns inte i leverantörsregistret');
  }

  // Låset ovan gör att två samtidiga utlämningar inte kan ta samma lediga exemplar.
  const { rows: items } = await client.query(
    `select id, "keyNr", description, "propertyId", "objectId", "objectNr", "availableCount", active from (${ITEM_SELECT}) i where id = any ($1::uuid[])`,
    [d.lines.map((l) => l.keyId)],
  );
  const byId = new Map(items.map((i) => [i.id as string, i]));
  for (const l of d.lines) {
    const k = byId.get(l.keyId);
    if (!k) throw new BadRequestException('En vald nyckel finns inte');
    if (k.propertyId !== d.propertyId) throw new BadRequestException(`Nyckel ${k.keyNr} hör till en annan fastighet`);
    if (!k.active) throw new BadRequestException(`Nyckel ${k.keyNr} är inaktiv`);
    // En lägenhetsnyckel på en kvittens för ett annat objekt kan vara rätt (t.ex. en hantverkare), men oftast ett misstag.
    if (k.objectId && d.objectId && k.objectId !== d.objectId) warnings.push(`Nyckel ${k.keyNr} hör till objekt ${k.objectNr}, inte till kvittensens objekt.`);
    if (l.count > k.availableCount) {
      throw new ConflictException(
        k.availableCount > 0
          ? `Det finns bara ${k.availableCount} lediga exemplar av ${k.keyNr}. Öka antalet i nyckelregistret om ni har fler.`
          : `Alla exemplar av ${k.keyNr} är utlämnade. Öka antalet i nyckelregistret om ni har fler.`,
      );
    }
  }

  // Nummerserien återanvänder aldrig ett nummer, inte heller när den senaste kvittensen tagits bort.
  const nr = (
    await client.query(
      `insert into key_receipt_counter (company_id, last_nr)
       values ($1, coalesce((select max(receipt_nr) from key_receipt where company_id = $1), 0) + 1)
       on conflict (company_id) do update set last_nr = key_receipt_counter.last_nr + 1
       returning last_nr`,
      [companyId],
    )
  ).rows[0].last_nr as number;
  // Mottagarens namn sparas på kvittensen som det var vid utlämningen
  const recipientName =
    d.recipientKind === 'tenant'
      ? (await client.query('select name from customer where id = $1', [d.customerId])).rows[0].name
      : d.recipientKind === 'contractor'
        ? (await client.query('select name from supplier where id = $1', [d.supplierId])).rows[0].name
        : d.recipientName;
  const { rows } = await client.query(
    `insert into key_receipt (company_id, receipt_nr, recipient_kind, customer_id, supplier_id, recipient_name, recipient_phone,
                              property_id, object_id, contract_id, handed_out_on, due_back_on, signed, note)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14) returning id`,
    [
      companyId,
      nr,
      d.recipientKind,
      d.recipientKind === 'tenant' ? d.customerId : null,
      d.recipientKind === 'contractor' ? d.supplierId : null,
      recipientName,
      d.recipientPhone,
      d.propertyId,
      d.objectId,
      d.recipientKind === 'tenant' ? contractId : null,
      d.handedOutOn,
      d.dueBackOn,
      d.signed,
      d.note,
    ],
  );
  for (const l of d.lines) {
    const k = byId.get(l.keyId)!;
    await client.query('insert into key_receipt_line (company_id, receipt_id, key_id, count, key_nr, key_description) values ($1, $2, $3, $4, $5, $6)', [
      companyId,
      rows[0].id,
      l.keyId,
      l.count,
      k.keyNr,
      k.description,
    ]);
  }
  return { id: rows[0].id, receiptNr: nr, warnings };
}

/**
 * Registrerar återlämnade och borttappade exemplar. Ett borttappat exemplar
 * dras av från nyckelns antal, eftersom det inte längre finns.
 */
export async function registerReturn(client: PoolClient, companyId: string, receiptId: string, d: z.output<typeof returnSchema>) {
  await client.query(`select pg_advisory_xact_lock(hashtext('key_receipt:' || $1))`, [companyId]);
  const r = await client.query('select handed_out_on::text as "handedOutOn", voided_at from key_receipt where id = $1 and company_id = $2', [receiptId, companyId]);
  if (!r.rowCount) throw new NotFoundException('Kvittensen finns inte i valt bolag');
  if (r.rows[0].voided_at) throw new ConflictException('Kvittensen är makulerad');
  if (d.date < r.rows[0].handedOutOn) throw new BadRequestException('Datumet kan inte vara före utlämningen');
  const detail = await receiptDetail(client, receiptId);
  type Line = { id: string; keyId: string; keyNr: string; outCount: number };
  const lines = new Map<string, Line>((detail.lines as Line[]).map((l) => [l.id, l]));
  let any = 0;
  for (const x of d.lines) {
    const l = lines.get(x.lineId);
    if (!l) throw new BadRequestException('Raden hör inte till kvittensen');
    if (x.returned + x.lost > l.outCount) throw new BadRequestException(`${l.keyNr}: bara ${l.outCount} exemplar är kvar ute`);
    for (const [kind, count] of [['returned', x.returned], ['lost', x.lost]] as const) {
      if (!count) continue;
      any += count;
      await client.query('insert into key_return (company_id, line_id, kind, count, occurred_on, note) values ($1, $2, $3, $4, $5, $6)', [
        companyId,
        l.id,
        kind,
        count,
        d.date,
        d.note,
      ]);
    }
    if (x.lost) await client.query('update key_item set total_count = greatest(total_count - $2, 0) where id = $1', [l.keyId, x.lost]);
  }
  if (!any) throw new BadRequestException('Ange hur många som lämnats tillbaka eller tappats bort');
}
