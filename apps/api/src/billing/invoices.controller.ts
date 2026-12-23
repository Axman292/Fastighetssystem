import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
  Res,
} from '@nestjs/common';
import type { Response } from 'express';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { isoDate, kronorToOre, today } from '../common/money';
import { parse, typeError, withoutDefaults } from '../common/validation';
import { withContext } from '../db/db';
import { Ctx, dbContext, RequestContext, requireCompany } from '../auth/request-context';
import { addDays } from '../contracts/contract-rules';
import { bankDayOnOrAfter, vatFor } from './billing-rules';
import { guardPersonalId } from '../common/personal-id';
import { AUTOGIRO_SQL, billToFor, INVOICE_LIST_SQL, insertLines, issueInvoices, loadInvoice, NewLine, paymentState, recalcCreditNote, recalcInvoice, resolveChannel, stateFilterSql } from './invoice-store';
import { renderInvoicePdf } from './invoice-pdf';
import { peppolXml } from './peppol';
import { sendQueued } from './delivery';
import { articleCode } from '../articles/articles.controller';
import { allocatePayment, lockInvoiceLedger, rejectDoubleClick, releaseOverpayment } from '../payments/payment-store';

const signedKronor = z
  .number({ error: typeError('Ange ett belopp') })
  .finite()
  .refine((v) => Math.abs(v) <= 1e10, 'För stort belopp')
  .transform(kronorToOre);

const manualLine = z.object({
  article: articleCode.default('other'),
  description: z.string().trim().min(1, 'Ange en text').max(300),
  quantity: z.number().finite().positive('Antal måste vara större än noll').max(1e6).default(1),
  unitPrice: signedKronor,
  vatRateBp: z.union([z.literal(0), z.literal(600), z.literal(1200), z.literal(2500)]).default(0),
  objectId: z.string().uuid().nullable().optional(),
  propertyId: z.string().uuid().nullable().optional(),
  costCenterId: z.string().uuid().nullable().optional(),
  periodFrom: isoDate.nullable().optional(),
  periodTo: isoDate.nullable().optional(),
});

const headerSchema = z.object({
  customerId: z.string().uuid(),
  contractId: z.string().uuid().nullable().optional(),
  invoiceDate: isoDate.optional(),
  dueDate: isoDate.nullable().optional(),
  deliveryMethod: z.enum(['email', 'post', 'e_invoice']).nullable().optional(),
  ourReference: z.string().trim().max(100).nullable().optional(),
  yourReference: z.string().trim().max(100).nullable().optional(),
  message: z.string().trim().max(2000).nullable().optional(),
});
const createSchema = headerSchema.extend({ lines: z.array(manualLine).max(200).default([]) });

const creditSchema = z.object({
  reason: z.string().trim().min(2, 'Ange orsak').max(300),
  rebill: z.boolean().default(false),
  invoiceDate: isoDate.optional(),
  /** Utelämnat = hela fakturan. Belopp i kronor exkl. moms, positivt. */
  lines: z
    .array(z.object({ lineId: z.string().uuid(), amount: z.number().finite().positive().optional() }))
    .optional()
    .refine((l) => !l || new Set(l.map((x) => x.lineId)).size === l.length, 'Samma rad finns två gånger'),
});

const paymentSchema = z.object({
  amount: z.number().finite().positive('Ange ett belopp').max(1e10).transform(kronorToOre),
  paymentDate: isoDate,
  method: z.enum(['bankgiro', 'autogiro', 'swish', 'cash', 'other']).default('bankgiro'),
  reference: z.string().trim().max(100).nullable().optional(),
  note: z.string().trim().max(500).nullable().optional(),
});

const yearMonth = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Ange månad som ÅÅÅÅ-MM');
const optional = <T extends z.ZodTypeAny>(t: T) => z.preprocess((v) => (v === '' ? undefined : v), t.optional());
/** Filter för fakturalistan. Tomma värden räknas som inget filter. */
const listSchema = z.object({
  state: optional(z.enum(['open', 'overdue', 'draft', 'paid', 'unpaid', 'partially_paid', 'credited', 'credit_note'])),
  kind: optional(z.enum(['rent_notice', 'invoice', 'credit_note'])),
  customerId: optional(z.string().uuid('Ogiltigt id')),
  contractId: optional(z.string().uuid('Ogiltigt id')),
  companyId: optional(z.string().uuid('Ogiltigt id')),
  propertyId: optional(z.string().uuid('Ogiltigt id')),
  q: optional(z.string().trim().max(100)),
  invoiceNr: optional(z.string().trim().max(40)),
  customer: optional(z.string().trim().max(100)),
  periodFrom: optional(yearMonth),
  periodTo: optional(yearMonth),
  dateFrom: optional(isoDate),
  dateTo: optional(isoDate),
  dueFrom: optional(isoDate),
  dueTo: optional(isoDate),
  deliveryMethod: optional(z.enum(['email', 'post', 'e_invoice'])),
  deliveryStatus: optional(z.enum(['queued', 'sent', 'test', 'failed', 'none'])),
  autogiro: optional(z.enum(['yes', 'no'])),
  vat: optional(z.enum(['yes', 'no'])),
  limit: z.preprocess((v) => (v === '' || v === undefined ? 500 : Number(v)), z.number().int().min(1).max(5000)),
});

@Controller('invoices')
export class InvoicesController {
  /**
   * Fakturalistan med filter. Alla filter är valfria och kombineras med "och".
   * Perioder anges som YYYY-MM och träffar fakturor vars period (eller fakturadatum
   * om perioden saknas) överlappar de valda månaderna.
   */
  @Get()
  async list(@Ctx() ctx: RequestContext, @Query() query: Record<string, unknown>) {
    const f = parse(listSchema, query);
    const where: string[] = ["(i.billing_run_id is null or i.status = 'issued' or $1::uuid is not null)"];
    const params: unknown[] = [f.customerId ?? null];
    const add = (sql: (n: string) => string, value: unknown) => {
      params.push(value);
      where.push(sql(`$${params.length}`));
    };
    if (f.customerId) where.push('i.customer_id = $1');
    if (f.contractId) add((n) => `i.contract_id = ${n}`, f.contractId);
    if (f.companyId) add((n) => `i.company_id = ${n}`, f.companyId);
    if (f.kind) add((n) => `i.kind = ${n}`, f.kind);
    if (f.q) add((n) => `(cu.name ilike '%' || ${n} || '%' or i.invoice_nr::text = ${n} or i.ocr = ${n} or k.contract_nr::text = ${n})`, f.q);
    if (f.invoiceNr) add((n) => `(i.invoice_nr::text like ${n} || '%' or i.ocr = ${n})`, f.invoiceNr);
    if (f.customer)
      add((n) => `(cu.name ilike '%' || ${n} || '%' or cu.customer_nr::text = ${n} or i.bill_to->>'name' ilike '%' || ${n} || '%')`, f.customer);
    if (f.periodFrom) add((n) => `coalesce(i.period_to, i.period_from, i.invoice_date) >= (${n} || '-01')::date`, f.periodFrom);
    if (f.periodTo) add((n) => `coalesce(i.period_from, i.invoice_date) < (${n} || '-01')::date + interval '1 month'`, f.periodTo);
    if (f.dateFrom) add((n) => `i.invoice_date >= ${n}::date`, f.dateFrom);
    if (f.dateTo) add((n) => `i.invoice_date <= ${n}::date`, f.dateTo);
    if (f.dueFrom) add((n) => `i.due_date >= ${n}::date`, f.dueFrom);
    if (f.dueTo) add((n) => `i.due_date <= ${n}::date`, f.dueTo);
    if (f.deliveryMethod) add((n) => `i.delivery_method = ${n}`, f.deliveryMethod);
    if (f.deliveryStatus === 'none') where.push('not exists (select 1 from invoice_delivery d where d.invoice_id = i.id)');
    else if (f.deliveryStatus)
      add((n) => `(select d.status from invoice_delivery d where d.invoice_id = i.id order by d.created_at desc limit 1) = ${n}`, f.deliveryStatus);
    if (f.propertyId)
      add(
        (n) => `exists (select 1 from invoice_line l left join rental_object o on o.id = l.object_id
                         where l.invoice_id = i.id and coalesce(l.property_id, o.property_id) = ${n})`,
        f.propertyId,
      );
    if (f.autogiro) where.push(`${f.autogiro === 'no' ? 'not ' : ''}${AUTOGIRO_SQL}`);
    if (f.vat) where.push(f.vat === 'yes' ? 'i.vat_ore <> 0' : 'i.vat_ore = 0');
    const t = today();
    if (f.state) add((n) => stateFilterSql(f.state as string, n), t);
    const order = `i.status = 'draft' desc, i.invoice_nr desc nulls first, i.created_at desc`;
    // Först vilka fakturor som ska visas, sedan saldon och övriga uppgifter bara för dem.
    const rows = await withContext(dbContext(ctx), async (_db, client) =>
      (
        await client.query(
          `with chosen as materialized (
             select i.id from invoice i
             join customer cu on cu.id = i.customer_id
             left join contract k on k.id = i.contract_id
             ${f.state ? 'join invoice_balance b on b.invoice_id = i.id' : ''}
             where ${where.join('\n             and ')}
             order by ${order}
             limit ${f.limit}
           )
           ${INVOICE_LIST_SQL}
           where i.id in (select id from chosen)
           order by ${order}`,
          params,
        )
      ).rows,
    );
    return rows.map((r) => ({ ...r, state: paymentState(r, t) }));
  }

  /** Nyckeltal för kundreskontran: obetalt, förfallet och aviserat denna månad. */
  @Get('summary')
  summary(@Ctx() ctx: RequestContext) {
    return withContext(dbContext(ctx), async (_db, client) => {
      const { rows } = await client.query(
        `select
           coalesce(sum(b.balance_ore) filter (where b.balance_ore > 0), 0)::float as "openOre",
           count(*) filter (where b.balance_ore > 0)::int as "openCount",
           coalesce(sum(b.balance_ore) filter (where b.balance_ore > 0 and i.due_date < current_date), 0)::float as "overdueOre",
           count(*) filter (where b.balance_ore > 0 and i.due_date < current_date)::int as "overdueCount",
           coalesce(sum(i.total_ore) filter (where i.kind = 'rent_notice' and date_trunc('month', i.period_from) = date_trunc('month', current_date)), 0)::float as "billedThisMonthOre",
           coalesce(sum(i.net_ore) filter (where i.kind <> 'credit_note' and date_trunc('month', i.invoice_date) = date_trunc('month', current_date)), 0)::float as "invoicedThisMonthNetOre",
           (select count(*) from invoice d where d.status = 'draft' and d.billing_run_id is null)::int as "draftCount"
         from invoice i join invoice_balance b on b.invoice_id = i.id
         where i.status = 'issued'`,
      );
      return rows[0];
    });
  }

  /** Manuell faktura (engångsfaktura) som utkast. */
  @Post()
  create(@Ctx() ctx: RequestContext, @Body() body: unknown) {
    const companyId = requireCompany(ctx, 'invoice.write');
    const data = parse(createSchema, body);
    return withContext(dbContext(ctx), async (_db, client) => {
      const { billTo, deliveryMethod, termsDays } = await billToFor(client, data.customerId);
      await checkContract(client, data.contractId, data.customerId);
      const invoiceDate = data.invoiceDate ?? today();
      const dueDate = data.dueDate ?? bankDayOnOrAfter(addDays(invoiceDate, termsDays));
      if (dueDate < invoiceDate) throw fieldError('dueDate', 'Förfallodagen är före fakturadatum');
      const { rows } = await client.query(
        `insert into invoice (company_id, kind, customer_id, contract_id, invoice_date, due_date, bill_to, delivery_method,
                              our_reference, your_reference, message)
         values ($1, 'invoice', $2, $3, $4, $5, $6, $7, $8, $9, $10) returning id`,
        [
          companyId,
          data.customerId,
          data.contractId ?? null,
          invoiceDate,
          dueDate,
          JSON.stringify(billTo),
          data.deliveryMethod ?? deliveryMethod,
          data.ourReference ?? null,
          data.yourReference ?? null,
          data.message ?? null,
        ],
      );
      await replaceLines(client, companyId, rows[0].id, data.contractId ?? null, data.lines);
      return loadInvoice(client, rows[0].id);
    });
  }

  @Get(':id')
  async get(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string) {
    const d = await withContext(dbContext(ctx, ctx.access.map((a) => a.companyId)), (_db, client) => loadInvoice(client, id));
    return { ...d, billTo: guardPersonalId(ctx, d.companyId, d.billTo), state: paymentState(d, today()) };
  }

  @Patch(':id')
  update(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    requireCompany(ctx, 'invoice.write');
    const data = parse(withoutDefaults(headerSchema).partial(), body);
    return withContext(dbContext(ctx), async (_db, client) => {
      const inv = await manualDraft(client, id);
      const customerId = data.customerId ?? inv.customer_id;
      const contractId = data.contractId === undefined ? inv.contract_id : data.contractId;
      await checkContract(client, contractId, customerId);
      const invoiceDate = data.invoiceDate ?? inv.invoice_date;
      const dueDate = data.dueDate ?? inv.due_date;
      if (dueDate < invoiceDate) throw fieldError('dueDate', 'Förfallodagen är före fakturadatum');
      const billTo = customerId !== inv.customer_id ? await billToFor(client, customerId) : null;
      await client.query(
        `update invoice set customer_id = $2, contract_id = $3, invoice_date = $4, due_date = $5,
                delivery_method = coalesce($6, delivery_method), our_reference = $7, your_reference = $8, message = $9,
                bill_to = coalesce($10::jsonb, bill_to)
         where id = $1`,
        [
          id,
          customerId,
          contractId,
          invoiceDate,
          dueDate,
          data.deliveryMethod ?? billTo?.deliveryMethod ?? null,
          data.ourReference === undefined ? inv.our_reference : data.ourReference,
          data.yourReference === undefined ? inv.your_reference : data.yourReference,
          data.message === undefined ? inv.message : data.message,
          billTo ? JSON.stringify(billTo.billTo) : null,
        ],
      );
      return loadInvoice(client, id);
    });
  }

  @Put(':id/lines')
  setLines(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const companyId = requireCompany(ctx, 'invoice.write');
    const { lines } = parse(z.object({ lines: z.array(manualLine).max(200) }), body);
    return withContext(dbContext(ctx), async (_db, client) => {
      const inv = await manualDraft(client, id);
      await replaceLines(client, companyId, id, inv.contract_id, lines);
      return loadInvoice(client, id);
    });
  }

  @Delete(':id')
  @HttpCode(204)
  async remove(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string) {
    requireCompany(ctx, 'invoice.write');
    await withContext(dbContext(ctx), async (_db, client) => {
      await manualDraft(client, id);
      await client.query('delete from invoice where id = $1', [id]);
    });
  }

  /** Utfärdar en manuell faktura: nummer, OCR och låsning. */
  @Post(':id/issue')
  issue(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string) {
    const companyId = requireCompany(ctx, 'invoice.issue');
    return withContext(dbContext(ctx), async (_db, client) => {
      await manualDraft(client, id);
      const { rows } = await client.query('select count(*)::int as n from invoice_line where invoice_id = $1', [id]);
      if (!rows[0].n) throw new BadRequestException('Fakturan har inga rader');
      const d = await loadInvoice(client, id);
      if (d.totalOre <= 0) throw new BadRequestException('Fakturan måste ha ett belopp över noll. Använd kreditering för avdrag.');
      const ch = resolveChannel(d.deliveryMethod, d.billTo);
      if (ch.channel === 'post' && (!d.billTo.addressLine || !d.billTo.postalCode || !d.billTo.city)) {
        throw new BadRequestException('Kunden saknar fullständig postadress och e-post. Komplettera kunduppgifterna först.');
      }
      await issueInvoices(client, companyId, [id]);
      return loadInvoice(client, id);
    });
  }

  @Get(':id/pdf')
  async pdf(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string, @Res() res: Response) {
    const d = await this.get(ctx, id);
    const buf = await renderInvoicePdf(d);
    const name = { rent_notice: 'hyresavi', invoice: 'faktura', credit_note: 'kreditfaktura' }[d.kind as string] ?? 'faktura';
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="${name}-${d.invoiceNr ?? 'utkast'}.pdf"`);
    res.send(buf);
  }

  @Get(':id/peppol.xml')
  async xml(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string, @Res() res: Response) {
    const d = await this.get(ctx, id);
    if (d.status !== 'issued') throw new ConflictException('E-faktura skapas när fakturan är utfärdad');
    res.setHeader('Content-Type', 'application/xml; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="efaktura-${d.invoiceNr}.xml"`);
    res.send(peppolXml(d));
  }

  /** Skickar fakturan (igen) med kundens leveranssätt, eller med e-post till en angiven adress. */
  @Post(':id/send')
  async send(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const companyId = requireCompany(ctx, 'invoice.issue');
    const { email } = parse(z.object({ email: z.string().trim().email('Ogiltig e-postadress').optional() }), body ?? {});
    const deliveries = await withContext(dbContext(ctx), async (_db, client) => {
      // Låset gör att ett dubbelklick ser den första leveransen i stället för att lägga till en till
      await client.query('select 1 from invoice where id = $1 for update', [id]);
      const d = await loadInvoice(client, id);
      if (d.status !== 'issued') throw new ConflictException('Fakturan är inte utfärdad');
      const busy = await client.query(
        `select 1 from invoice_delivery where invoice_id = $1 and (status = 'sending' or (status = 'sent' and sent_at > now() - interval '10 seconds' and ($2::text is null or recipient = $2)))`,
        [id, email ?? null],
      );
      if (busy.rowCount) throw new ConflictException('Fakturan skickas eller har just skickats. Vänta en stund och ladda om sidan.');
      let queued = (await client.query(`select id from invoice_delivery where invoice_id = $1 and status = 'queued'`, [id])).rows.map((r) => r.id);
      if (email || !queued.length) {
        const ch = email ? { channel: 'email', recipient: email } : resolveChannel(d.deliveryMethod, d.billTo);
        const { rows } = await client.query(
          `insert into invoice_delivery (company_id, invoice_id, channel, status, recipient) values ($1, $2, $3, 'queued', $4) returning id`,
          [companyId, id, ch.channel, ch.recipient],
        );
        queued = email ? [rows[0].id] : [...queued, rows[0].id];
      }
      return queued as string[];
    });
    return sendQueued(dbContext(ctx), deliveries);
  }

  /**
   * Kreditfaktura för hela eller delar av en utfärdad faktura. Utan rader krediteras allt som återstår.
   * Med rebill aviseras de krediterade perioderna på nytt i nästa körning (till exempel efter fel belopp).
   */
  @Post(':id/credit')
  credit(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const companyId = requireCompany(ctx, 'invoice.issue');
    const data = parse(creditSchema, body);
    return withContext(dbContext(ctx), async (_db, client) => {
      // Lås först och läs sedan, så att två samtidiga krediteringar inte utgår från samma kvarvarande belopp
      await lockInvoiceLedger(client, id);
      const d = await loadInvoice(client, id);
      if (d.status !== 'issued') throw new ConflictException('Bara utfärdade fakturor kan krediteras');
      if (d.kind === 'credit_note') throw new ConflictException('En kreditfaktura kan inte krediteras');
      const wanted = data.lines ?? d.lines.map((l: { id: string }) => ({ lineId: l.id, amount: undefined }));
      const out: NewLine[] = [];
      for (const w of wanted) {
        const l = d.lines.find((x: { id: string }) => x.id === w.lineId);
        if (!l) throw new BadRequestException('Raden finns inte på fakturan');
        const remaining = l.netOre - l.creditedNetOre;
        if (remaining === 0) continue;
        const amount = w.amount === undefined ? remaining : Math.sign(remaining) * kronorToOre(w.amount);
        if (Math.abs(amount) > Math.abs(remaining)) {
          throw new BadRequestException(`Högst ${(Math.abs(remaining) / 100).toLocaleString('sv-SE')} kr kan krediteras på "${l.description}"`);
        }
        out.push({
          lineKind: 'credit',
          contractId: l.contractId,
          contractLineId: l.contractLineId,
          objectId: l.objectId,
          propertyId: l.propertyId,
          costCenterId: l.costCenterId,
          article: l.article,
          accountNumber: l.accountNumber,
          description: `Kredit: ${l.description}`,
          periodFrom: l.periodFrom,
          periodTo: l.periodTo,
          unitPriceOre: -amount,
          netOre: -amount,
          vatRateBp: l.vatRateBp,
          // Sista krediteringen tar den moms som är kvar, så att delkrediteringar aldrig lämnar ett öre
          vatOre: amount === remaining ? -(l.vatOre - l.creditedVatOre) : -vatFor(amount, l.vatRateBp),
          creditsLineId: l.id,
          rebill: data.rebill && !!l.contractLineId,
        });
      }
      if (!out.length) throw new ConflictException('Fakturan är redan helt krediterad');
      const invoiceDate = data.invoiceDate ?? today();
      const { rows } = await client.query(
        `insert into invoice (company_id, kind, customer_id, contract_id, invoice_date, due_date, period_from, period_to,
                              bill_to, delivery_method, credits_invoice_id, credit_reason)
         select company_id, 'credit_note', customer_id, contract_id, $2, $2, period_from, period_to, bill_to, delivery_method, id, $3
         from invoice where id = $1 returning id`,
        [id, invoiceDate, data.reason],
      );
      const creditId = rows[0].id;
      await insertLines(client, companyId, creditId, out);
      await recalcCreditNote(client, creditId, id);
      await issueInvoices(client, companyId, [creditId]);
      await releaseOverpayment(client, companyId, id, creditId);
      return loadInvoice(client, creditId);
    });
  }

  /** Registrerar en inbetalning mot fakturan. Överskjutande belopp ligger kvar som ej fördelat på kunden. */
  @Post(':id/payments')
  pay(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const companyId = requireCompany(ctx, 'payment.write');
    const data = parse(paymentSchema, body);
    return withContext(dbContext(ctx), async (_db, client) => {
      // Lås först och läs sedan, så att två samtidiga betalningar (t.ex. ett dubbelklick) inte båda tar hela saldot
      await lockInvoiceLedger(client, id);
      const d = await loadInvoice(client, id);
      if (d.status !== 'issued' || d.kind === 'credit_note') throw new ConflictException('Betalningar registreras på utfärdade fakturor');
      if (d.balanceOre <= 0) throw new ConflictException('Fakturan är redan betald');
      await rejectDoubleClick(client, d.customerId, data.amount, data.paymentDate, data.reference ?? d.ocr);
      const { rows } = await client.query(
        `insert into payment (company_id, customer_id, amount_ore, payment_date, method, reference, note)
         values ($1, $2, $3, $4, $5, $6, $7) returning id`,
        [companyId, d.customerId, data.amount, data.paymentDate, data.method, data.reference ?? d.ocr, data.note ?? null],
      );
      const allocations = await allocatePayment(client, companyId, rows[0].id, { invoiceId: id, amount: data.amount });
      const allocated = allocations.reduce((a, x) => a + x.amountOre, 0);
      const out = await loadInvoice(client, id);
      return { ...out, state: paymentState(out, today()), unallocatedOre: data.amount - allocated };
    });
  }
}

async function manualDraft(client: PoolClient, id: string) {
  const { rows } = await client.query(
    `select id, kind, status, customer_id, contract_id, invoice_date::text, due_date::text, our_reference, your_reference, message, billing_run_id
     from invoice where id = $1 for update`,
    [id],
  );
  const inv = rows[0];
  if (!inv) throw new BadRequestException('Fakturan finns inte i valt bolag');
  if (inv.status !== 'draft') throw new ConflictException('Fakturan är utfärdad och kan inte ändras. Gör en kreditfaktura i stället.');
  if (inv.billing_run_id) throw new ConflictException('Avin hör till en aviseringskörning och ändras via avtalet och körningen');
  return inv;
}

async function checkContract(client: PoolClient, contractId: string | null | undefined, customerId: string) {
  if (!contractId) return;
  const { rows } = await client.query('select customer_id from contract where id = $1', [contractId]);
  if (!rows[0]) throw fieldError('contractId', 'Avtalet finns inte i valt bolag');
  if (rows[0].customer_id !== customerId) throw fieldError('contractId', 'Avtalet tillhör en annan kund');
}

async function replaceLines(client: PoolClient, companyId: string, invoiceId: string, contractId: string | null, lines: z.output<typeof manualLine>[]) {
  await client.query('delete from invoice_line where invoice_id = $1', [invoiceId]);
  const out: NewLine[] = [];
  for (const l of lines) {
    let propertyId = l.propertyId ?? null;
    let costCenterId = l.costCenterId ?? null;
    if (l.objectId) {
      const o = (
        await client.query('select o.property_id, p.cost_center_id from rental_object o join property p on p.id = o.property_id where o.id = $1', [l.objectId])
      ).rows[0];
      if (!o) throw new BadRequestException('Objektet finns inte i valt bolag');
      propertyId = propertyId ?? o.property_id;
      costCenterId = costCenterId ?? o.cost_center_id;
    } else if (propertyId && !costCenterId) {
      costCenterId = (await client.query('select cost_center_id from property where id = $1', [propertyId])).rows[0]?.cost_center_id ?? null;
    }
    if (l.periodFrom && l.periodTo && l.periodTo < l.periodFrom) throw new BadRequestException('Periodens slut är före början');
    const net = Math.round(l.unitPrice * l.quantity);
    out.push({
      lineKind: 'manual',
      contractId,
      objectId: l.objectId ?? null,
      propertyId,
      costCenterId,
      article: l.article,
      description: l.description,
      periodFrom: l.periodFrom ?? null,
      periodTo: l.periodTo ?? null,
      quantity: l.quantity,
      unitPriceOre: l.unitPrice,
      netOre: net,
      vatRateBp: l.vatRateBp,
      vatOre: vatFor(net, l.vatRateBp),
    });
  }
  await insertLines(client, companyId, invoiceId, out);
  await recalcInvoice(client, invoiceId);
}

function fieldError(path: string, message: string) {
  return new BadRequestException({ message: 'Ogiltiga uppgifter', fields: [{ path, message }] });
}
