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
  Put,
  Res,
} from '@nestjs/common';
import type { Response } from 'express';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { parse } from '../common/validation';
import { withContext } from '../db/db';
import { Ctx, dbContext, RequestContext, requireCompany } from '../auth/request-context';
import { TEMPLATES as CONTRACT_TEMPLATES } from '../contracts/contract-pdf';
import { renderResponsibilityPdf, ResponsibilityPdfData } from './responsibility-pdf';
import { PARTY, ResponsibilityItem, STANDARD_BY_KEY, STANDARDS } from './standards';

const PERMISSION = 'contract.write';
const CONTRACT_TYPES = ['residential', 'commercial', 'parking', 'storage', 'other'] as const;

const party = z.enum(PARTY).nullable().optional().transform((v) => v ?? null);
const itemSchema = z.object({
  category: z.string().trim().min(1, 'Ange rubrik').max(100),
  item: z.string().trim().min(1, 'Ange vad raden gäller').max(200),
  operation: party,
  maintenance: party,
  note: z
    .string()
    .trim()
    .max(500)
    .nullable()
    .optional()
    .transform((v) => v || null),
});
const itemsSchema = z.object({ items: z.array(itemSchema).max(300, 'Högst 300 rader') });

const templateSchema = z.object({
  name: z.string().trim().min(1, 'Ange namn').max(100),
  contractType: z.enum(CONTRACT_TYPES).nullable().optional().transform((v) => v ?? null),
  description: z
    .string()
    .trim()
    .max(500)
    .nullable()
    .optional()
    .transform((v) => v || null),
  isDefault: z.boolean().optional().default(false),
  /** Kopiera rader från en inbyggd lista, en annan mall eller ett avtal. Annars tom. */
  fromStandard: z.string().max(40).optional(),
  fromTemplateId: z.string().uuid().optional(),
  fromContractId: z.string().uuid().optional(),
});
const templateUpdateSchema = z.object({
  name: z.string().trim().min(1, 'Ange namn').max(100).optional(),
  contractType: z.enum(CONTRACT_TYPES).nullable().optional(),
  description: z
    .string()
    .trim()
    .max(500)
    .nullable()
    .optional()
    .transform((v) => (v === undefined ? undefined : v || null)),
  isDefault: z.boolean().optional(),
  active: z.boolean().optional(),
});
const applySchema = z
  .object({
    standard: z.string().max(40).optional(),
    templateId: z.string().uuid().optional(),
    mode: z.enum(['replace', 'append']).default('replace'),
  })
  .refine((v) => !!v.standard !== !!v.templateId, { message: 'Välj en mall', path: ['templateId'] });

const ITEM_COLS = `category, item, operation, maintenance, note`;

const TEMPLATE_SELECT = `
  select t.id, t.company_id as "companyId", co.name as "companyName", t.name, t.contract_type as "contractType",
         t.description, t.is_default as "isDefault", t.active, t.updated_at as "updatedAt",
         (select count(*) from responsibility_template_item i where i.template_id = t.id)::int as "itemCount"
  from responsibility_template t join company co on co.id = t.company_id`;

async function readItems(client: PoolClient, table: 'responsibility_template_item' | 'contract_responsibility', col: 'template_id' | 'contract_id', id: string) {
  const { rows } = await client.query(`select ${ITEM_COLS} from ${table} where ${col} = $1 order by position, created_at`, [id]);
  return rows as ResponsibilityItem[];
}

async function writeItems(
  client: PoolClient,
  table: 'responsibility_template_item' | 'contract_responsibility',
  col: 'template_id' | 'contract_id',
  id: string,
  companyId: string,
  items: ResponsibilityItem[],
) {
  await client.query(`delete from ${table} where ${col} = $1`, [id]);
  if (!items.length) return;
  await client.query(
    `insert into ${table} (company_id, ${col}, position, ${ITEM_COLS})
     select $1, $2, x.ord, x.category, x.item, x.operation, x.maintenance, x.note
     from rows from (jsonb_to_recordset($3::jsonb) as (category text, item text, operation text, maintenance text, note text))
          with ordinality as x(category, item, operation, maintenance, note, ord)`,
    [companyId, id, JSON.stringify(items)],
  );
}

async function contractHead(client: PoolClient, id: string) {
  const { rows } = await client.query(
    `select k.id, k.company_id as "companyId", k.contract_nr as "contractNr", k.type, k.status
     from contract k where k.id = $1`,
    [id],
  );
  if (!rows[0]) throw new NotFoundException('Avtalet finns inte');
  return rows[0] as { id: string; companyId: string; contractNr: number; type: string; status: string };
}

/** Gränsdragningslistan per avtal och bolagets mallar. */
@Controller()
export class ResponsibilityController {
  // -------------------------------------------------------------------
  // Mallar
  // -------------------------------------------------------------------

  /** De inbyggda listorna att utgå från. */
  @Get('responsibility/standards')
  standards() {
    return STANDARDS.map((s) => ({ ...s, itemCount: s.items.length }));
  }

  @Get('responsibility/templates')
  templates(@Ctx() ctx: RequestContext) {
    return withContext(dbContext(ctx), async (_db, client) => (await client.query(`${TEMPLATE_SELECT} order by co.name, t.name`)).rows);
  }

  @Get('responsibility/templates/:id')
  template(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string) {
    return withContext(dbContext(ctx), (_db, client) => templateDetail(client, id));
  }

  @Post('responsibility/templates')
  createTemplate(@Ctx() ctx: RequestContext, @Body() body: unknown) {
    const companyId = requireCompany(ctx, PERMISSION);
    const d = parse(templateSchema, body);
    if (d.isDefault && !d.contractType) throw new BadRequestException('En förvald mall måste ha en avtalstyp');
    return withContext(dbContext(ctx), async (_db, client) => {
      let items: ResponsibilityItem[] = [];
      if (d.fromStandard) {
        const s = STANDARD_BY_KEY.get(d.fromStandard);
        if (!s) throw new BadRequestException('Okänd standardlista');
        items = s.items;
      } else if (d.fromTemplateId) {
        const src = await client.query('select 1 from responsibility_template where id = $1 and company_id = $2', [d.fromTemplateId, companyId]);
        if (!src.rowCount) throw new BadRequestException('Mallen finns inte i bolaget');
        items = await readItems(client, 'responsibility_template_item', 'template_id', d.fromTemplateId);
      } else if (d.fromContractId) {
        const k = await contractHead(client, d.fromContractId);
        if (k.companyId !== companyId) throw new BadRequestException('Avtalet hör till ett annat bolag');
        items = await readItems(client, 'contract_responsibility', 'contract_id', d.fromContractId);
      }
      if (d.isDefault) await clearDefault(client, companyId, d.contractType!);
      try {
        const { rows } = await client.query(
          `insert into responsibility_template (company_id, name, contract_type, description, is_default) values ($1, $2, $3, $4, $5) returning id`,
          [companyId, d.name, d.contractType, d.description, d.isDefault],
        );
        await writeItems(client, 'responsibility_template_item', 'template_id', rows[0].id, companyId, items);
        return templateDetail(client, rows[0].id);
      } catch (e) {
        if ((e as { code?: string }).code === '23505') throw new ConflictException(`Det finns redan en mall som heter ${d.name}`);
        throw e;
      }
    });
  }

  @Patch('responsibility/templates/:id')
  updateTemplate(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const companyId = requireCompany(ctx, PERMISSION);
    const d = parse(templateUpdateSchema, body);
    return withContext(dbContext(ctx), async (_db, client) => {
      const cur = (await client.query('select contract_type as "contractType", is_default as "isDefault" from responsibility_template where id = $1 and company_id = $2', [id, companyId])).rows[0];
      if (!cur) throw new NotFoundException('Mallen finns inte i valt bolag');
      const type = d.contractType === undefined ? cur.contractType : d.contractType;
      const isDefault = (d.isDefault ?? cur.isDefault) && d.active !== false;
      if (isDefault && !type) throw new BadRequestException('En förvald mall måste ha en avtalstyp');
      if (isDefault) await clearDefault(client, companyId, type, id);
      const changes: [string, unknown][] = [['is_default', isDefault]];
      if (d.name !== undefined) changes.push(['name', d.name]);
      if (d.contractType !== undefined) changes.push(['contract_type', d.contractType]);
      if (d.description !== undefined) changes.push(['description', d.description]);
      if (d.active !== undefined) changes.push(['active', d.active]);
      try {
        await client.query(`update responsibility_template set ${changes.map(([c], i) => `${c} = $${i + 2}`).join(', ')} where id = $1`, [id, ...changes.map(([, v]) => v)]);
      } catch (e) {
        if ((e as { code?: string }).code === '23505') throw new ConflictException(`Det finns redan en mall som heter ${d.name}`);
        throw e;
      }
      return templateDetail(client, id);
    });
  }

  @Put('responsibility/templates/:id/items')
  saveTemplateItems(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const companyId = requireCompany(ctx, PERMISSION);
    const d = parse(itemsSchema, body);
    return withContext(dbContext(ctx), async (_db, client) => {
      const cur = await client.query('select 1 from responsibility_template where id = $1 and company_id = $2 for update', [id, companyId]);
      if (!cur.rowCount) throw new NotFoundException('Mallen finns inte i valt bolag');
      await writeItems(client, 'responsibility_template_item', 'template_id', id, companyId, d.items);
      await client.query('update responsibility_template set updated_at = now() where id = $1', [id]);
      return templateDetail(client, id);
    });
  }

  /** Tar bort en mall. Avtal som fått rader från mallen behåller sina rader. */
  @Delete('responsibility/templates/:id')
  @HttpCode(204)
  async deleteTemplate(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string) {
    const companyId = requireCompany(ctx, PERMISSION);
    await withContext(dbContext(ctx), async (_db, client) => {
      const { rowCount } = await client.query('delete from responsibility_template where id = $1 and company_id = $2', [id, companyId]);
      if (!rowCount) throw new NotFoundException('Mallen finns inte i valt bolag');
    });
  }

  // -------------------------------------------------------------------
  // Listan på avtalet
  // -------------------------------------------------------------------

  @Get('contracts/:id/responsibility')
  forContract(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string) {
    return withContext(dbContext(ctx, ctx.access.map((a) => a.companyId)), (_db, client) => contractList(client, id));
  }

  @Put('contracts/:id/responsibility')
  saveForContract(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const companyId = requireCompany(ctx, PERMISSION);
    const d = parse(itemsSchema, body);
    return withContext(dbContext(ctx), async (_db, client) => {
      const k = await editableContract(client, id, companyId);
      await writeItems(client, 'contract_responsibility', 'contract_id', id, companyId, d.items);
      await logChange(client, k, d.items.length ? `Gränsdragningslistan sparades (${d.items.length} rader)` : 'Gränsdragningslistan tömdes');
      return contractList(client, id);
    });
  }

  /** Hämtar rader från en mall eller en inbyggd lista: ersätter listan eller lägger till sist. */
  @Post('contracts/:id/responsibility/apply')
  @HttpCode(200)
  apply(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const companyId = requireCompany(ctx, PERMISSION);
    const d = parse(applySchema, body);
    return withContext(dbContext(ctx), async (_db, client) => {
      const k = await editableContract(client, id, companyId);
      let items: ResponsibilityItem[];
      let name: string;
      if (d.standard) {
        const s = STANDARD_BY_KEY.get(d.standard);
        if (!s) throw new BadRequestException('Okänd standardlista');
        items = s.items;
        name = s.name;
      } else {
        const t = (await client.query('select name from responsibility_template where id = $1 and company_id = $2', [d.templateId, companyId])).rows[0];
        if (!t) throw new BadRequestException('Mallen finns inte i avtalets bolag');
        items = await readItems(client, 'responsibility_template_item', 'template_id', d.templateId!);
        name = t.name;
      }
      const current = d.mode === 'append' ? await readItems(client, 'contract_responsibility', 'contract_id', id) : [];
      const all = [...current, ...items];
      if (all.length > 300) throw new BadRequestException('Listan får högst ha 300 rader');
      await writeItems(client, 'contract_responsibility', 'contract_id', id, companyId, all);
      await logChange(client, k, `Gränsdragningslistan ${d.mode === 'append' ? 'kompletterades från' : 'hämtades från'} mallen ${name}`);
      return contractList(client, id);
    });
  }

  @Get('contracts/:id/gransdragning.pdf')
  async pdf(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string, @Res() res: Response) {
    const data = await withContext(dbContext(ctx, ctx.access.map((a) => a.companyId)), (_db, client) => responsibilityPdfData(client, id));
    const buf = await renderResponsibilityPdf(data);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="gransdragningslista-${data.contractNr}.pdf"`);
    res.send(buf);
  }
}

/** Det som behövs för att skriva ut listan, för bilagan och för hyresavtalet. */
export async function responsibilityPdfData(client: PoolClient, contractId: string): Promise<ResponsibilityPdfData> {
  const k = await contractHead(client, contractId);
  const company = (await client.query(`select name, org_nr as "orgNr" from company where id = $1`, [k.companyId])).rows[0];
  const customer = (await client.query(`select c.name from contract k join customer c on c.id = k.customer_id where k.id = $1`, [contractId])).rows[0];
  const objects = (
    await client.query(
      `select o.object_nr as "objectNr", o.address_line as "addressLine", p.name as "propertyName", p.designation
       from contract_object x join rental_object o on o.id = x.object_id join property p on p.id = o.property_id
       where x.contract_id = $1 order by o.object_nr`,
      [contractId],
    )
  ).rows;
  return {
    contractNr: k.contractNr,
    contractTitle: (CONTRACT_TEMPLATES[k.type] ?? CONTRACT_TEMPLATES.other).title,
    draft: k.status === 'draft',
    company,
    customer,
    objects,
    items: await readItems(client, 'contract_responsibility', 'contract_id', contractId),
  };
}

/** Avtalets lista med vem som senast ändrade den och vilken mall som föreslås. */
async function contractList(client: PoolClient, id: string) {
  const k = await contractHead(client, id);
  const items = await readItems(client, 'contract_responsibility', 'contract_id', id);
  const meta = (
    await client.query(
      `select max(r.updated_at) as "updatedAt",
              (select u.name from app_user u where u.id = (select r2.updated_by from contract_responsibility r2 where r2.contract_id = $1 order by r2.updated_at desc limit 1)) as "updatedBy"
       from contract_responsibility r where r.contract_id = $1`,
      [id],
    )
  ).rows[0];
  const suggested = (
    await client.query(`select id, name from responsibility_template where company_id = $1 and active and is_default and contract_type = $2`, [k.companyId, k.type])
  ).rows[0];
  return {
    items,
    updatedAt: meta?.updatedAt ?? null,
    updatedBy: meta?.updatedBy ?? null,
    suggestedTemplate: suggested ?? null,
    suggestedStandard: STANDARD_BY_KEY.has(k.type) ? k.type : null,
  };
}

async function templateDetail(client: PoolClient, id: string) {
  const t = (await client.query(`${TEMPLATE_SELECT} where t.id = $1`, [id])).rows[0];
  if (!t) throw new NotFoundException('Mallen finns inte');
  return { ...t, items: await readItems(client, 'responsibility_template_item', 'template_id', id) };
}

async function clearDefault(client: PoolClient, companyId: string, type: string, except?: string) {
  await client.query(`update responsibility_template set is_default = false where company_id = $1 and contract_type = $2 and is_default and id <> coalesce($3::uuid, '00000000-0000-0000-0000-000000000000')`, [
    companyId,
    type,
    except ?? null,
  ]);
}

async function editableContract(client: PoolClient, id: string, companyId: string) {
  const k = await contractHead(client, id);
  if (k.companyId !== companyId) throw new NotFoundException('Avtalet finns inte i valt bolag');
  if (k.status === 'cancelled') throw new ConflictException('Avtalet är makulerat');
  // Låser avtalet så att två samtidiga sparningar inte blandar rader
  await client.query('select 1 from contract where id = $1 for update', [id]);
  return k;
}

async function logChange(client: PoolClient, k: { id: string; companyId: string; status: string }, description: string) {
  // Ändringar i utkast syns inte i händelselistan, där ändras allt fritt ändå.
  if (k.status === 'draft') return;
  await client.query(`insert into contract_event (company_id, contract_id, kind, description) values ($1, $2, 'responsibility', $3)`, [k.companyId, k.id, description]);
}
