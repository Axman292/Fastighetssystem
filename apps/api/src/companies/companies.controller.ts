import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Res,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Response } from 'express';
import { asc, eq } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { giro, normalizeBankgiro, normalizePlusgiro, orgNrSchema, parse, text, withoutDefaults } from '../common/validation';
import { setCompanyIds, withContext } from '../db/db';
import { company } from '../db/schema';
import { inspectLogo, MAX_LOGO_BYTES } from '../billing/company-logo';
import { PREVIEW_KINDS, renderPreviewPdf } from '../billing/invoice-preview';
import { companyInfo, type CompanyInfo } from '../billing/invoice-store';
import {
  Ctx,
  dbContext,
  readableCompanyIds,
  RequestContext,
  requireGroupAdmin,
  requirePermission,
} from '../auth/request-context';

/** Färgerna ett bolag kan få. Samma nycklar finns i databasens check och i webbens globals.css. */
export const COMPANY_COLORS = ['gron', 'terrakotta', 'skiffer', 'guld', 'rosa', 'petrol', 'oliv', 'grafit'] as const;

const companyFields = {
  name: z.string().trim().min(2, 'Ange bolagets namn').max(200),
  orgNr: orgNrSchema,
  vatNr: text.optional,
  addressLine: text.optional,
  postalCode: text.optional,
  city: text.optional,
  bankgiro: giro(normalizeBankgiro, 'Ogiltigt bankgironummer, kontrollera siffrorna (till exempel 5050-1055)'),
  plusgiro: giro(normalizePlusgiro, 'Ogiltigt plusgironummer, kontrollera siffrorna'),
  fiscalYearStart: z.number().int().min(1).max(12).optional(),
  hogiaClientId: text.optional,
  invoiceEmail: z.string().trim().email('Ogiltig e-postadress').nullable().optional().or(z.literal('').transform(() => null)),
  // Namnet som syns som avsändare i mottagarens inkorg. Tomt = bolagets namn.
  emailSenderName: z.string().trim().max(70, 'Högst 70 tecken').nullable().optional().transform((v) => (v === '' ? null : v)),
  fTax: z.boolean().optional(),
  roundToKrona: z.boolean().optional(),
  // Påminnelseavgift i kronor, högst 60 kr enligt förordningen om ersättning för inkassokostnader
  reminderFee: z.number().finite().min(0, 'Kan inte vara negativ').max(60, 'Högst 60 kr är tillåtet').optional(),
  // Avgiften får bara tas ut om den avtalats i förväg (lagen om ersättning för inkassokostnader)
  reminderFeeAgreed: z.boolean().optional(),
  reminderGraceDays: z.number().int().min(0).max(90).optional(),
  reminderDueDays: z.number().int().min(1).max(60).optional(),
  // Dröjsmålsränta i procent per år
  lateInterestRate: z.number().finite().min(0).max(50).optional(),
  // true = referensräntan + marginal enligt räntelagen, false = fast ränta ovan
  lateInterestReference: z.boolean().optional(),
  lateInterestMargin: z.number().finite().min(0).max(50).optional(),
  lateInterestMin: z.number().finite().min(0).max(1000).optional(),
  lateInterestMethod: z.enum(['next_notice', 'invoice']).optional(),
  lateInterestFrom: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Ogiltigt datum').optional(),
  shortName: z.string().trim().max(20, 'Högst 20 tecken').nullable().optional().transform((v) => (v === '' ? null : v)),
  color: z.enum(COMPANY_COLORS).nullable().optional(),
  badDebtAccount: z.string().regex(/^\d{4}$/, 'Ange ett kontonummer med fyra siffror').optional(),
  ...invoiceLayoutFields(),
};

/** Fakturans utseende: accentfärg, logotypens storlek, kontaktuppgifter och standardmeddelande. */
function invoiceLayoutFields() {
  const optionalText = (max: number, message: string) =>
    z.string().trim().max(max, message).nullable().optional().transform((v) => (v === '' ? null : v));
  return {
    invoiceAccent: z
      .string()
      .trim()
      .toLowerCase()
      .refine((v) => v === 'company' || v === 'none' || (COMPANY_COLORS as readonly string[]).includes(v) || /^#[0-9a-f]{6}$/.test(v), 'Välj en färg eller ange en färgkod som #1d6b74')
      .optional(),
    invoiceLogoSize: z.enum(['small', 'medium', 'large']).optional(),
    invoiceShowName: z.boolean().optional(),
    invoicePhone: optionalText(40, 'Högst 40 tecken'),
    invoiceWebsite: optionalText(100, 'Högst 100 tecken'),
    invoiceMessage: optionalText(600, 'Högst 600 tecken'),
    invoiceFooter: optionalText(500, 'Högst 500 tecken'),
  };
}
const previewSchema = z.object({
  kind: z.enum(PREVIEW_KINDS).default('rent_notice'),
  settings: z.object(invoiceLayoutFields()).partial().default({}),
});
/** Kronor och procent från formuläret till öre och baspunkter i databasen. */
function toColumns<T extends { reminderFee?: number; lateInterestRate?: number; lateInterestMargin?: number; lateInterestMin?: number }>(d: T) {
  const { reminderFee, lateInterestRate, lateInterestMargin, lateInterestMin, ...rest } = d;
  return {
    ...rest,
    ...(lateInterestMargin !== undefined ? { lateInterestMarginBp: Math.round(lateInterestMargin * 100) } : {}),
    ...(lateInterestMin !== undefined ? { lateInterestMinOre: Math.round(lateInterestMin * 100) } : {}),
    ...(reminderFee !== undefined ? { reminderFeeOre: Math.round(reminderFee * 100) } : {}),
    ...(lateInterestRate !== undefined ? { lateInterestBp: Math.round(lateInterestRate * 100) } : {}),
  };
}
const createSchema = z.object(companyFields).transform(toColumns);
const updateSchema = withoutDefaults(z.object(companyFields)).partial().extend({ active: z.boolean().optional() }).transform(toColumns);

@Controller('companies')
export class CompaniesController {
  /** Bolag som användaren ser: valt bolag, eller alla i koncernvyn. */
  @Get()
  list(@Ctx() ctx: RequestContext) {
    return withContext(dbContext(ctx), (db) => db.select().from(company).orderBy(asc(company.name)));
  }

  @Get(':id')
  async get(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string) {
    // Ett enskilt bolag får läsas om användaren har tillgång till det, oavsett valt bolag.
    const ids = ctx.access.map((a) => a.companyId);
    const [row] = await withContext(dbContext(ctx, ids), (db) => db.select().from(company).where(eq(company.id, id)));
    if (!row) throw new NotFoundException('Bolaget finns inte');
    return row;
  }

  @Post()
  async create(@Ctx() ctx: RequestContext, @Body() body: unknown) {
    requireGroupAdmin(ctx);
    const data = parse(createSchema, body);
    const id = randomUUID();
    return withContext(dbContext(ctx), async (db, client) => {
      // Det nya bolaget släpps in i kontexten så att det kan läsas tillbaka.
      await setCompanyIds(client, [...readableCompanyIds(ctx), id]);
      // Ett nytt bolag får första färgen som inget annat bolag i koncernen har.
      const used = (await client.query<{ color: string | null }>('select color from company where group_id = $1', [ctx.groupId])).rows.map((r) => r.color);
      const color = data.color ?? COMPANY_COLORS.find((c) => !used.includes(c)) ?? COMPANY_COLORS[used.length % COMPANY_COLORS.length];
      const [row] = await db
        .insert(company)
        .values({ ...data, color, id, groupId: ctx.groupId })
        .returning();
      return row;
    });
  }

  @Patch(':id')
  async update(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    requirePermission(ctx, id, 'company.write');
    const data = parse(updateSchema, body);
    const [row] = await withContext(dbContext(ctx, [id]), (db) =>
      db.update(company).set(data).where(eq(company.id, id)).returning(),
    );
    if (!row) throw new NotFoundException('Bolaget finns inte');
    return row;
  }

  /** Logotypen som bild, för att visa den i webben. */
  @Get(':id/logo')
  async logo(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string, @Res() res: Response) {
    const ids = ctx.access.map((a) => a.companyId);
    const row = await withContext(dbContext(ctx, ids), async (_db, client) =>
      (await client.query('select mime_type, content from company_logo where company_id = $1', [id])).rows[0],
    );
    if (!row) throw new NotFoundException('Bolaget har ingen logotyp');
    res.setHeader('Content-Type', row.mime_type);
    res.setHeader('Cache-Control', 'private, no-cache');
    res.send(row.content);
  }

  /** Laddar upp eller byter logotyp. Den syns direkt på nya PDF:er. */
  @Post(':id/logo')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_LOGO_BYTES } }))
  async uploadLogo(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string, @UploadedFile() file?: Express.Multer.File) {
    requirePermission(ctx, id, 'company.write');
    if (!file?.buffer?.length) throw new BadRequestException('Välj en bildfil');
    let image: ReturnType<typeof inspectLogo>;
    try {
      image = inspectLogo(file.buffer, file.mimetype ?? '');
    } catch (e) {
      throw new BadRequestException((e as Error).message);
    }
    return withContext(dbContext(ctx, [id]), async (db, client) => {
      await client.query(
        `insert into company_logo (company_id, mime_type, width, height, content, updated_at) values ($1, $2, $3, $4, $5, now())
         on conflict (company_id) do update set mime_type = excluded.mime_type, width = excluded.width, height = excluded.height,
           content = excluded.content, updated_at = now()`,
        [id, image.mimeType, image.width, image.height, file.buffer],
      );
      const name = (file.originalname || 'logotyp').slice(0, 200);
      const [row] = await db.update(company).set({ invoiceLogoName: name, invoiceLogoUpdatedAt: new Date() }).where(eq(company.id, id)).returning();
      if (!row) throw new NotFoundException('Bolaget finns inte');
      return row;
    });
  }

  @Delete(':id/logo')
  async deleteLogo(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string) {
    requirePermission(ctx, id, 'company.write');
    return withContext(dbContext(ctx, [id]), async (db, client) => {
      await client.query('delete from company_logo where company_id = $1', [id]);
      const [row] = await db.update(company).set({ invoiceLogoName: null, invoiceLogoUpdatedAt: null }).where(eq(company.id, id)).returning();
      if (!row) throw new NotFoundException('Bolaget finns inte');
      return row;
    });
  }

  /**
   * Exempel-PDF med bolagets uppgifter och logotyp. settings är inställningar som
   * ännu inte sparats, så att förhandsvisningen ändras medan man väljer.
   */
  @Post(':id/invoice-preview')
  async preview(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown, @Res() res: Response) {
    const { kind, settings } = parse(previewSchema, body ?? {});
    const ids = ctx.access.map((a) => a.companyId);
    if (!ids.includes(id)) throw new NotFoundException('Bolaget finns inte');
    const info = await withContext(dbContext(ctx, ids), (_db, client) => companyInfo(client, id));
    if (!info) throw new NotFoundException('Bolaget finns inte');
    const logo = info.logo;
    const merged: CompanyInfo = Object.assign(info, Object.fromEntries(Object.entries(settings).filter(([, v]) => v !== undefined)));
    merged.logo = logo;
    const buf = await renderPreviewPdf(kind, merged);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', 'inline; filename="exempel.pdf"');
    res.setHeader('Cache-Control', 'no-store');
    res.send(buf);
  }
}
