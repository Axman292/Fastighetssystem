import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  HttpCode,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { and, desc, eq, gte, isNull, lt } from 'drizzle-orm';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { dayBefore, today } from '../common/money';
import { parse, withoutDefaults } from '../common/validation';
import { Db, withContext } from '../db/db';
import { rentalObject, rentalObjectPrice, rentalObjectVat } from '../db/schema';
import { Ctx, dbContext, RequestContext, requireCompany, requirePermission } from '../auth/request-context';
import { newObjectSchema, objectSchema, priceSchema, RESIDENTIAL_TYPES, vatSchema } from './property.schemas';
import { checkRenumber, naturalCompare, RenumberObject, RenumberProperty, SHORT_CODE_RE, shortCodes, suggestNumbers } from './renumber';

const LIST_SQL = `
  select o.id, o.company_id as "companyId", c.name as "companyName", o.property_id as "propertyId",
         p.name as "propertyName", p.designation, o.object_nr as "objectNr", o.type,
         o.area_m2::float as "areaM2", o.rooms::float as rooms, o.floor, o.apartment_nr as "apartmentNr",
         o.address_line as "addressLine", o.active,
         (select coalesce(array_agg(h.old_nr order by h.changed_at desc), '{}') from rental_object_nr_history h
           where h.object_id = o.id and h.old_nr <> o.object_nr) as "formerNrs",
         cur.monthly_rent_ore::float as "monthlyRentOre", cur.vat_liable as "vatLiable",
         st.status, st.current_contract_id as "currentContractId", st.current_until::text as "currentUntil",
         st.next_contract_id as "nextContractId", st.next_from::text as "nextFrom",
         tcu.name as "tenantName"
  from rental_object o
  join property p on p.id = o.property_id
  join company c on c.id = o.company_id
  left join rental_object_current cur on cur.object_id = o.id
  left join rental_object_status st on st.object_id = o.id
  -- Join i stället för en delfråga per rad: delfrågan gav en full genomsökning av avtal per objekt (prestanda, QA 2026-12)
  left join contract tk on tk.id = coalesce(st.current_contract_id, st.next_contract_id)
  left join customer tcu on tcu.id = tk.customer_id
  where ($4::uuid is null or o.id = $4) and ($5::text is null or st.status = $5) and ($1::uuid is null or o.property_id = $1)
    and ($2::text is null or o.type = $2)
    and ($3::text is null or o.object_nr ilike '%' || $3 || '%' or o.address_line ilike '%' || $3 || '%'
         or p.name ilike '%' || $3 || '%'
         or exists (select 1 from rental_object_nr_history h where h.object_id = o.id and h.old_nr ilike '%' || $3 || '%'))
  order by p.name, o.object_nr`;

/**
 * Skäl till att ett objekt inte får tas bort. Avtal, fakturor, kostnader och
 * dokument ska finnas kvar i historiken, så då markeras objektet som inaktivt i stället.
 */
const BLOCKERS_SQL = `
  select o.id,
    array_remove(array[
      case when exists (select 1 from contract_object x where x.object_id = o.id)
             or exists (select 1 from contract_line x where x.object_id = o.id)
             or exists (select 1 from contract_charge x where x.object_id = o.id)
           then 'Ingår i ett hyresavtal' end,
      case when exists (select 1 from invoice_line x where x.object_id = o.id) then 'Finns på fakturor' end,
      case when exists (select 1 from supplier_invoice_line x where x.object_id = o.id) then 'Har kostnader från leverantörsfakturor' end,
      case when exists (select 1 from document x where x.entity_type = 'rental_object' and x.entity_id = o.id) then 'Har dokument' end,
      case when exists (select 1 from work_order x where x.object_id = o.id) then 'Har felanmälningar och ärenden' end,
      case when exists (select 1 from key_item x where x.object_id = o.id)
             or exists (select 1 from key_receipt x where x.object_id = o.id) then 'Har nycklar i nyckelregistret' end
    ], null) as reasons
  from rental_object o
  where o.id = any($1::uuid[])`;

async function blockers(client: PoolClient, ids: string[]): Promise<Map<string, string[]>> {
  const { rows } = await client.query<{ id: string; reasons: string[] }>(BLOCKERS_SQL, [ids]);
  return new Map(rows.map((r) => [r.id, r.reasons]));
}

export interface DeleteSummary {
  deleted: { id: string; objectNr: string; propertyName: string }[];
  skipped: {
    id: string;
    objectNr: string;
    propertyName: string;
    reasons: string[];
  }[];
}

const shortCodeSchema = z
  .string()
  .trim()
  .transform((v) => v.toUpperCase())
  .refine((v) => SHORT_CODE_RE.test(v), 'Kortnamnet får bara innehålla bokstäver och siffror, högst 10 tecken');

const renumberPreviewSchema = z.object({
  propertyId: z.string().uuid().optional(),
  /** Kortnamn per fastighet som användaren har ändrat i förhandsvisningen */
  shortCodes: z.record(z.string().uuid(), shortCodeSchema).optional(),
});

const renumberSchema = z.object({
  changes: z.array(z.object({ id: z.string().uuid(), newNr: z.string().max(200) })).max(5000),
  shortCodes: z.record(z.string().uuid(), shortCodeSchema).optional(),
  dryRun: z.boolean().optional(),
});

/** Bolag där användaren får ändra objekt: valt bolag, eller alla med behörighet i koncernvyn. */
function writableCompanies(ctx: RequestContext): string[] {
  if (ctx.activeCompanyId) {
    requirePermission(ctx, ctx.activeCompanyId, 'property.write');
    return [ctx.activeCompanyId];
  }
  const ids = ctx.access.filter((a) => a.permissions.includes('property.write')).map((a) => a.companyId);
  if (!ids.length) throw new ForbiddenException('Du saknar behörighet för detta');
  return ids;
}

async function loadForRenumber(client: PoolClient) {
  const props = (
    await client.query<RenumberProperty & { companyName: string; designation: string }>(
      `select p.id, p.company_id as "companyId", c.name as "companyName", p.name, p.designation,
              p.address_line as "addressLine", p.short_code as "shortCode"
         from property p join company c on c.id = p.company_id
        order by c.name, p.name`,
    )
  ).rows;
  const objects = (
    await client.query<RenumberObject & { active: boolean; formerNrs: string[] }>(
      `select o.id, o.company_id as "companyId", o.property_id as "propertyId", o.object_nr as "objectNr", o.type,
              o.apartment_nr as "apartmentNr", o.address_line as "addressLine", o.description, o.active,
              (select coalesce(array_agg(h.old_nr order by h.changed_at desc), '{}') from rental_object_nr_history h
                where h.object_id = o.id and h.old_nr <> o.object_nr) as "formerNrs"
         from rental_object o`,
    )
  ).rows;
  return { props, objects };
}

@Controller('objects')
export class ObjectsController {
  /**
   * Förslag på nya, logiska objektsnummer (BANK-1001, BANK-P01 ...) för alla objekt
   * i valt bolag, eller i alla bolag användaren får ändra i. Ändrar ingenting.
   */
  @Post('renumber/preview')
  @HttpCode(200)
  async renumberPreview(@Ctx() ctx: RequestContext, @Body() body: unknown) {
    const { propertyId, shortCodes: overrides } = parse(renumberPreviewSchema, body ?? {});
    const companyIds = writableCompanies(ctx);
    return withContext(dbContext(ctx, companyIds), async (_db, client) => {
      const all = await loadForRenumber(client);
      const codes = shortCodes(all.props, overrides);
      const suggestions = new Map(suggestNumbers(all.props, all.objects, overrides).map((s) => [s.id, s]));
      const props = all.props.filter((p) => !propertyId || p.id === propertyId);
      const order = new Map(props.map((p, i) => [p.id, i]));
      const rows = all.objects
        .filter((o) => order.has(o.propertyId))
        .sort((a, b) => order.get(a.propertyId)! - order.get(b.propertyId)! || naturalCompare(a.objectNr, b.objectNr))
        .map((o) => ({
          ...o,
          suggestedNr: suggestions.get(o.id)!.suggestedNr,
          note: suggestions.get(o.id)!.note,
        }));
      return {
        properties: props.filter((p) => rows.some((r) => r.propertyId === p.id)).map((p) => ({ ...p, suggestedShortCode: codes.get(p.id)! })),
        rows,
      };
    });
  }

  /**
   * Byter objektsnummer för många objekt i en transaktion. Det gamla numret sparas
   * i historiken (trigger i databasen). Med dryRun kontrolleras bara listan.
   */
  @Post('renumber')
  @HttpCode(200)
  async renumber(@Ctx() ctx: RequestContext, @Body() body: unknown) {
    const { changes, shortCodes: codes, dryRun } = parse(renumberSchema, body);
    const companyIds = writableCompanies(ctx);
    return withContext(dbContext(ctx, companyIds), async (_db, client) => {
      const { props, objects } = await loadForRenumber(client);
      const current = new Map(objects.map((o) => [o.id, o.objectNr]));
      const real = changes.map((c) => ({ id: c.id, newNr: c.newNr.trim() })).filter((c) => !current.has(c.id) || current.get(c.id) !== c.newNr);
      const problems = checkRenumber(objects, real);
      const knownProps = new Set(props.map((p) => p.id));
      for (const id of Object.keys(codes ?? {})) {
        if (!knownProps.has(id))
          problems.push({
            id,
            message: 'Fastigheten finns inte, eller så saknar du behörighet att ändra den',
          });
      }
      if (problems.length || dryRun)
        return {
          changed: problems.length ? 0 : real.length,
          problems,
          applied: false,
        };
      await client.query('set constraints rental_object_company_id_object_nr_key deferred');
      if (real.length) {
        await client.query(
          `update rental_object o set object_nr = c.nr
             from unnest($1::uuid[], $2::text[]) as c(id, nr)
            where o.id = c.id`,
          [real.map((c) => c.id), real.map((c) => c.newNr)],
        );
      }
      for (const [id, code] of Object.entries(codes ?? {})) {
        await client.query('update property set short_code = $2 where id = $1 and short_code is distinct from $2', [id, code]);
      }
      // Kontrollera unikheten innan transaktionen avslutas så att felet blir begripligt
      await client.query('set constraints rental_object_company_id_object_nr_key immediate');
      return { changed: real.length, problems: [], applied: true };
    });
  }

  /**
   * Tar bort alla inaktiva objekt som saknar historik, i valt bolag eller i alla bolag
   * användaren får ändra i (koncernvyn). Objekt med avtal, fakturor m.m. hoppas över
   * och redovisas med skäl. Med dryRun visas bara vad som skulle hända.
   */
  @Post('delete-inactive')
  @HttpCode(200)
  async deleteInactive(@Ctx() ctx: RequestContext, @Body() body: unknown): Promise<DeleteSummary> {
    const { propertyId, dryRun } = parse(
      z.object({
        propertyId: z.string().uuid().optional(),
        dryRun: z.boolean().optional(),
      }),
      body ?? {},
    );
    let companyIds: string[];
    if (ctx.activeCompanyId) {
      requirePermission(ctx, ctx.activeCompanyId, 'property.write');
      companyIds = [ctx.activeCompanyId];
    } else {
      companyIds = ctx.access.filter((a) => a.permissions.includes('property.write')).map((a) => a.companyId);
      if (!companyIds.length) throw new ForbiddenException('Du saknar behörighet för detta');
    }
    return withContext(dbContext(ctx, companyIds), async (_db, client) => {
      const { rows } = await client.query<{
        id: string;
        objectNr: string;
        propertyName: string;
      }>(
        `select o.id, o.object_nr as "objectNr", p.name as "propertyName"
           from rental_object o join property p on p.id = o.property_id
          where not o.active and ($1::uuid is null or o.property_id = $1)
          order by p.name, o.object_nr`,
        [propertyId ?? null],
      );
      const reasons = await blockers(
        client,
        rows.map((r) => r.id),
      );
      const summary: DeleteSummary = { deleted: [], skipped: [] };
      for (const r of rows) {
        const why = reasons.get(r.id) ?? [];
        if (why.length) summary.skipped.push({ ...r, reasons: why });
        else summary.deleted.push(r);
      }
      if (!dryRun && summary.deleted.length) {
        await client.query('delete from rental_object where id = any($1::uuid[])', [summary.deleted.map((r) => r.id)]);
      }
      return summary;
    });
  }

  @Get()
  list(
    @Ctx() ctx: RequestContext,
    @Query('propertyId') propertyId?: string,
    @Query('type') type?: string,
    @Query('q') q?: string,
    @Query('status') status?: string,
  ) {
    if (propertyId && !/^[0-9a-f-]{36}$/i.test(propertyId)) throw new BadRequestException('Ogiltig fastighet');
    // När en fastighet anges får alla bolag användaren har tillgång till läsas.
    const ids = propertyId ? ctx.access.map((a) => a.companyId) : undefined;
    return withContext(dbContext(ctx, ids), async (_db, client) =>
      (await client.query(LIST_SQL, [propertyId ?? null, type || null, q?.trim() || null, null, status || null])).rows,
    );
  }

  /** Skapar ett objekt med startdatum för hyra och momsstatus. */
  @Post()
  create(@Ctx() ctx: RequestContext, @Body() body: unknown) {
    const companyId = requireCompany(ctx, 'property.write');
    const { monthlyRent, rentValidFrom, vatLiable, ...data } = parse(newObjectSchema, body);
    const from = rentValidFrom ?? today();
    if (vatLiable && RESIDENTIAL_TYPES.has(data.type)) {
      throw new BadRequestException('Bostäder kan inte vara momspliktiga');
    }
    return withContext(dbContext(ctx), async (db) => {
      const [obj] = await db.insert(rentalObject).values({ ...data, companyId }).returning();
      if (monthlyRent !== undefined) {
        await db.insert(rentalObjectPrice).values({
          companyId,
          objectId: obj.id,
          monthlyRentOre: monthlyRent,
          validFrom: from,
          reason: 'Ursprunglig hyra',
        });
      }
      await db.insert(rentalObjectVat).values({ companyId, objectId: obj.id, vatLiable: !!vatLiable, validFrom: from });
      return obj;
    });
  }

  @Get(':id')
  async get(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string) {
    return withContext(dbContext(ctx, ctx.access.map((a) => a.companyId)), async (db, client) => {
      const { rows } = await client.query(LIST_SQL, [null, null, null, id, null]);
      if (!rows[0]) throw new NotFoundException('Objektet finns inte');
      const prices = await db
        .select()
        .from(rentalObjectPrice)
        .where(eq(rentalObjectPrice.objectId, id))
        .orderBy(desc(rentalObjectPrice.validFrom));
      const vat = await db
        .select()
        .from(rentalObjectVat)
        .where(eq(rentalObjectVat.objectId, id))
        .orderBy(desc(rentalObjectVat.validFrom));
      const [details] = await db.select().from(rentalObject).where(eq(rentalObject.id, id));
      return { ...rows[0], buildingId: details.buildingId, description: details.description, prices, vat };
    });
  }

  @Patch(':id')
  async update(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    requireCompany(ctx, 'property.write');
    const patch = parse(withoutDefaults(objectSchema).partial().extend({ active: z.boolean().optional() }), body);
    return withContext(dbContext(ctx), async (db, client) => {
      if (patch.type && RESIDENTIAL_TYPES.has(patch.type)) await assertNoVat(client, id);
      const [row] = await db.update(rentalObject).set(patch).where(eq(rentalObject.id, id)).returning();
      if (!row) throw new NotFoundException('Objektet finns inte i valt bolag');
      return row;
    });
  }

  /** Skäl till att objektet inte kan tas bort. Tom lista betyder att det går. */
  @Get(':id/delete-check')
  async deleteCheck(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string) {
    return withContext(
      dbContext(
        ctx,
        ctx.access.map((a) => a.companyId),
      ),
      async (_db, client) => {
        const reasons = (await blockers(client, [id])).get(id);
        if (!reasons) throw new NotFoundException('Objektet finns inte');
        return { reasons };
      },
    );
  }

  /** Tar bort ett objekt som saknar avtal, fakturor och annan historik som ska sparas. */
  @Delete(':id')
  @HttpCode(204)
  async remove(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string) {
    requireCompany(ctx, 'property.write');
    await withContext(dbContext(ctx), async (_db, client) => {
      const reasons = (await blockers(client, [id])).get(id);
      if (!reasons) throw new NotFoundException('Objektet finns inte i valt bolag');
      if (reasons.length) {
        throw new ConflictException(`Objektet kan inte tas bort: ${reasons.join(', ').toLowerCase()}. Markera det som inaktivt i stället.`);
      }
      await client.query('delete from rental_object where id = $1', [id]);
    });
  }

  /**
   * Ny hyra från ett datum. Den hyra som gällde dessförinnan avslutas dagen före.
   * Historiken skrivs aldrig över.
   */
  @Post(':id/prices')
  addPrice(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const companyId = requireCompany(ctx, 'property.write');
    const data = parse(priceSchema, body);
    return withContext(dbContext(ctx), async (db) => {
      await closePrevious(db, rentalObjectPrice, id, data.validFrom, 'hyra');
      const [row] = await db
        .insert(rentalObjectPrice)
        .values({ companyId, objectId: id, monthlyRentOre: data.monthlyRent, validFrom: data.validFrom, reason: data.reason })
        .returning();
      return row;
    });
  }

  /** Ändrad momsstatus från ett datum, till exempel vid frivillig skattskyldighet. */
  @Post(':id/vat')
  addVat(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const companyId = requireCompany(ctx, 'property.write');
    const data = parse(vatSchema, body);
    return withContext(dbContext(ctx), async (db) => {
      await closePrevious(db, rentalObjectVat, id, data.validFrom, 'momsstatus');
      const [row] = await db
        .insert(rentalObjectVat)
        .values({ companyId, objectId: id, vatLiable: data.vatLiable, validFrom: data.validFrom, note: data.note })
        .returning();
      return row;
    });
  }
}

async function closePrevious(
  db: Db,
  table: typeof rentalObjectPrice | typeof rentalObjectVat,
  objectId: string,
  validFrom: string,
  what: string,
) {
  const later = await db
    .select({ validFrom: table.validFrom })
    .from(table)
    .where(and(eq(table.objectId, objectId), gte(table.validFrom, validFrom)));
  if (later.length) {
    throw new ConflictException(`Det finns redan en ${what} från ${later[0].validFrom}. Välj ett senare datum.`);
  }
  await db
    .update(table)
    .set({ validTo: dayBefore(validFrom) })
    .where(and(eq(table.objectId, objectId), lt(table.validFrom, validFrom), isNull(table.validTo)));
}

async function assertNoVat(client: PoolClient, objectId: string) {
  const { rows } = await client.query(
    `select 1 from rental_object_vat where object_id = $1 and vat_liable
       and (valid_to is null or valid_to >= current_date)`,
    [objectId],
  );
  if (rows.length) throw new BadRequestException('Objektet är momspliktigt och kan inte bli en bostad');
}
