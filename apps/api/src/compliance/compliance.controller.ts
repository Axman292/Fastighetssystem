import {
  BadRequestException,
  Body,
  Controller,
  ConflictException,
  Delete,
  Get,
  HttpCode,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
  Res,
  UploadedFiles,
  UseInterceptors,
} from '@nestjs/common';
import { FilesInterceptor } from '@nestjs/platform-express';
import { createHash } from 'node:crypto';
import type { Response } from 'express';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { isoDate, today } from '../common/money';
import { parse } from '../common/validation';
import { withContext } from '../db/db';
import { Ctx, dbContext, RequestContext, requireCompany } from '../auth/request-context';
import { registerDashboardExtra } from '../dashboard/extras';
import {
  activeAlerts,
  addDays,
  calendarEvents,
  itemStatus,
  ItemStatus,
  nextDueAfter,
  PERMISSION,
  recipients,
  sendDigest,
  STATUS_LABEL,
  toIcs,
} from './compliance';
import { CATEGORY, CATEGORY_LABEL, KIND, KIND_LABEL, TEMPLATE_BY_KEY, TEMPLATES } from './templates';
import { contentMatchesType } from '../common/file-check';

// Kortet "Myndighetskrav" på startsidan, när det finns krav registrerade
registerDashboardExtra(async (client) => {
  const items = (
    await client.query(
      `select i.active, i.next_due::text as "nextDue", i.last_done::text as "lastDone", i.lead_days as "leadDays", i.interval_months as "intervalMonths"
       from compliance_item i join property p on p.id = i.property_id where i.active and p.sold_date is null`,
    )
  ).rows;
  if (!items.length) return null;
  const now = today();
  const st = items.map((i) => itemStatus(i, now));
  const late = st.filter((s) => s === 'overdue').length;
  const soon = items.filter((i) => i.nextDue && i.nextDue >= now && i.nextDue <= addDays(now, 30)).length;
  const remarks = (
    await client.query(`select count(*)::int as n from compliance_inspection where result <> 'approved' and remedied_at is null and voided_at is null`)
  ).rows[0].n as number;
  const sub = [late ? `${late} försenade` : null, soon ? `${soon} inom 30 dagar` : null, remarks ? `${remarks} anmärkningar` : null].filter(Boolean).join(', ');
  return {
    key: 'compliance',
    label: 'Myndighetskrav att göra',
    value: String(late + soon),
    sub: sub || 'allt är i ordning',
    href: '/myndighetskrav',
    tone: late ? 'bad' : soon || remarks ? 'warn' : 'neutral',
  };
});

const optText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullable()
    .optional()
    .transform((v) => (v ? v : null));
const optUuid = z
  .string()
  .uuid()
  .nullable()
  .optional()
  .or(z.literal('').transform(() => null))
  .transform((v) => v ?? null);
const optDate = isoDate
  .nullable()
  .optional()
  .or(z.literal('').transform(() => null))
  .transform((v) => v ?? null);

const checklistSchema = z.array(z.string().trim().min(1).max(300)).max(50);

const itemSchema = z.object({
  propertyId: z.string().uuid('Välj fastighet'),
  buildingId: optUuid,
  templateKey: z.string().max(40).nullable().optional(),
  name: z.string().trim().min(1, 'Ange vad som ska kontrolleras').max(200),
  category: z.enum(CATEGORY).default('other'),
  kind: z.enum(KIND).default('external'),
  description: optText(5000),
  intervalMonths: z.number().int().min(1, 'Minst 1 månad').max(240, 'Högst 20 år').nullable().optional(),
  leadDays: z.number().int().min(1).max(730).optional(),
  nextDue: optDate,
  lastDone: optDate,
  responsibleUserId: optUuid,
  supplierId: optUuid,
  checklist: checklistSchema.default([]),
  active: z.boolean().default(true),
  notes: optText(5000),
});

const checkResult = z.object({
  text: z.string().trim().min(1).max(300),
  status: z.enum(['ok', 'remark', 'na']),
  note: optText(1000),
});

const inspectionSchema = z.object({
  performedDate: isoDate,
  performedBy: optText(200),
  supplierId: optUuid,
  result: z.enum(['approved', 'remarks', 'failed']),
  summary: optText(5000),
  checklist: z.array(checkResult).max(50).default([]),
  remedyDue: optDate,
  /** Nästa datum. Utelämnat räknas det fram ur intervallet; null = inget nytt datum. */
  nextDue: isoDate.nullable().optional(),
  sign: z.boolean().default(true),
});

const standardSchema = z.object({
  propertyIds: z.array(z.string().uuid()).min(1, 'Välj minst en fastighet').max(500),
  templateKeys: z.array(z.string().max(40)).min(1, 'Välj minst en kontroll').max(50),
  responsibleUserId: optUuid,
});

const settingsSchema = z.object({
  defaultLeadDays: z.number().int().min(1).max(730),
  digestEnabled: z.boolean(),
  digestFrequency: z.enum(['daily', 'weekly']),
  digestWeekday: z.number().int().min(1).max(7),
  recipientIds: z.array(z.string().uuid()).max(200),
});

const rangeSchema = z.object({ from: isoDate, to: isoDate });

const DOC_TYPES = /^(application\/pdf|image\/(png|jpeg|webp|heic|heif|gif)|text\/plain|application\/(msword|vnd\.openxmlformats-officedocument\.(wordprocessingml\.document|spreadsheetml\.sheet)|vnd\.ms-excel))$/;
const MAX_DOCS = 10;
const MAX_DOC_BYTES = 20 * 1024 * 1024;

const ITEM_COLUMNS = `
  i.id, i.company_id as "companyId", c.name as "companyName", i.property_id as "propertyId", p.name as "propertyName",
  p.designation as "propertyDesignation", i.building_id as "buildingId", b.name as "buildingName", i.template_key as "templateKey",
  i.name, i.category, i.kind, i.description, i.interval_months as "intervalMonths", i.lead_days as "leadDays",
  i.next_due::text as "nextDue", i.last_done::text as "lastDone", i.responsible_user_id as "responsibleUserId", u.name as "responsibleName",
  i.supplier_id as "supplierId", s.name as "supplierName", i.checklist, i.active, i.notes, i.created_at as "createdAt", i.updated_at as "updatedAt",
  (select count(*)::int from compliance_inspection x where x.item_id = i.id and x.result <> 'approved' and x.remedied_at is null and x.voided_at is null) as "openRemarks",
  (select x.result from compliance_inspection x where x.item_id = i.id and x.voided_at is null order by x.performed_date desc, x.created_at desc limit 1) as "lastResult"`;
const ITEM_FROM = `
  from compliance_item i
  join property p on p.id = i.property_id
  join company c on c.id = i.company_id
  left join building b on b.id = i.building_id
  left join app_user u on u.id = i.responsible_user_id
  left join supplier s on s.id = i.supplier_id`;

interface ItemOut {
  id: string;
  companyId: string;
  active: boolean;
  nextDue: string | null;
  lastDone: string | null;
  leadDays: number;
  intervalMonths: number | null;
  status?: ItemStatus;
  statusLabel?: string;
  [k: string]: unknown;
}

function withStatus<T extends ItemOut>(r: T, now = today()): T {
  const status = itemStatus(r, now);
  return { ...r, status, statusLabel: STATUS_LABEL[status], categoryLabel: CATEGORY_LABEL[r.category as keyof typeof CATEGORY_LABEL] ?? r.category, kindLabel: KIND_LABEL[r.kind as keyof typeof KIND_LABEL] };
}

async function loadItem(client: PoolClient, id: string) {
  const row = (await client.query(`select ${ITEM_COLUMNS} ${ITEM_FROM} where i.id = $1`, [id])).rows[0] as ItemOut | undefined;
  if (!row) throw new NotFoundException('Kravet finns inte');
  const inspections = (
    await client.query(
      `select x.id, x.performed_date::text as "performedDate", x.performed_by as "performedBy", x.supplier_id as "supplierId", s.name as "supplierName",
              x.result, x.summary, x.checklist, x.remedy_due::text as "remedyDue", x.remedied_at::text as "remediedAt", x.remedied_note as "remediedNote",
              x.next_due::text as "nextDue", x.signed_at as "signedAt", su.name as "signedByName", x.created_at as "createdAt", cu.name as "createdByName",
              x.voided_at as "voidedAt", x.void_reason as "voidReason", vu.name as "voidedByName"
       from compliance_inspection x
       left join supplier s on s.id = x.supplier_id
       left join app_user su on su.id = x.signed_by
       left join app_user cu on cu.id = x.created_by
       left join app_user vu on vu.id = x.voided_by
       where x.item_id = $1
       order by x.performed_date desc, x.created_at desc`,
      [id],
    )
  ).rows;
  const docs = (
    await client.query(
      `select d.id, d.file_name as "fileName", d.mime_type as "mimeType", d.size_bytes::int as "sizeBytes", d.description,
              case when d.entity_type = 'compliance_inspection' then d.entity_id end as "inspectionId", d.created_at as "createdAt", u.name as "createdByName"
       from document d left join app_user u on u.id = d.created_by
       where (d.entity_type = 'compliance_item' and d.entity_id = $1)
          or (d.entity_type = 'compliance_inspection' and d.entity_id in (select x.id from compliance_inspection x where x.item_id = $1))
       order by d.created_at desc`,
      [id],
    )
  ).rows;
  return { ...withStatus(row), inspections, documents: docs };
}

/** Kontrollerar att fastighet, byggnad, ansvarig och leverantör hör till bolaget. */
async function checkRefs(
  client: PoolClient,
  companyId: string,
  v: { propertyId?: string; buildingId?: string | null; responsibleUserId?: string | null; supplierId?: string | null },
) {
  if (v.propertyId) {
    const p = await client.query('select 1 from property where id = $1 and company_id = $2', [v.propertyId, companyId]);
    if (!p.rowCount) throw new BadRequestException('Fastigheten finns inte i valt bolag');
  }
  if (v.buildingId) {
    const b = await client.query('select 1 from building where id = $1 and property_id = $2', [v.buildingId, v.propertyId]);
    if (!b.rowCount) throw new BadRequestException('Byggnaden hör inte till fastigheten');
  }
  if (v.responsibleUserId) {
    const u = await client.query(
      `select 1 from app_user u where u.id = $1 and u.active and (u.is_group_admin or exists (
         select 1 from membership m where m.user_id = u.id and m.company_id = $2 and (m.valid_until is null or m.valid_until >= current_date)))`,
      [v.responsibleUserId, companyId],
    );
    if (!u.rowCount) throw new BadRequestException('Den ansvariga har inte tillgång till bolaget');
  }
  if (v.supplierId) {
    const s = await client.query('select 1 from supplier where id = $1 and company_id = $2', [v.supplierId, companyId]);
    if (!s.rowCount) throw new BadRequestException('Leverantören finns inte i valt bolag');
  }
}

/**
 * Kravets senaste och nästa datum från de kontroller som gäller (inte makulerade).
 * Utan kontroller: tillbaka till kravets ursprungliga datum. Är det okänt (kontroller
 * registrerade före migrering 0037) blir kravet förfallet i dag, hellre än "ok".
 */
async function recomputeDates(client: PoolClient, itemId: string, item: { intervalMonths: number | null; initialNextDue: string | null }) {
  const prev = (
    await client.query(
      `select performed_date::text as performed, next_due::text as "nextDue" from compliance_inspection where item_id = $1 and voided_at is null
       order by performed_date desc, created_at desc limit 1`,
      [itemId],
    )
  ).rows[0];
  await client.query('update compliance_item set last_done = $2, next_due = $3 where id = $1', [
    itemId,
    prev?.performed ?? null,
    prev ? (prev.nextDue ?? nextDueAfter(prev.performed, item.intervalMonths)) : (item.initialNextDue ?? today()),
  ]);
}

async function ownItem(client: PoolClient, id: string, companyId: string, lock = false) {
  // Med lock låses kravet till transaktionens slut, så att två samtidiga kontroller inte
  // läser samma senaste datum och skriver över varandra (SECURITY_REVIEW 21).
  const r = (
    await client.query(
      `select id, interval_months as "intervalMonths", last_done::text as "lastDone", next_due::text as "nextDue",
              initial_next_due::text as "initialNextDue", checklist, name
       from compliance_item where id = $1 and company_id = $2${lock ? ' for update' : ''}`,
      [id, companyId],
    )
  ).rows[0] as
    | { id: string; intervalMonths: number | null; lastDone: string | null; nextDue: string | null; initialNextDue: string | null; checklist: string[]; name: string }
    | undefined;
  if (!r) throw new NotFoundException('Kravet finns inte i valt bolag');
  return r;
}

@Controller('compliance')
export class ComplianceController {
  @Get('templates')
  templates() {
    return TEMPLATES.map((t) => ({ ...t, categoryLabel: CATEGORY_LABEL[t.category], kindLabel: KIND_LABEL[t.kind] }));
  }

  /** Val för formulären i valt bolag. */
  @Get('options')
  options(@Ctx() ctx: RequestContext) {
    return withContext(dbContext(ctx), async (_db, client) => {
      const companyId = ctx.activeCompanyId;
      return {
        properties: (await client.query(`select id, name, designation from property where sold_date is null order by name`)).rows,
        buildings: (await client.query(`select id, property_id as "propertyId", name from building order by name`)).rows,
        users: companyId
          ? (
              await client.query(
                `select u.id, u.name, u.email from app_user u
                 where u.active and (u.is_group_admin or exists (
                   select 1 from membership m where m.user_id = u.id and m.company_id = $1 and (m.valid_until is null or m.valid_until >= current_date)))
                 order by u.name`,
                [companyId],
              )
            ).rows
          : [],
        suppliers: (await client.query(`select id, name from supplier where active order by name`)).rows,
        categories: CATEGORY.map((c) => ({ value: c, label: CATEGORY_LABEL[c] })),
        kinds: KIND.map((k) => ({ value: k, label: KIND_LABEL[k] })),
        templates: TEMPLATES.map((t) => ({ ...t, categoryLabel: CATEGORY_LABEL[t.category] })),
      };
    });
  }

  /** Alla krav, med status. Filtrera på fastighet, kategori, status eller text. */
  @Get('items')
  list(
    @Ctx() ctx: RequestContext,
    @Query('propertyId') propertyId?: string,
    @Query('category') category?: string,
    @Query('status') status?: string,
    @Query('q') q?: string,
  ) {
    const uuid = propertyId && /^[0-9a-f-]{36}$/i.test(propertyId) ? propertyId : null;
    return withContext(dbContext(ctx), async (_db, client) => {
      const rows = (
        await client.query(
          `select ${ITEM_COLUMNS} ${ITEM_FROM}
           where ($1::uuid is null or i.property_id = $1)
             and ($2::text = '' or i.category = $2)
             and ($3::text = '' or i.name ilike '%' || $3 || '%' or p.name ilike '%' || $3 || '%' or p.designation ilike '%' || $3 || '%')
           order by i.next_due nulls first, p.name, i.name
           limit 2000`,
          [uuid, (CATEGORY as readonly string[]).includes(category ?? '') ? category : '', (q ?? '').trim().slice(0, 100)],
        )
      ).rows as ItemOut[];
      const now = today();
      const out = rows.map((r) => withStatus(r, now));
      if (!status || status === 'all') return out;
      if (status === 'attention') return out.filter((r) => ['overdue', 'due', 'no_date'].includes(r.status!) || (r.openRemarks as number) > 0);
      if (status === 'remarks') return out.filter((r) => (r.openRemarks as number) > 0);
      return out.filter((r) => r.status === status);
    });
  }

  /** Nyckeltal för översikten. */
  @Get('summary')
  summary(@Ctx() ctx: RequestContext) {
    return withContext(dbContext(ctx), async (_db, client) => {
      const now = today();
      const items = (
        await client.query(
          `select i.active, i.next_due::text as "nextDue", i.last_done::text as "lastDone", i.lead_days as "leadDays", i.interval_months as "intervalMonths"
           from compliance_item i join property p on p.id = i.property_id where p.sold_date is null`,
        )
      ).rows;
      const st = items.map((i) => itemStatus(i, now));
      const count = (s: ItemStatus) => st.filter((x) => x === s).length;
      const r = (
        await client.query(
          `select (select count(*)::int from compliance_inspection where result <> 'approved' and remedied_at is null and voided_at is null) as remarks,
                  (select count(*)::int from property p where p.sold_date is null
                     and not exists (select 1 from compliance_item i where i.property_id = p.id and i.active)) as "propertiesWithout",
                  (select count(*)::int from property p where p.sold_date is null) as properties,
                  (select count(*)::int from compliance_inspection where performed_date >= current_date - 365 and voided_at is null) as "doneLastYear"`,
        )
      ).rows[0];
      return {
        total: st.filter((s) => s !== 'inactive').length,
        overdue: count('overdue'),
        due: count('due'),
        noDate: count('no_date'),
        ok: count('ok') + count('done'),
        within30: items.filter((i) => i.active && i.nextDue && i.nextDue >= now && i.nextDue <= addDays(now, 30)).length,
        ...r,
      };
    });
  }

  /** Det som ska hanteras nu. */
  @Get('alerts')
  alerts(@Ctx() ctx: RequestContext, @Query('propertyId') propertyId?: string) {
    const uuid = propertyId && /^[0-9a-f-]{36}$/i.test(propertyId) ? propertyId : undefined;
    return withContext(dbContext(ctx), (_db, client) => activeAlerts(client, { propertyId: uuid }));
  }

  @Get('calendar')
  calendar(@Ctx() ctx: RequestContext, @Query() query: unknown) {
    const { from, to } = parse(rangeSchema, query);
    if (to < from) throw new BadRequestException('Slutdatum före startdatum');
    if (to > addDays(from, 800)) throw new BadRequestException('Välj högst två år åt gången');
    return withContext(dbContext(ctx), (_db, client) => calendarEvents(client, from, to));
  }

  /** Kalenderfil med datumen de kommande två åren. */
  @Get('calendar.ics')
  async ics(@Ctx() ctx: RequestContext, @Res() res: Response) {
    const now = today();
    const items = await withContext(dbContext(ctx), (_db, client) => calendarEvents(client, addDays(now, -90), addDays(now, 730)));
    res.setHeader('Content-Type', 'text/calendar; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="myndighetskrav.ics"');
    res.send(toIcs(items, process.env.PUBLIC_URL?.replace(/\/+$/, '') ?? ''));
  }

  // -------------------------------------------------------------------
  // Inställningar (deklareras före :id-routerna)
  // -------------------------------------------------------------------

  @Get('settings')
  settings(@Ctx() ctx: RequestContext) {
    if (!ctx.activeCompanyId) throw new BadRequestException('Välj ett bolag för att se inställningarna');
    const companyId = ctx.activeCompanyId;
    return withContext(dbContext(ctx), async (_db, client) => {
      const { rows } = await client.query(
        `select default_lead_days as "defaultLeadDays", digest_enabled as "digestEnabled", digest_frequency as "digestFrequency",
                digest_weekday as "digestWeekday", last_digest_at as "lastDigestAt", last_digest_note as "lastDigestNote"
         from compliance_setting where company_id = $1`,
        [companyId],
      );
      const users = (
        await client.query(
          `select u.id, u.name, u.email, exists (select 1 from compliance_alert_recipient r where r.company_id = $1 and r.user_id = u.id) as selected
           from app_user u
           where u.active and (u.is_group_admin or exists (select 1 from membership m where m.user_id = u.id and m.company_id = $1
                   and (m.valid_until is null or m.valid_until >= current_date)))
           order by u.name`,
          [companyId],
        )
      ).rows;
      return {
        ...(rows[0] ?? { defaultLeadDays: 60, digestEnabled: false, digestFrequency: 'weekly', digestWeekday: 1, lastDigestAt: null, lastDigestNote: null }),
        users,
      };
    });
  }

  @Put('settings')
  async saveSettings(@Ctx() ctx: RequestContext, @Body() body: unknown) {
    const companyId = requireCompany(ctx, PERMISSION);
    const s = parse(settingsSchema, body);
    await withContext(dbContext(ctx), async (_db, client) => {
      await client.query(
        `insert into compliance_setting (company_id, default_lead_days, digest_enabled, digest_frequency, digest_weekday)
         values ($1, $2, $3, $4, $5)
         on conflict (company_id) do update set default_lead_days = excluded.default_lead_days, digest_enabled = excluded.digest_enabled,
           digest_frequency = excluded.digest_frequency, digest_weekday = excluded.digest_weekday`,
        [companyId, s.defaultLeadDays, s.digestEnabled, s.digestFrequency, s.digestWeekday],
      );
      const members = (
        await client.query(
          `select u.id from app_user u where u.id = any($2) and u.active
             and (u.is_group_admin or exists (select 1 from membership m where m.user_id = u.id and m.company_id = $1))`,
          [companyId, s.recipientIds],
        )
      ).rows.map((r) => r.id as string);
      if (members.length !== new Set(s.recipientIds).size) throw new BadRequestException('En mottagare har inte tillgång till bolaget');
      await client.query('delete from compliance_alert_recipient where company_id = $1 and not (user_id = any($2))', [companyId, members]);
      await client.query(`insert into compliance_alert_recipient (company_id, user_id) select $1, unnest($2::uuid[]) on conflict do nothing`, [companyId, members]);
    });
    return this.settings(ctx);
  }

  @Post('digest/send')
  sendNow(@Ctx() ctx: RequestContext, @Body() body: unknown) {
    const companyId = requireCompany(ctx, PERMISSION);
    const { toMe } = parse(z.object({ toMe: z.boolean().default(false) }), body ?? {});
    return withContext(dbContext(ctx), async (_db, client) => {
      if (!toMe && !(await recipients(client, [companyId])).length) throw new BadRequestException('Välj minst en mottagare och spara först');
      return sendDigest(client, [companyId], toMe ? { userId: ctx.userId, name: ctx.name, email: ctx.email, companyIds: [companyId] } : undefined);
    });
  }

  // -------------------------------------------------------------------
  // Krav
  // -------------------------------------------------------------------

  /** Lägger till kontroller från mallarna på en eller flera fastigheter. Det som redan finns hoppas över. */
  @Post('standard')
  standard(@Ctx() ctx: RequestContext, @Body() body: unknown) {
    const companyId = requireCompany(ctx, PERMISSION);
    const v = parse(standardSchema, body);
    const templates = v.templateKeys.map((k) => {
      const t = TEMPLATE_BY_KEY.get(k);
      if (!t) throw new BadRequestException(`Okänd mall: ${k}`);
      return t;
    });
    return withContext(dbContext(ctx), async (_db, client) => {
      await checkRefs(client, companyId, { responsibleUserId: v.responsibleUserId });
      const props = (
        await client.query(
          `select p.id, t.ovk_date::text as ovk_date, t.energy_declaration_date::text as energy_declaration_date
           from property p left join property_technical t on t.property_id = p.id
           where p.id = any($1) and p.company_id = $2`,
          [v.propertyIds, companyId],
        )
      ).rows as { id: string; ovk_date: string | null; energy_declaration_date: string | null }[];
      if (props.length !== new Set(v.propertyIds).size) throw new BadRequestException('En fastighet finns inte i valt bolag');
      let created = 0;
      let skipped = 0;
      for (const p of props) {
        for (const t of templates) {
          const lastDone = t.lastDoneFrom ? p[t.lastDoneFrom] : null;
          const r = await client.query(
            `insert into compliance_item (company_id, property_id, template_key, name, category, kind, description, interval_months, lead_days,
                                          last_done, next_due, responsible_user_id, checklist)
             values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
             on conflict do nothing`,
            [
              companyId,
              p.id,
              t.key,
              t.name,
              t.category,
              t.kind,
              t.description,
              t.intervalMonths,
              t.leadDays,
              lastDone,
              lastDone ? nextDueAfter(lastDone, t.intervalMonths) : null,
              v.responsibleUserId,
              JSON.stringify(t.checklist),
            ],
          );
          if (r.rowCount) created++;
          else skipped++;
        }
      }
      return { created, skipped };
    });
  }

  @Post('items')
  create(@Ctx() ctx: RequestContext, @Body() body: unknown) {
    const companyId = requireCompany(ctx, PERMISSION);
    const v = parse(itemSchema, body);
    if (v.templateKey && !TEMPLATE_BY_KEY.has(v.templateKey)) throw new BadRequestException('Okänd mall');
    return withContext(dbContext(ctx), async (_db, client) => {
      await checkRefs(client, companyId, v);
      const lead = v.leadDays ?? (await client.query('select default_lead_days from compliance_setting where company_id = $1', [companyId])).rows[0]?.default_lead_days ?? 60;
      const nextDue = v.nextDue ?? (v.lastDone ? nextDueAfter(v.lastDone, v.intervalMonths ?? null) : null);
      const r = await client.query(
        `insert into compliance_item (company_id, property_id, building_id, template_key, name, category, kind, description, interval_months, lead_days,
                                      next_due, last_done, responsible_user_id, supplier_id, checklist, active, notes)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17)
         on conflict do nothing returning id`,
        [
          companyId,
          v.propertyId,
          v.buildingId,
          v.templateKey ?? null,
          v.name,
          v.category,
          v.kind,
          v.description,
          v.intervalMonths ?? null,
          lead,
          nextDue,
          v.lastDone,
          v.responsibleUserId,
          v.supplierId,
          JSON.stringify(v.checklist),
          v.active,
          v.notes,
        ],
      );
      if (!r.rowCount) throw new BadRequestException('Fastigheten har redan den här kontrollen från mallen');
      return loadItem(client, r.rows[0].id);
    });
  }

  @Get('items/:id')
  get(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string) {
    return withContext(dbContext(ctx, ctx.access.map((a) => a.companyId)), (_db, client) => loadItem(client, id));
  }

  @Put('items/:id')
  update(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const companyId = requireCompany(ctx, PERMISSION);
    const v = parse(itemSchema.omit({ templateKey: true }), body);
    return withContext(dbContext(ctx), async (_db, client) => {
      await ownItem(client, id, companyId);
      await checkRefs(client, companyId, v);
      await client.query(
        `update compliance_item set property_id = $2, building_id = $3, name = $4, category = $5, kind = $6, description = $7, interval_months = $8,
           lead_days = coalesce($9, lead_days), next_due = $10, last_done = $11, responsible_user_id = $12, supplier_id = $13, checklist = $14,
           active = $15, notes = $16
         where id = $1`,
        [
          id,
          v.propertyId,
          v.buildingId,
          v.name,
          v.category,
          v.kind,
          v.description,
          v.intervalMonths ?? null,
          v.leadDays ?? null,
          v.nextDue,
          v.lastDone,
          v.responsibleUserId,
          v.supplierId,
          JSON.stringify(v.checklist),
          v.active,
          v.notes,
        ],
      );
      return loadItem(client, id);
    });
  }

  /** Tar bort ett krav. Har det utförda kontroller måste det göras inaktivt i stället, så att historiken finns kvar. */
  @Delete('items/:id')
  @HttpCode(204)
  async remove(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string) {
    const companyId = requireCompany(ctx, PERMISSION);
    await withContext(dbContext(ctx), async (_db, client) => {
      await ownItem(client, id, companyId);
      const n = (await client.query('select count(*)::int as n from compliance_inspection where item_id = $1', [id])).rows[0].n;
      if (n) throw new BadRequestException('Kravet har utförda kontroller. Gör det inaktivt i stället, så finns historiken kvar.');
      await client.query('delete from compliance_item where id = $1', [id]);
    });
  }

  // -------------------------------------------------------------------
  // Utförda kontroller
  // -------------------------------------------------------------------

  /**
   * Registrerar en utförd kontroll. Är den den senaste flyttas kravets nästa
   * datum fram (utfört datum plus intervallet, eller det datum som angetts).
   */
  @Post('items/:id/inspections')
  addInspection(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const companyId = requireCompany(ctx, PERMISSION);
    const v = parse(inspectionSchema, body);
    if (v.performedDate > today()) throw new BadRequestException('Datumet för kontrollen kan inte vara i framtiden');
    return withContext(dbContext(ctx), async (_db, client) => {
      const item = await ownItem(client, id, companyId, true);
      await checkRefs(client, companyId, { supplierId: v.supplierId });
      const remedyDue = v.result === 'approved' ? null : (v.remedyDue ?? addDays(v.performedDate, 30));
      if (remedyDue && remedyDue < v.performedDate) throw new BadRequestException('Åtgärdsdatumet kan inte vara före kontrollen');
      const latest = !item.lastDone || v.performedDate >= item.lastDone;
      const nextDue = v.nextDue === undefined ? nextDueAfter(v.performedDate, item.intervalMonths) : v.nextDue;
      if (nextDue && nextDue <= v.performedDate) throw new BadRequestException('Nästa datum måste vara efter kontrollen');
      const r = await client.query(
        `insert into compliance_inspection (company_id, item_id, performed_date, performed_by, supplier_id, result, summary, checklist, remedy_due,
                                            next_due, signed_by, signed_at)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, case when $12 then now() end) returning id`,
        [
          companyId,
          id,
          v.performedDate,
          v.performedBy,
          v.supplierId,
          v.result,
          v.summary,
          JSON.stringify(v.checklist),
          remedyDue,
          latest ? nextDue : null,
          v.sign ? ctx.userId : null,
          v.sign,
        ],
      );
      if (latest) {
        await client.query('update compliance_item set last_done = $2, next_due = $3 where id = $1', [id, v.performedDate, nextDue]);
      }
      return { inspectionId: r.rows[0].id, ...(await loadItem(client, id)) };
    });
  }

  /** Markerar anmärkningarna som åtgärdade, eller ångrar det (remediedAt null). */
  @Post('inspections/:id/remedied')
  remedied(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const companyId = requireCompany(ctx, PERMISSION);
    const v = parse(z.object({ remediedAt: isoDate.nullable(), note: optText(2000) }), body);
    if (v.remediedAt && v.remediedAt > today()) throw new BadRequestException('Datumet kan inte vara i framtiden');
    return withContext(dbContext(ctx), async (_db, client) => {
      const x = (
        await client.query('select item_id, result, performed_date::text as performed, voided_at from compliance_inspection where id = $1 and company_id = $2', [id, companyId])
      ).rows[0];
      if (!x) throw new NotFoundException('Kontrollen finns inte i valt bolag');
      if (x.voided_at) throw new BadRequestException('Kontrollen är makulerad');
      if (x.result === 'approved') throw new BadRequestException('Kontrollen har inga anmärkningar');
      if (v.remediedAt && v.remediedAt < x.performed) throw new BadRequestException('Åtgärdat kan inte vara före kontrollen');
      await client.query('update compliance_inspection set remedied_at = $2, remedied_note = $3 where id = $1', [id, v.remediedAt, v.remediedAt ? v.note : null]);
      return loadItem(client, x.item_id);
    });
  }

  /**
   * Tar bort en felregistrerad kontroll som inte är underskriven. En underskriven kontroll kan
   * inte tas bort, bara makuleras (SECURITY_REVIEW 26). Kravets datum räknas om från de
   * kontroller som finns kvar.
   */
  @Delete('inspections/:id')
  removeInspection(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string) {
    const companyId = requireCompany(ctx, PERMISSION);
    return withContext(dbContext(ctx), async (_db, client) => {
      const x = (await client.query('select item_id, signed_at from compliance_inspection where id = $1 and company_id = $2', [id, companyId])).rows[0];
      if (!x) throw new NotFoundException('Kontrollen finns inte i valt bolag');
      if (x.signed_at) throw new ConflictException('Kontrollen är underskriven och kan inte tas bort. Makulera den i stället, så finns den kvar i historiken.');
      const item = await ownItem(client, x.item_id, companyId, true);
      await client.query('delete from compliance_inspection where id = $1', [id]);
      await recomputeDates(client, x.item_id, item);
      return loadItem(client, x.item_id);
    });
  }

  /**
   * Makulerar en kontroll med en orsak. Den finns kvar i historiken men räknas inte längre:
   * kravets datum räknas om från övriga kontroller och dess anmärkningar bevakas inte.
   */
  @Post('inspections/:id/void')
  voidInspection(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const companyId = requireCompany(ctx, PERMISSION);
    const v = parse(z.object({ reason: z.string().trim().min(3, 'Skriv varför kontrollen makuleras').max(500) }), body);
    return withContext(dbContext(ctx), async (_db, client) => {
      const x = (await client.query('select item_id, voided_at from compliance_inspection where id = $1 and company_id = $2', [id, companyId])).rows[0];
      if (!x) throw new NotFoundException('Kontrollen finns inte i valt bolag');
      if (x.voided_at) throw new ConflictException('Kontrollen är redan makulerad');
      const item = await ownItem(client, x.item_id, companyId, true);
      await client.query('update compliance_inspection set voided_at = now(), voided_by = $2, void_reason = $3 where id = $1', [id, ctx.userId, v.reason]);
      await recomputeDates(client, x.item_id, item);
      return loadItem(client, x.item_id);
    });
  }

  // -------------------------------------------------------------------
  // Dokument: protokoll, intyg, mätrapporter
  // -------------------------------------------------------------------

  @Post('items/:id/documents')
  @UseInterceptors(FilesInterceptor('files', MAX_DOCS, { limits: { fileSize: MAX_DOC_BYTES } }))
  addDocuments(
    @Ctx() ctx: RequestContext,
    @Param('id', ParseUUIDPipe) id: string,
    @UploadedFiles() files: Express.Multer.File[] = [],
    @Body() body: { inspectionId?: string; description?: string },
  ) {
    const companyId = requireCompany(ctx, PERMISSION);
    if (!files.length) throw new BadRequestException('Välj en eller flera filer');
    const inspectionId = body?.inspectionId && /^[0-9a-f-]{36}$/i.test(body.inspectionId) ? body.inspectionId : null;
    const description = typeof body?.description === 'string' ? body.description.trim().slice(0, 500) || null : null;
    return withContext(dbContext(ctx), async (_db, client) => {
      await ownItem(client, id, companyId);
      if (inspectionId) {
        const x = await client.query('select 1 from compliance_inspection where id = $1 and item_id = $2', [inspectionId, id]);
        if (!x.rowCount) throw new BadRequestException('Kontrollen hör inte till kravet');
      }
      let n = 0;
      for (const f of files) {
        const mime = f.mimetype || 'application/octet-stream';
        // Innehållet måste stämma med filtypen, inte bara filnamnet (SECURITY_REVIEW 28)
        if (!f.buffer?.length || !DOC_TYPES.test(mime) || !contentMatchesType(mime, f.buffer)) continue;
        const doc = (
          await client.query(
            `insert into document (company_id, kind, file_name, mime_type, sha256, size_bytes, entity_type, entity_id, description)
             values ($1, 'compliance', $2, $3, $4, $5, $6, $7, $8) returning id`,
            [
              companyId,
              (f.originalname || 'dokument.pdf').slice(0, 200),
              mime,
              createHash('sha256').update(f.buffer).digest('hex'),
              f.size,
              inspectionId ? 'compliance_inspection' : 'compliance_item',
              inspectionId ?? id,
              description,
            ],
          )
        ).rows[0];
        await client.query('insert into document_content (id, company_id, content) values ($1, $2, $3)', [doc.id, companyId, f.buffer]);
        n++;
      }
      if (!n) throw new BadRequestException('Filerna måste vara PDF, bild, Word, Excel eller text');
      return loadItem(client, id);
    });
  }

  @Get('items/:id/documents/:docId')
  async document(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string, @Param('docId', ParseUUIDPipe) docId: string, @Res() res: Response) {
    const doc = await withContext(dbContext(ctx, ctx.access.map((a) => a.companyId)), async (_db, client) =>
      (
        await client.query(
          `select d.file_name, d.mime_type, c.content from document d join document_content c on c.id = d.id
           where d.id = $1 and ((d.entity_type = 'compliance_item' and d.entity_id = $2)
              or (d.entity_type = 'compliance_inspection' and d.entity_id in (select x.id from compliance_inspection x where x.item_id = $2)))`,
          [docId, id],
        )
      ).rows[0],
    );
    if (!doc) throw new NotFoundException('Dokumentet finns inte');
    const inline = /^(application\/pdf|image\/)/.test(doc.mime_type);
    res.setHeader('content-type', doc.mime_type);
    res.setHeader('content-disposition', `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(doc.file_name)}`);
    res.setHeader('x-content-type-options', 'nosniff');
    res.send(doc.content);
  }

  @Delete('items/:id/documents/:docId')
  removeDocument(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string, @Param('docId', ParseUUIDPipe) docId: string) {
    const companyId = requireCompany(ctx, PERMISSION);
    return withContext(dbContext(ctx), async (_db, client) => {
      await ownItem(client, id, companyId);
      const signed = await client.query(
        `select 1 from document d join compliance_inspection x on x.id = d.entity_id
         where d.id = $1 and d.entity_type = 'compliance_inspection' and x.signed_at is not null`,
        [docId],
      );
      if (signed.rowCount) throw new ConflictException('Dokumentet hör till en underskriven kontroll och kan inte tas bort.');
      const r = await client.query(
        `delete from document where id = $1 and company_id = $3 and ((entity_type = 'compliance_item' and entity_id = $2)
           or (entity_type = 'compliance_inspection' and entity_id in (select x.id from compliance_inspection x where x.item_id = $2)))`,
        [docId, id, companyId],
      );
      if (!r.rowCount) throw new NotFoundException('Dokumentet finns inte');
      return loadItem(client, id);
    });
  }
}
