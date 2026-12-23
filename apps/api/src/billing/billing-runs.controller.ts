import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  Get,
  HttpCode,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Res,
} from '@nestjs/common';
import type { Response } from 'express';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { isoDate, today } from '../common/money';
import { parse, withoutDefaults } from '../common/validation';
import { afterCommit, DbContext, withContext } from '../db/db';
import { Ctx, dbContext, RequestContext, requireCompany } from '../auth/request-context';
import { generateRun, RunRow } from './billing-run';
import { lastDayOfMonth } from '../contracts/contract-rules';
import { addDays } from '../contracts/contract-rules';
import { INVOICE_LIST_SQL, issueInvoices, loadInvoice } from './invoice-store';
import { sendQueued } from './delivery';
import { planPayments } from '../autogiro/autogiro-store';
import { lockCustomerLedger, releaseOverpayment } from '../payments/payment-store';
import { renderInvoicesPdf } from './invoice-pdf';
import { MAX_RUN_MONTHS, periodLabel, runPeriod } from './billing-rules';

const month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Ange månad som ÅÅÅÅ-MM');
const uuids = z.array(z.string().uuid()).min(1).nullable().optional();

const settings = {
  invoiceDate: isoDate.optional(),
  dueDate: isoDate.nullable().optional(),
  paymentTermsDays: z.number().int().min(0).max(365).nullable().optional(),
  invoiceMode: z.enum(['separate', 'combined']).optional(),
  propertyIds: uuids,
  objectIds: uuids,
  customerIds: uuids,
  note: z.string().trim().max(500).nullable().optional(),
};
const createSchema = z
  .object({
    /** month = vanlig månadskörning enligt avtalens intervall. Övriga: vald period, varje månad aviseras. */
    periodKind: z.enum(['month', 'quarter', 'half_year', 'year', 'custom']).default('month'),
    /** Första månaden (eller en månad i kvartalet, halvåret eller året). */
    periodMonth: month,
    /** Sista månaden, bara för egen period. */
    periodEndMonth: month.nullable().optional(),
    autoSend: z.boolean().default(false),
    ...settings,
  })
  .superRefine((v, c) => {
    if (v.periodKind !== 'custom') return;
    if (!v.periodEndMonth) c.addIssue({ code: z.ZodIssueCode.custom, path: ['periodEndMonth'], message: 'Ange sista månaden' });
    else if (v.periodEndMonth < v.periodMonth) c.addIssue({ code: z.ZodIssueCode.custom, path: ['periodEndMonth'], message: 'Sista månaden är före första' });
    else if (runPeriodMonths(v.periodMonth, v.periodEndMonth) > MAX_RUN_MONTHS)
      c.addIssue({ code: z.ZodIssueCode.custom, path: ['periodEndMonth'], message: `Högst ${MAX_RUN_MONTHS} månader i en körning` });
  });
const updateSchema = withoutDefaults(z.object(settings)).partial();

function runPeriodMonths(a: string, b: string): number {
  const [y1, m1] = a.split('-').map(Number);
  const [y2, m2] = b.split('-').map(Number);
  return (y2 - y1) * 12 + (m2 - m1) + 1;
}

/** Etikett för körningens period: "januari 2027", "kvartal 1 2027" osv. */
function runLabel(r: { periodMonth: string; periodFrom?: string | null; periodTo?: string | null }): string {
  return periodLabel(r.periodFrom && r.periodTo ? { from: r.periodFrom, to: r.periodTo } : { from: r.periodMonth, to: lastDayOfMonth(r.periodMonth) });
}

const RUN_SQL = `
  select r.id, r.company_id as "companyId", co.name as "companyName", r.run_nr as "runNr",
         r.period_month::text as "periodMonth", r.invoice_date::text as "invoiceDate", r.due_date::text as "dueDate",
         r.period_kind as "periodKind", r.period_from::text as "periodFrom", r.period_to::text as "periodTo",
         r.invoice_mode as "invoiceMode", r.payment_terms_days as "paymentTermsDays", r.customer_ids as "customerIds",
         r.auto_send as "autoSend", r.auto_result as "autoResult",
         r.property_ids as "propertyIds", r.object_ids as "objectIds", r.excluded_contract_ids as "excludedContractIds",
         r.status, r.note, r.fingerprint, r.generated_at as "generatedAt", r.issued_at as "issuedAt",
         (select name from app_user u where u.id = r.issued_by) as "issuedByName",
         r.created_at as "createdAt", (select name from app_user u where u.id = r.created_by) as "createdByName",
         coalesce(iv.n, 0)::int as "invoiceCount", coalesce(iv.net, 0)::float as "netOre",
         coalesce(iv.vat, 0)::float as "vatOre", coalesce(iv.total, 0)::float as "totalOre",
         (select count(*) from billing_run_issue x where x.billing_run_id = r.id and x.severity = 'blocking')::int as "blockingCount",
         (select count(*) from billing_run_issue x where x.billing_run_id = r.id and x.severity = 'warning')::int as "warningCount",
         coalesce(dv.queued, 0)::int as "queuedCount", coalesce(dv.queued_post, 0)::int as "queuedPostCount",
         coalesce(dv.sent, 0)::int as "sentCount", coalesce(dv.failed, 0)::int as "failedCount"
  from billing_run r join company co on co.id = r.company_id
  -- Summor och utskick räknas en gång per körning. Tidigare en delfråga per kolumn, som med
  -- radsäkerheten blev en genomsökning av alla utskick per körning (Avisering tog 1,4 s, QA 2026-12).
  left join (
    select i.billing_run_id, count(*) as n, sum(i.net_ore) as net, sum(i.vat_ore) as vat, sum(i.total_ore) as total
    from invoice i where i.billing_run_id is not null group by i.billing_run_id
  ) iv on iv.billing_run_id = r.id
  left join (
    select i.billing_run_id,
           count(*) filter (where d.status = 'queued') as queued,
           count(*) filter (where d.status = 'queued' and d.channel = 'post') as queued_post,
           count(distinct d.invoice_id) filter (where d.status in ('sent', 'test')) as sent,
           count(*) filter (where d.status = 'failed') as failed
    from invoice i join invoice_delivery d on d.invoice_id = i.id where i.billing_run_id is not null group by i.billing_run_id
  ) dv on dv.billing_run_id = r.id`;

@Controller('billing-runs')
export class BillingRunsController {
  @Get()
  list(@Ctx() ctx: RequestContext) {
    return withContext(dbContext(ctx), async (_db, client) =>
      (await client.query(`${RUN_SQL} where r.status <> 'cancelled' or r.created_at > now() - interval '30 days' order by r.period_month desc, r.run_nr desc`)).rows.map(
        (r) => ({ ...r, periodLabel: runLabel(r) }),
      ),
    );
  }

  /** Förslag till nästa körning: månaden efter den senast aviserade, fakturadatum i dag. */
  @Get('suggestion')
  suggestion(@Ctx() ctx: RequestContext) {
    return withContext(dbContext(ctx), async (_db, client) => {
      const { rows } = await client.query(
        `select max(coalesce(date_trunc('month', period_to)::date, period_month))::text as last from billing_run where status = 'issued'`,
      );
      const next = rows[0]?.last ? addDays(lastDayOfMonth(rows[0].last), 1) : addDays(lastDayOfMonth(today()), 1);
      return { periodMonth: next.slice(0, 7), invoiceDate: today(), lastIssued: rows[0]?.last ?? null };
    });
  }

  @Post()
  async create(@Ctx() ctx: RequestContext, @Body() body: unknown) {
    const companyId = requireCompany(ctx, 'billing.run');
    const data = parse(createSchema, body);
    const id = await withContext(dbContext(ctx), async (_db, client) => {
      await client.query(`select pg_advisory_xact_lock(hashtext('billing:' || $1))`, [companyId]);
      const draft = (await client.query(`select id from billing_run where company_id = $1 and status = 'draft'`, [companyId])).rows[0];
      if (draft) {
        throw new ConflictException({ message: 'Det finns redan en aviseringskörning under arbete. Godkänn eller makulera den först.', runId: draft.id });
      }
      const nr = (await client.query('select coalesce(max(run_nr), 0) + 1 as nr from billing_run where company_id = $1', [companyId])).rows[0].nr;
      const P = data.periodKind === 'month' ? null : runPeriod(data.periodKind, `${data.periodMonth}-01`, data.periodEndMonth ? `${data.periodEndMonth}-01` : null);
      const { rows } = await client.query(
        `insert into billing_run (company_id, run_nr, period_month, invoice_date, due_date, property_ids, object_ids, note,
                                  period_kind, period_from, period_to, invoice_mode, payment_terms_days, customer_ids, auto_send)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15) returning id`,
        [
          companyId,
          nr,
          P ? P.from : `${data.periodMonth}-01`,
          data.invoiceDate ?? today(),
          data.dueDate ?? null,
          data.propertyIds ?? null,
          data.objectIds ?? null,
          data.note ?? null,
          data.periodKind,
          P?.from ?? null,
          P?.to ?? null,
          data.invoiceMode ?? 'separate',
          data.paymentTermsDays ?? null,
          data.customerIds ?? null,
          data.autoSend,
        ],
      );
      const run = await loadRun(client, rows[0].id);
      checkDates(run);
      const fresh = await generateRun(client, run);
      if (data.autoSend) {
        // Automatiskt: godkänns och skickas direkt, men bara om kontrollerna inte hittade något att titta på.
        if (!requireAllowed(ctx, companyId, 'invoice.issue')) {
          await setAutoResult(client, run.id, 'Du saknar behörighet att godkänna avier. Körningen väntar på granskning.');
        } else {
          const reason = await autoStopReason(client, run.id, fresh.invoices);
          if (reason) await setAutoResult(client, run.id, reason);
          else {
            await approveRun(client, companyId, run.id);
            // Avierna skickas först när de är sparade. Annars kan hyresgästen få en avi som inte finns.
            afterCommit(client, (c) => sendRun(c, run.id));
            await setAutoResult(client, run.id, null);
          }
        }
      }
      return run.id;
    });
    // Läses om efter utskicket, så att svaret visar vad som skickades
    return withContext(dbContext(ctx), (_db, client) => loadRun(client, id));
  }

  /** Förhandsgranskning: summor, kontroller och alla avier med rader. */
  @Get(':id')
  get(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string) {
    return withContext(dbContext(ctx, ctx.access.map((a) => a.companyId)), async (_db, client) => {
      const run = await loadRun(client, id);
      const issues = (
        await client.query(
          `select x.id, x.kind, x.severity, x.message, x.contract_id as "contractId", x.object_id as "objectId",
                  x.customer_id as "customerId", x.invoice_id as "invoiceId", k.contract_nr as "contractNr"
           from billing_run_issue x left join contract k on k.id = x.contract_id
           where x.billing_run_id = $1
           order by case x.severity when 'blocking' then 0 when 'warning' then 1 else 2 end, k.contract_nr nulls first`,
          [id],
        )
      ).rows;
      const invoices = (await client.query(`${INVOICE_LIST_SQL} where i.billing_run_id = $1 order by cu.customer_nr, k.contract_nr`, [id])).rows;
      const lines = (
        await client.query(
          `select l.invoice_id as "invoiceId", l.line_kind as "lineKind", l.description, l.article, o.object_nr as "objectNr",
                  l.period_from::text as "periodFrom", l.period_to::text as "periodTo", l.net_ore::float as "netOre",
                  l.vat_rate_bp as "vatRateBp", l.vat_ore::float as "vatOre"
           from invoice_line l join invoice i on i.id = l.invoice_id left join rental_object o on o.id = l.object_id
           where i.billing_run_id = $1 order by l.position`,
          [id],
        )
      ).rows;
      const linesBy = new Map<string, typeof lines>();
      for (const l of lines) {
        const list = linesBy.get(l.invoiceId);
        if (list) list.push(l);
        else linesBy.set(l.invoiceId, [l]);
      }
      const excluded = run.excludedContractIds.length
        ? (
            await client.query(
              `select k.id, k.contract_nr as "contractNr", c.name as "customerName" from contract k join customer c on c.id = k.customer_id where k.id = any($1)`,
              [run.excludedContractIds],
            )
          ).rows
        : [];
      const properties = run.propertyIds
        ? (await client.query('select id, name from property where id = any($1) order by name', [run.propertyIds])).rows
        : [];
      return {
        ...run,
        periodLabel: runLabel(run),
        issues,
        invoices: invoices.map((inv) => ({ ...inv, lines: linesBy.get(inv.id) ?? [] })),
        excluded,
        properties,
      };
    });
  }

  @Patch(':id')
  update(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    requireCompany(ctx, 'billing.run');
    const data = parse(updateSchema, body);
    return withContext(dbContext(ctx), async (_db, client) => {
      await draftRun(client, id);
      await client.query(
        `update billing_run set
           invoice_date = coalesce($2, invoice_date),
           due_date = case when $3::boolean then $4::date else due_date end,
           property_ids = case when $5::boolean then $6::uuid[] else property_ids end,
           object_ids = case when $7::boolean then $8::uuid[] else object_ids end,
           note = case when $9::boolean then $10 else note end,
           payment_terms_days = case when $11::boolean then $12::int else payment_terms_days end,
           customer_ids = case when $13::boolean then $14::uuid[] else customer_ids end,
           invoice_mode = coalesce($15, invoice_mode)
         where id = $1`,
        [
          id,
          data.invoiceDate ?? null,
          data.dueDate !== undefined,
          data.dueDate ?? null,
          data.propertyIds !== undefined,
          data.propertyIds ?? null,
          data.objectIds !== undefined,
          data.objectIds ?? null,
          data.note !== undefined,
          data.note ?? null,
          data.paymentTermsDays !== undefined,
          data.paymentTermsDays ?? null,
          data.customerIds !== undefined,
          data.customerIds ?? null,
          data.invoiceMode ?? null,
        ],
      );
      const run = await loadRun(client, id);
      checkDates(run);
      await generateRun(client, run);
      return loadRun(client, id);
    });
  }

  /** Bygger om underlaget, till exempel efter att ett avtal rättats. */
  @Post(':id/regenerate')
  regenerate(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string) {
    requireCompany(ctx, 'billing.run');
    return withContext(dbContext(ctx), async (_db, client) => {
      const run = await draftRun(client, id);
      await generateRun(client, run);
      return loadRun(client, id);
    });
  }

  /** Tar bort ett avtal ur körningen, eller tar med det igen. */
  @Post(':id/exclude')
  exclude(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    requireCompany(ctx, 'billing.run');
    const { contractId, include } = parse(z.object({ contractId: z.string().uuid(), include: z.boolean().default(false) }), body);
    return withContext(dbContext(ctx), async (_db, client) => {
      await draftRun(client, id);
      await client.query(
        include
          ? 'update billing_run set excluded_contract_ids = array_remove(excluded_contract_ids, $2) where id = $1'
          : 'update billing_run set excluded_contract_ids = array_append(array_remove(excluded_contract_ids, $2), $2) where id = $1',
        [id, contractId],
      );
      const run = await loadRun(client, id);
      await generateRun(client, run);
      return loadRun(client, id);
    });
  }

  /**
   * Godkänner körningen. Underlaget byggs om och jämförs med det som granskades;
   * har något ändrats sedan dess måste körningen granskas igen. Avierna får
   * fakturanummer och OCR och låses.
   */
  @Post(':id/approve')
  approve(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const companyId = requireCompany(ctx, 'invoice.issue');
    const { fingerprint, acknowledgeWarnings } = parse(
      z.object({ fingerprint: z.string().min(1), acknowledgeWarnings: z.boolean().default(false) }),
      body,
    );
    return withContext(dbContext(ctx), async (_db, client) => {
      const run = await draftRun(client, id);
      await lockCreditedCustomers(client, id);
      const fresh = await generateRun(client, run);
      if (fresh.fingerprint !== fingerprint) {
        return { ok: false, changed: true, message: 'Underlaget har ändrats sedan du granskade det. Granska körningen igen.' };
      }
      const counts = (
        await client.query(
          `select count(*) filter (where severity = 'blocking')::int as blocking, count(*) filter (where severity = 'warning')::int as warnings
           from billing_run_issue where billing_run_id = $1`,
          [id],
        )
      ).rows[0];
      if (counts.blocking) throw new BadRequestException(`Körningen har ${counts.blocking} fel som måste rättas innan den kan godkännas`);
      if (counts.warnings && !acknowledgeWarnings) throw new BadRequestException('Bekräfta att du har gått igenom varningarna');
      await approveRun(client, companyId, id);
      return { ok: true, run: await loadRun(client, id) };
    });
  }

  /** Skickar avier med e-post och e-faktura. Brev skrivs ut separat. */
  @Post(':id/send')
  send(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string) {
    requireCompany(ctx, 'invoice.issue');
    return sendRun(dbContext(ctx), id);
  }

  /** PDF med alla avier som ska skickas med brev (eller alla med ?all=1). */
  @Get(':id/print.pdf')
  async print(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string, @Query('all') all: string, @Res() res: Response) {
    const list = await withContext(dbContext(ctx, ctx.access.map((a) => a.companyId)), async (_db, client) => {
      const ids = (
        await client.query(
          all
            ? `select i.id from invoice i join customer c on c.id = i.customer_id where i.billing_run_id = $1 order by i.invoice_nr nulls last, c.customer_nr`
            : `select distinct i.id, i.invoice_nr from invoice i join invoice_delivery d on d.invoice_id = i.id
               where i.billing_run_id = $1 and d.channel = 'post' and d.status = 'queued' order by i.invoice_nr`,
          [id],
        )
      ).rows.map((r) => r.id);
      const out = [];
      for (const i of ids) out.push(await loadInvoice(client, i));
      return out;
    });
    if (!list.length) throw new NotFoundException('Det finns inga avier att skriva ut');
    const buf = await renderInvoicesPdf(list);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="avier-${id.slice(0, 8)}.pdf"`);
    res.send(buf);
  }

  @Post(':id/mark-printed')
  markPrinted(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string) {
    requireCompany(ctx, 'invoice.issue');
    return withContext(dbContext(ctx), async (_db, client) => {
      const { rowCount } = await client.query(
        `update invoice_delivery d set status = 'sent', sent_at = now() from invoice i
         where i.id = d.invoice_id and i.billing_run_id = $1 and d.channel = 'post' and d.status = 'queued'`,
        [id],
      );
      return { marked: rowCount };
    });
  }

  /** Makulerar en körning som inte godkänts. Utkasten tas bort. */
  @Delete(':id')
  @HttpCode(204)
  async cancel(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string) {
    requireCompany(ctx, 'billing.run');
    await withContext(dbContext(ctx), async (_db, client) => {
      await draftRun(client, id);
      await client.query(`delete from invoice where billing_run_id = $1 and status = 'draft'`, [id]);
      await client.query(`delete from billing_run_issue where billing_run_id = $1`, [id]);
      await client.query(`update billing_run set status = 'cancelled' where id = $1`, [id]);
    });
  }
}

/**
 * Körningens kreditfakturor ändrar saldot på äldre avier. Låser kundernas reskontra, alltid i samma
 * ordning, så att en samtidig betalning eller kreditering inte räknar från samma saldo.
 */
async function lockCreditedCustomers(client: PoolClient, runId: string): Promise<{ id: string; invoiceId: string }[]> {
  const { rows } = await client.query(
    `select id, credits_invoice_id as "invoiceId", customer_id as "customerId" from invoice
     where billing_run_id = $1 and credits_invoice_id is not null order by customer_id, id`,
    [runId],
  );
  for (const customerId of new Set(rows.map((r) => r.customerId as string))) await lockCustomerLedger(client, customerId);
  return rows;
}

/** Avierna får fakturanummer och OCR och låses. */
async function approveRun(client: PoolClient, companyId: string, id: string) {
  const ids = (await client.query(`select id from invoice where billing_run_id = $1 and status = 'draft'`, [id])).rows.map((r) => r.id);
  if (!ids.length) throw new BadRequestException('Körningen innehåller inga avier');
  const credits = await lockCreditedCustomers(client, id);
  await issueInvoices(client, companyId, ids);
  // Har avin som krediteras redan betalats blir pengarna ett tillgodo på kunden
  for (const c of credits) await releaseOverpayment(client, companyId, c.invoiceId, c.id);
  // Hyresgäster med autogiro får sin dragning planerad på förfallodagen
  await planPayments(client, companyId, ids);
  await client.query(`update billing_run set status = 'issued', issued_at = now(), issued_by = app.current_user_id() where id = $1`, [id]);
}

/** Skickar avier med e-post och e-faktura. Brev väntar på utskrift. */
async function sendRun(ctx: DbContext, id: string) {
  const ids = await withContext(ctx, async (_db, client) => {
    const run = await loadRun(client, id);
    if (run.status !== 'issued') throw new ConflictException('Körningen är inte godkänd');
    const { rows } = await client.query(
      `select d.id from invoice_delivery d join invoice i on i.id = d.invoice_id where i.billing_run_id = $1 and d.status = 'queued'`,
      [id],
    );
    return rows.map((r) => r.id as string);
  });
  return sendQueued(ctx, ids);
}

/** Varför en automatisk körning inte godkänns direkt, eller null om den kan skickas. */
async function autoStopReason(client: PoolClient, id: string, invoices: number): Promise<string | null> {
  if (!invoices) return 'Körningen innehåller inga avier.';
  const c = (
    await client.query(
      `select count(*) filter (where severity = 'blocking')::int as blocking, count(*) filter (where severity = 'warning')::int as warnings
       from billing_run_issue where billing_run_id = $1`,
      [id],
    )
  ).rows[0];
  if (c.blocking) return `Kontrollerna hittade ${c.blocking} fel som måste rättas. Körningen väntar på granskning och inget har skickats.`;
  if (c.warnings) return `Kontrollerna hittade ${c.warnings} ${c.warnings === 1 ? 'sak' : 'saker'} att kontrollera. Körningen väntar på granskning och inget har skickats.`;
  return null;
}

async function setAutoResult(client: PoolClient, id: string, text: string | null) {
  await client.query('update billing_run set auto_result = $2 where id = $1', [id, text]);
}

function requireAllowed(ctx: RequestContext, companyId: string, permission: string): boolean {
  return !!ctx.access.find((a) => a.companyId === companyId)?.permissions.includes(permission);
}

async function loadRun(client: PoolClient, id: string): Promise<RunRow & Record<string, unknown>> {
  const { rows } = await client.query(`${RUN_SQL} where r.id = $1`, [id]);
  if (!rows[0]) throw new NotFoundException('Körningen finns inte');
  return rows[0];
}

async function draftRun(client: PoolClient, id: string) {
  const { rows } = await client.query(`select id from billing_run where id = $1 for update`, [id]);
  if (!rows[0]) throw new NotFoundException('Körningen finns inte');
  const run = await loadRun(client, id);
  if (run.status !== 'draft') throw new ConflictException(run.status === 'issued' ? 'Körningen är redan godkänd' : 'Körningen är makulerad');
  return run;
}

function checkDates(run: RunRow) {
  if (run.dueDate && run.dueDate < run.invoiceDate) {
    throw new BadRequestException({ message: 'Ogiltiga uppgifter', fields: [{ path: 'dueDate', message: 'Förfallodagen är före fakturadatum' }] });
  }
}
