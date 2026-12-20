import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  Get,
  HttpCode,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Req,
  Res,
  UploadedFiles,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FilesInterceptor } from '@nestjs/platform-express';
import type { Request, Response } from 'express';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { cookieOptions } from '../auth/auth.controller';
import { limitOrThrow } from '../auth/rate-limit';
import { Public } from '../auth/request-context';
import { appUrl } from '../auth/security';
import { deliverEmail } from '../billing/delivery';
import { renderInvoicePdf } from '../billing/invoice-pdf';
import { AUTOGIRO_SQL, loadInvoice, paymentState } from '../billing/invoice-store';
import { today } from '../common/money';
import { parse } from '../common/validation';
import { ContractsController } from '../contracts/contracts.controller';
import { renderContractPdf } from '../contracts/contract-pdf';
import { getPool } from '../db/db';
import { renderKeyReceipt } from '../keys/key-receipt-pdf';
import { receiptDetail } from '../keys/keys';
import { tenantNotices } from '../messages/notices';
import { responsibilityPdfData } from '../responsibility/responsibility.controller';
import { renderResponsibilityPdf } from '../responsibility/responsibility-pdf';
import { caseLink } from '../work-orders/work-orders.controller';
import { reporterView } from '../work-orders/public.controller';
import {
  addEvent,
  CATEGORY,
  CATEGORY_LABEL,
  emailList,
  getSettings,
  loadDetail,
  looksLikeSpam,
  mailAndLog,
  MAX_PHOTO_BYTES,
  MAX_PHOTOS,
  newReportMail,
  nextOrderNr,
  REPORTER_STATUS_LABEL,
  savePhotos,
  Status,
  suggestedDueDate,
} from '../work-orders/work-orders';
import {
  endPortalSession,
  issuePortalToken,
  Portal,
  PORTAL_COOKIE,
  PortalContext,
  PortalGuard,
  portalRequestContext,
  redeemPortalToken,
  withPortal,
} from './portal-auth';
import { EMAIL_RE, loginMailText, portalCompany, portalSettings } from './portal';

const LIMIT_REQUEST_IP = { limit: 10, windowMs: 15 * 60_000 };
const LIMIT_REQUEST_EMAIL = { limit: 3, windowMs: 60 * 60_000 };
const LIMIT_VERIFY_IP = { limit: 30, windowMs: 15 * 60_000 };

const requestSchema = z.object({ email: z.string().trim().max(200).regex(EMAIL_RE, 'Ange en giltig e-postadress') });
const verifySchema = z.object({ token: z.string().regex(/^[A-Za-z0-9_-]{20,100}$/, 'Länken är ogiltig') });

const caseSchema = z.object({
  objectId: z.string().uuid().nullable().optional().or(z.literal('').transform(() => null)),
  category: z.enum(CATEGORY).default('other'),
  title: z.string().trim().min(3, 'Beskriv felet med några ord').max(200),
  description: z.string().trim().max(5000).optional(),
  location: z.string().trim().max(200).optional(),
  masterKeyOk: z
    .union([z.boolean(), z.enum(['true', 'false', 'on'])])
    .optional()
    .transform((v) => v === true || v === 'true' || v === 'on'),
  accessNote: z.string().trim().max(1000).optional(),
  urgent: z
    .union([z.boolean(), z.enum(['true', 'false', 'on'])])
    .optional()
    .transform((v) => v === true || v === 'true' || v === 'on'),
});
const messageSchema = z.object({ body: z.string().trim().min(1, 'Skriv ett meddelande').max(2000) });
const profileSchema = z.object({
  email: z.string().trim().max(200).regex(EMAIL_RE, 'Ange en giltig e-postadress').optional(),
  phone: z
    .string()
    .trim()
    .max(50)
    .optional()
    .refine((v) => !v || v.replace(/\D/g, '').length >= 7, 'Ange ett telefonnummer med riktnummer'),
});

/** Avtalsstatus som hyresgästen ser. Utkast och makulerade avtal visas aldrig. */
const VISIBLE_CONTRACTS = `k.status in ('active', 'terminated')`;

/**
 * Inloggning till Mina sidor. Svarar alltid lika oavsett om adressen finns,
 * så att ingen kan ta reda på vem som är hyresgäst.
 */
@Public()
@Controller('portal/auth')
export class PortalAuthController {
  @Post('request')
  @HttpCode(200)
  async request(@Body() body: unknown, @Req() req: Request) {
    const { email } = parse(requestSchema, body);
    const normalized = email.toLowerCase();
    await limitOrThrow(`portal-request-ip:${req.ip}`, LIMIT_REQUEST_IP.limit, LIMIT_REQUEST_IP.windowMs);
    await limitOrThrow(`portal-request-email:${normalized}`, LIMIT_REQUEST_EMAIL.limit, LIMIT_REQUEST_EMAIL.windowMs);
    const accounts = (
      await getPool().query(
        `select a.id, cu.name, c.name as company_name, coalesce(c.email_sender_name, c.name) as sender_name, c.invoice_email
         from portal_account a
         join company c on c.id = a.company_id
         join customer cu on cu.id = a.customer_id
         join portal_setting s on s.company_id = a.company_id
         where a.email = $1 and a.status <> 'disabled' and c.active and s.enabled and cu.anonymized_at is null`,
        [normalized],
      )
    ).rows as { id: string; name: string; company_name: string; sender_name: string; invoice_email: string | null }[];
    for (const a of accounts) {
      const token = await issuePortalToken(a.id, 'login');
      const link = `${appUrl(req)}/mina-sidor/inloggning?token=${token}`;
      try {
        await deliverEmail(
          { fromName: a.sender_name, to: normalized, replyTo: a.invoice_email, subject: `Logga in på Mina sidor hos ${a.company_name}`, text: loginMailText(a.name, a.company_name, link), attachments: [] },
          `mina-sidor-inloggning-${a.id}-${Date.now()}`,
        );
      } catch {
        // Svaret ska inte avslöja något. Felet syns i serverloggen hos e-posttjänsten.
      }
    }
    return { ok: true };
  }

  /** Löser in länken från e-posten. Görs med POST så att e-postprogram som förhandsgranskar länkar inte förbrukar den. */
  @Post('verify')
  @HttpCode(200)
  async verify(@Body() body: unknown, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    await limitOrThrow(`portal-verify-ip:${req.ip}`, LIMIT_VERIFY_IP.limit, LIMIT_VERIFY_IP.windowMs);
    const { token } = parse(verifySchema, body);
    const session = await redeemPortalToken(token, { ip: req.ip, userAgent: req.header('user-agent') });
    if (!session) throw new BadRequestException('Länken har redan använts eller gått ut. Be om en ny länk.');
    res.cookie(PORTAL_COOKIE, session.token, cookieOptions(session.expiresAt));
    return { ok: true };
  }

  @Post('logout')
  @HttpCode(200)
  async logout(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const token = req.cookies?.[PORTAL_COOKIE];
    if (token) await endPortalSession(token);
    res.clearCookie(PORTAL_COOKIE, cookieOptions());
    return { ok: true };
  }
}

/**
 * Hyresgästens egna sidor. Varje fråga filtrerar på hyresgästens kund-id, och
 * databasen släpper bara igenom hyresgästens bolag.
 */
@Public()
@UseGuards(PortalGuard)
@Controller('portal')
export class PortalController {
  @Get('me')
  me(@Portal() p: PortalContext) {
    return withPortal(p, async (client) => {
      const settings = await portalSettings(client, p.companyId);
      const customer = await ownCustomer(client, p);
      return {
        account: { email: p.email },
        customer: { name: customer.name, customerNr: customer.customerNr },
        company: await portalCompany(client, p.companyId),
        settings: { welcomeText: settings.welcomeText, allowFaultReports: settings.allowFaultReports, allowContactUpdate: settings.allowContactUpdate },
        unreadMessages: await unreadCount(client, p),
      };
    });
  }

  @Get('logo')
  async logo(@Portal() p: PortalContext, @Res() res: Response) {
    const row = await withPortal(p, async (client) => (await client.query('select mime_type, content from company_logo where company_id = $1', [p.companyId])).rows[0]);
    if (!row) throw new NotFoundException('Bolaget har ingen logotyp');
    res.setHeader('Content-Type', row.mime_type);
    res.setHeader('Cache-Control', 'private, max-age=3600');
    res.send(row.content);
  }

  /** Startsidan: att betala, gällande avtal, pågående ärenden och senaste meddelanden. */
  @Get('overview')
  overview(@Portal() p: PortalContext) {
    return withPortal(p, async (client) => {
      const invoices = await invoiceList(client, p);
      const open = invoices.filter((i) => ['unpaid', 'overdue', 'partially_paid'].includes(i.state));
      const next = [...open].sort((a, b) => a.dueDate.localeCompare(b.dueDate))[0] ?? null;
      return {
        toPayOre: open.reduce((s, i) => s + i.balanceOre, 0),
        overdueCount: open.filter((i) => i.state === 'overdue').length,
        nextInvoice: next,
        contracts: (await contractList(client, p)).filter((k) => k.state !== 'ended'),
        openCases: (await caseList(client, p)).filter((c) => !['done', 'closed', 'cancelled'].includes(c.status)),
        messages: (await messageList(client, p)).slice(0, 3),
        notices: await tenantNotices(client, p.companyId, p.customerId, today()),
      };
    });
  }

  // ------------------------------------------------------------- avier

  @Get('invoices')
  invoices(@Portal() p: PortalContext) {
    return withPortal(p, (client) => invoiceList(client, p));
  }

  @Get('invoices/:id/pdf')
  async invoicePdf(@Portal() p: PortalContext, @Param('id', ParseUUIDPipe) id: string, @Res() res: Response) {
    const d = await withPortal(p, async (client) => {
      await ownRow(client, `select 1 from invoice where id = $1 and customer_id = $2 and company_id = $3 and status = 'issued'`, [id, p.customerId, p.companyId], 'Avin finns inte');
      return loadInvoice(client, id);
    });
    const buf = await renderInvoicePdf(d);
    const name = { rent_notice: 'hyresavi', invoice: 'faktura', credit_note: 'kreditfaktura' }[d.kind as string] ?? 'faktura';
    sendPdf(res, buf, `${name}-${d.invoiceNr}.pdf`);
  }

  // ------------------------------------------------------------- avtal och nycklar

  @Get('contracts')
  contracts(@Portal() p: PortalContext) {
    return withPortal(p, async (client) => ({ contracts: await contractList(client, p), keys: await keyList(client, p) }));
  }

  @Get('contracts/:id/pdf')
  async contractPdf(@Portal() p: PortalContext, @Param('id', ParseUUIDPipe) id: string, @Res() res: Response) {
    await withPortal(p, (client) => ownContract(client, p, id));
    const data = await new ContractsController().get(portalRequestContext(p), id);
    const responsibility = await withPortal(p, (client) => responsibilityPdfData(client, id));
    sendPdf(res, await renderContractPdf({ ...data, responsibility }), `hyresavtal-${data.contractNr}.pdf`);
  }

  @Get('contracts/:id/gransdragning.pdf')
  async responsibilityPdf(@Portal() p: PortalContext, @Param('id', ParseUUIDPipe) id: string, @Res() res: Response) {
    const data = await withPortal(p, async (client) => {
      await ownContract(client, p, id);
      return responsibilityPdfData(client, id);
    });
    if (!data.items.length) throw new NotFoundException('Avtalet har ingen gränsdragningslista');
    sendPdf(res, await renderResponsibilityPdf(data), `gransdragningslista-${data.contractNr}.pdf`);
  }

  @Get('keys/:id/pdf')
  async keyPdf(@Portal() p: PortalContext, @Param('id', ParseUUIDPipe) id: string, @Res() res: Response) {
    const data = await withPortal(p, async (client) => {
      await ownRow(client, `select 1 from key_receipt where id = $1 and customer_id = $2 and company_id = $3 and voided_at is null`, [id, p.customerId, p.companyId], 'Kvittensen finns inte');
      const r = await receiptDetail(client, id);
      const company = (
        await client.query(`select name, org_nr as "orgNr", address_line as "addressLine", postal_code as "postalCode", city from company where id = $1`, [p.companyId])
      ).rows[0];
      const obj = r.objectId ? (await client.query('select address_line from rental_object where id = $1', [r.objectId])).rows[0] : null;
      return { kind: 'handout', company, receipt: { ...r, addressLine: obj?.address_line ?? null }, lines: r.lines, returns: r.returns } as const;
    });
    sendPdf(res, await renderKeyReceipt(data), `nyckelkvittens-${data.receipt.receiptNr}.pdf`);
  }

  // ------------------------------------------------------------- felanmälan

  @Get('cases')
  cases(@Portal() p: PortalContext) {
    return withPortal(p, (client) => caseList(client, p));
  }

  /** Det som behövs för formuläret: hyresgästens egna objekt och bolagets text. */
  @Get('cases/form')
  caseForm(@Portal() p: PortalContext) {
    return withPortal(p, async (client) => {
      const settings = await portalSettings(client, p.companyId);
      const wo = await getSettings(client, p.companyId);
      return {
        enabled: settings.allowFaultReports,
        intro: wo.formIntro,
        objects: await ownObjects(client, p),
        categories: CATEGORY.map((c) => ({ value: c, label: CATEGORY_LABEL[c] })),
      };
    });
  }

  @Get('cases/:id')
  caseDetail(@Portal() p: PortalContext, @Param('id', ParseUUIDPipe) id: string) {
    return withPortal(p, async (client) => {
      await ownCase(client, p, id);
      return { id, ...(await reporterView(client, id)) };
    });
  }

  @Post('cases')
  @HttpCode(201)
  @UseInterceptors(FilesInterceptor('photos', MAX_PHOTOS, { limits: { fileSize: MAX_PHOTO_BYTES, fields: 20 } }))
  async createCase(@Portal() p: PortalContext, @Body() body: unknown, @Req() req: Request, @UploadedFiles() files: Express.Multer.File[] = []) {
    const v = parse(caseSchema, body);
    await limitOrThrow(`portal-case:${p.accountId}`, 10, 60 * 60_000);
    if (looksLikeSpam(`${v.title} ${v.description ?? ''}`)) throw new BadRequestException('Meddelandet innehåller för många länkar');
    return withPortal(p, async (client) => {
      const settings = await portalSettings(client, p.companyId);
      if (!settings.allowFaultReports) throw new ForbiddenException('Felanmälan på Mina sidor är avstängd. Kontakta din hyresvärd.');
      const objects = await ownObjects(client, p);
      if (!objects.length) throw new BadRequestException('Du har inget gällande avtal att göra felanmälan på. Kontakta din hyresvärd.');
      const obj = v.objectId ? objects.find((o) => o.id === v.objectId) : objects.length === 1 ? objects[0] : null;
      if (v.objectId && !obj) throw new BadRequestException('Välj en av dina lägenheter eller lokaler');
      if (!obj) throw new BadRequestException('Välj vilken lägenhet eller lokal felet gäller');
      const cu = await ownCustomer(client, p);
      const priority = v.urgent ? 'high' : 'normal';
      const form = (await client.query('select default_assignee_user_id from fault_form where property_id = $1', [obj.propertyId])).rows[0];
      const nr = await nextOrderNr(client, p.companyId);
      const row = (
        await client.query(
          `insert into work_order (company_id, order_nr, source, property_id, object_id, customer_id, title, description, category, location,
             priority, reporter_name, reporter_email, reporter_phone, master_key_ok, access_note, assignee_user_id, due_date, reporter_ip)
           values ($1, $2, 'portal', $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18) returning id`,
          [
            p.companyId, nr, obj.propertyId, obj.id, p.customerId, v.title, v.description || null, v.category, v.location || null, priority,
            cu.name, p.email, cu.phone || null, v.masterKeyOk, v.accessNote || null, form?.default_assignee_user_id ?? null,
            suggestedDueDate(priority, today()), (req.ip ?? '').slice(0, 64) || null,
          ],
        )
      ).rows[0] as { id: string };
      await addEvent(client, p.companyId, row.id, 'created', `Felanmälan via Mina sidor${v.urgent ? ' (markerad som brådskande av hyresgästen)' : ''}`, { authorLabel: cu.name });
      const n = await savePhotos(client, p.companyId, row.id, files, 'Från hyresgästen');
      if (n) await addEvent(client, p.companyId, row.id, 'photo', n === 1 ? '1 bild bifogad av hyresgästen' : `${n} bilder bifogade av hyresgästen`, { authorLabel: cu.name });

      const d = (await loadDetail(client, row.id))!;
      const wo = await getSettings(client, p.companyId);
      const to = new Set(emailList(wo.notifyEmails));
      if (d.assigneeEmail) to.add(d.assigneeEmail);
      const mail = newReportMail(d, caseLink(req, d.id));
      for (const addr of to) await mailAndLog(client, p.companyId, d, addr, mail.subject, mail.text, 'Besked om ny felanmälan');
      return { id: row.id, orderNr: nr };
    });
  }

  @Post('cases/:id/messages')
  @HttpCode(201)
  async caseMessage(@Portal() p: PortalContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown, @Req() req: Request) {
    const v = parse(messageSchema, body);
    await limitOrThrow(`portal-msg:${p.accountId}`, 20, 60 * 60_000);
    if (looksLikeSpam(v.body)) throw new BadRequestException('Meddelandet innehåller för många länkar');
    return withPortal(p, async (client) => {
      await ownCase(client, p, id);
      const d = (await loadDetail(client, id))!;
      if (d.status === 'closed' || d.status === 'cancelled') throw new BadRequestException('Ärendet är avslutat. Gör en ny felanmälan om felet finns kvar.');
      const cu = await ownCustomer(client, p);
      await addEvent(client, p.companyId, id, 'reporter_comment', v.body, { visibility: 'reporter', authorLabel: cu.name });
      if (d.assigneeEmail) {
        await mailAndLog(
          client, p.companyId, d, d.assigneeEmail,
          `Ärende ${d.orderNr}: nytt meddelande från hyresgästen`,
          `${cu.name} skrev om ärende ${d.orderNr} (${d.title}) på Mina sidor:\n\n${v.body}\n\n${caseLink(req, d.id)}`,
          'Besked till ansvarig',
        );
      }
      return { id, ...(await reporterView(client, id)) };
    });
  }

  // ------------------------------------------------------------- meddelanden

  @Get('messages')
  messages(@Portal() p: PortalContext) {
    return withPortal(p, (client) => messageList(client, p));
  }

  /** Anslagstavlan: bolagets anslag och anslag för fastigheter där hyresgästen hyr. */
  @Get('notices')
  notices(@Portal() p: PortalContext) {
    return withPortal(p, (client) => tenantNotices(client, p.companyId, p.customerId, today()));
  }

  @Post('messages/:id/read')
  @HttpCode(200)
  async markRead(@Portal() p: PortalContext, @Param('id', ParseUUIDPipe) id: string) {
    return withPortal(p, async (client) => {
      const r = await client.query(
        `update message_recipient set read_at = coalesce(read_at, now())
         where id = $1 and customer_id = $2 and company_id = $3 and channel = 'portal'`,
        [id, p.customerId, p.companyId],
      );
      if (!r.rowCount) throw new NotFoundException('Meddelandet finns inte');
      return { ok: true, unreadMessages: await unreadCount(client, p) };
    });
  }

  // ------------------------------------------------------------- uppgifter

  @Get('profile')
  profile(@Portal() p: PortalContext) {
    return withPortal(p, async (client) => profileView(client, p));
  }

  @Patch('profile')
  updateProfile(@Portal() p: PortalContext, @Body() body: unknown) {
    const v = parse(profileSchema, body);
    return withPortal(p, async (client) => {
      const settings = await portalSettings(client, p.companyId);
      if (!settings.allowContactUpdate) throw new ForbiddenException('Kontakta din hyresvärd för att ändra dina uppgifter.');
      const sets: string[] = [];
      const args: unknown[] = [p.customerId, p.companyId];
      if (v.email !== undefined) {
        args.push(v.email.toLowerCase());
        sets.push(`email = $${args.length}`);
      }
      if (v.phone !== undefined) {
        args.push(v.phone || null);
        sets.push(`phone = $${args.length}`);
      }
      if (sets.length) await client.query(`update customer set ${sets.join(', ')} where id = $1 and company_id = $2`, args);
      return profileView(client, p);
    });
  }
}

// ---------------------------------------------------------------------
// Frågor. Alla filtrerar på hyresgästens kund och bolag.
// ---------------------------------------------------------------------

function sendPdf(res: Response, buf: Buffer, name: string) {
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `inline; filename="${name}"`);
  res.setHeader('Cache-Control', 'private, no-store');
  res.send(buf);
}

async function ownRow(client: PoolClient, sql: string, args: unknown[], notFound: string) {
  const r = await client.query(sql, args);
  if (!r.rowCount) throw new NotFoundException(notFound);
}

async function ownCustomer(client: PoolClient, p: PortalContext) {
  const r = (
    await client.query(
      `select name, customer_nr as "customerNr", kind, email, phone, address_line as "addressLine", care_of as "careOf",
              postal_code as "postalCode", city, delivery_method as "deliveryMethod"
       from customer where id = $1 and company_id = $2`,
      [p.customerId, p.companyId],
    )
  ).rows[0];
  if (!r) throw new NotFoundException('Kunden finns inte');
  return r as { name: string; customerNr: number; kind: string; email: string | null; phone: string | null; addressLine: string | null; careOf: string | null; postalCode: string | null; city: string | null; deliveryMethod: string };
}

async function ownContract(client: PoolClient, p: PortalContext, id: string) {
  await ownRow(client, `select 1 from contract k where k.id = $1 and k.customer_id = $2 and k.company_id = $3 and ${VISIBLE_CONTRACTS}`, [id, p.customerId, p.companyId], 'Avtalet finns inte');
}

async function ownCase(client: PoolClient, p: PortalContext, id: string) {
  await ownRow(client, `select 1 from work_order where id = $1 and customer_id = $2 and company_id = $3 and source in ('portal', 'form')`, [id, p.customerId, p.companyId], 'Ärendet finns inte');
}

async function invoiceList(client: PoolClient, p: PortalContext) {
  const { rows } = await client.query(
    `select i.id, i.kind, i.invoice_nr::float as "invoiceNr", i.ocr, i.invoice_date::text as "invoiceDate", i.due_date::text as "dueDate",
            i.period_from::text as "periodFrom", i.period_to::text as "periodTo", i.status,
            i.total_ore::float as "totalOre", b.paid_ore::float as "paidOre", b.credited_ore::float as "creditedOre", b.balance_ore::float as "balanceOre",
            coalesce((select string_agg(distinct o.object_nr, ', ') from invoice_line l join rental_object o on o.id = l.object_id where l.invoice_id = i.id), '') as objects,
            ${AUTOGIRO_SQL} as autogiro
     from invoice i join invoice_balance b on b.invoice_id = i.id
     where i.customer_id = $1 and i.company_id = $2 and i.status = 'issued'
     order by i.invoice_date desc, i.invoice_nr desc
     limit 200`,
    [p.customerId, p.companyId],
  );
  const t = today();
  return rows.map((r) => ({ ...r, state: paymentState(r, t) })) as {
    id: string; kind: string; invoiceNr: number; ocr: string | null; invoiceDate: string; dueDate: string; periodFrom: string | null; periodTo: string | null;
    totalOre: number; paidOre: number; creditedOre: number; balanceOre: number; objects: string; autogiro: boolean; state: string;
  }[];
}

async function contractList(client: PoolClient, p: PortalContext) {
  const { rows } = await client.query(
    `select k.id, k.contract_nr as "contractNr", k.type, k.status, k.start_date::text as "startDate", k.end_date::text as "endDate",
            k.notice_months as "noticeMonths",
            (select coalesce(sum(l.amount_ore), 0)::float from contract_line l
              where l.contract_id = k.id and l.valid_from <= greatest(k.start_date, current_date) and (l.valid_to is null or l.valid_to >= greatest(k.start_date, current_date))) as "monthlyOre",
            (select coalesce(sum(round(l.amount_ore * l.vat_rate_bp / 10000.0)), 0)::float from contract_line l
              where l.contract_id = k.id and l.valid_from <= greatest(k.start_date, current_date) and (l.valid_to is null or l.valid_to >= greatest(k.start_date, current_date))) as "monthlyVatOre",
            exists (select 1 from contract_responsibility r where r.contract_id = k.id) as "hasResponsibility",
            coalesce((select json_agg(json_build_object('objectNr', o.object_nr, 'type', o.type, 'addressLine', o.address_line, 'apartmentNr', o.apartment_nr,
                                                        'areaM2', o.area_m2::float, 'rooms', o.rooms::float, 'propertyName', pr.name) order by o.object_nr)
                      from contract_object x join rental_object o on o.id = x.object_id join property pr on pr.id = o.property_id
                      where x.contract_id = k.id), '[]') as objects
     from contract k
     where k.customer_id = $1 and k.company_id = $2 and ${VISIBLE_CONTRACTS}
     order by k.start_date desc`,
    [p.customerId, p.companyId],
  );
  const t = today();
  return rows.map((k) => ({
    ...k,
    state: k.endDate && k.endDate < t ? 'ended' : k.startDate > t ? 'upcoming' : k.status === 'terminated' ? 'notice' : 'current',
  })) as { id: string; contractNr: number; type: string; status: string; startDate: string; endDate: string | null; state: string; [k: string]: unknown }[];
}

async function keyList(client: PoolClient, p: PortalContext) {
  const { rows } = await client.query(
    `select r.id, r.receipt_nr as "receiptNr", r.handed_out_on::text as "handedOutOn", o.object_nr as "objectNr", pr.name as "propertyName",
            coalesce((select json_agg(json_build_object('keyNr', coalesce(l.key_nr, k.key_nr), 'kind', k.kind, 'description', coalesce(l.key_description, k.description), 'count', l.count) order by k.key_nr)
                      from key_receipt_line l join key_item k on k.id = l.key_id where l.receipt_id = r.id), '[]') as keys
     from key_receipt r
     join property pr on pr.id = r.property_id
     left join rental_object o on o.id = r.object_id
     where r.customer_id = $1 and r.company_id = $2 and r.recipient_kind = 'tenant' and r.voided_at is null
     order by r.handed_out_on desc`,
    [p.customerId, p.companyId],
  );
  return rows;
}

/** Hyresgästens objekt i avtal som gäller nu eller börjar snart. */
async function ownObjects(client: PoolClient, p: PortalContext) {
  const { rows } = await client.query(
    `select distinct o.id, o.object_nr as "objectNr", o.type, o.address_line as "addressLine", o.apartment_nr as "apartmentNr",
            o.property_id as "propertyId", pr.name as "propertyName"
     from contract k
     join contract_object x on x.contract_id = k.id
     join rental_object o on o.id = x.object_id
     join property pr on pr.id = o.property_id
     where k.customer_id = $1 and k.company_id = $2 and ${VISIBLE_CONTRACTS}
       and (k.end_date is null or k.end_date >= current_date)
       and (x.valid_to is null or x.valid_to >= current_date)
     order by o.object_nr`,
    [p.customerId, p.companyId],
  );
  return rows as { id: string; objectNr: string; type: string; addressLine: string | null; apartmentNr: string | null; propertyId: string; propertyName: string }[];
}

async function caseList(client: PoolClient, p: PortalContext) {
  const { rows } = await client.query(
    `select w.id, w.order_nr as "orderNr", w.title, w.category, w.status, w.created_at as "createdAt", w.done_at as "doneAt",
            w.scheduled_date::text as "scheduledDate", o.object_nr as "objectNr"
     from work_order w left join rental_object o on o.id = w.object_id
     where w.customer_id = $1 and w.company_id = $2 and w.source in ('portal', 'form')
     order by w.created_at desc limit 100`,
    [p.customerId, p.companyId],
  );
  return rows.map((r) => ({
    ...r,
    categoryLabel: CATEGORY_LABEL[r.category as keyof typeof CATEGORY_LABEL] ?? r.category,
    statusLabel: REPORTER_STATUS_LABEL[r.status as Status] ?? r.status,
  })) as { id: string; orderNr: number; title: string; status: string; statusLabel: string; [k: string]: unknown }[];
}

async function messageList(client: PoolClient, p: PortalContext) {
  const { rows } = await client.query(
    `select r.id, r.subject, r.body, coalesce(r.sent_at, r.created_at) as "sentAt", r.read_at as "readAt"
     from message_recipient r
     where r.customer_id = $1 and r.company_id = $2 and r.channel = 'portal' and r.status = 'sent'
     order by coalesce(r.sent_at, r.created_at) desc limit 100`,
    [p.customerId, p.companyId],
  );
  return rows as { id: string; subject: string | null; body: string; sentAt: string; readAt: string | null }[];
}

async function unreadCount(client: PoolClient, p: PortalContext): Promise<number> {
  return (
    await client.query(
      `select count(*)::int as n from message_recipient where customer_id = $1 and company_id = $2 and channel = 'portal' and status = 'sent' and read_at is null`,
      [p.customerId, p.companyId],
    )
  ).rows[0].n;
}

async function profileView(client: PoolClient, p: PortalContext) {
  const c = await ownCustomer(client, p);
  const settings = await portalSettings(client, p.companyId);
  return { ...c, loginEmail: p.email, allowContactUpdate: settings.allowContactUpdate };
}
