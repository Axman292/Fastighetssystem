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
import { today } from '../common/money';
import { parse } from '../common/validation';
import { withContext } from '../db/db';
import { z } from 'zod';
import { ForbiddenException } from '@nestjs/common';
import { Ctx, dbContext, readableCompanyIds, RequestContext, requireCompany } from '../auth/request-context';
import { renderKeyReceipt } from './key-receipt-pdf';
import {
  createReceipt,
  ITEM_SELECT,
  keyItemSchema,
  keyItemUpdateSchema,
  listReceipts,
  receiptDetail,
  receiptSchema,
  receiptUpdateSchema,
  registerReturn,
  RECEIPT_SELECT,
  returnSchema,
} from './keys';

const PERMISSION = 'key.manage';

/**
 * Nyckelregistret visar vem som har nycklar till vilken lägenhet och vilket låssystem som används.
 * Det läses bara i bolag där användaren har key.read eller key.manage (SECURITY_REVIEW 27).
 */
function keyContext(ctx: RequestContext) {
  const ids = readableCompanyIds(ctx).filter((id) => {
    const p = ctx.access.find((a) => a.companyId === id)?.permissions ?? [];
    return p.includes('key.read') || p.includes(PERMISSION);
  });
  if (!ids.length) throw new ForbiddenException('Du saknar behörighet att se nyckelregistret');
  return dbContext(ctx, ids);
}

const voidSchema = z.object({ reason: z.string().trim().min(3, 'Ange varför kvittensen makuleras').max(500) });
const idOrNull = (v?: string) => {
  if (!v) return null;
  if (!/^[0-9a-f-]{36}$/i.test(v)) throw new BadRequestException('Ogiltigt id');
  return v;
};

@Controller('keys')
export class KeysController {
  /** Nyckeltal för sidhuvudet. */
  @Get('overview')
  overview(@Ctx() ctx: RequestContext) {
    return withContext(keyContext(ctx), async (_db, client) => {
      const { rows } = await client.query(
        `select
           (select count(*) from key_item where active)::int as items,
           coalesce(sum("outCount"), 0)::int as "outCount",
           count(*) filter (where "outCount" > 0)::int as "openReceipts",
           count(*) filter (where "outCount" > 0 and "dueBackOn" < $1::text)::int as overdue,
           count(*) filter (where "outCount" > 0 and "moveOutOn" is not null and "moveOutOn" <= ($1::date + 60)::text)::int as "movingOut",
           count(*) filter (where "outCount" > 0 and not signed)::int as unsigned
         from (${RECEIPT_SELECT}) q`,
        [today()],
      );
      const lost = await client.query(`select coalesce(sum(count), 0)::int as n from key_return where kind = 'lost' and occurred_on >= $1::date - 365`, [today()]);
      return { ...rows[0], lostLastYear: lost.rows[0].n };
    });
  }

  /** Nuvarande eller kommande hyresgäst för ett objekt, som förslag på mottagare. */
  @Get('objects/:id/tenant')
  tenant(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string) {
    return withContext(keyContext(ctx), async (_db, client) => {
      const { rows } = await client.query(
        `select c.customer_id as "customerId", c.id as "contractId", cu.name
         from rental_object_status st join contract c on c.id = coalesce(st.next_contract_id, st.current_contract_id)
         join customer cu on cu.id = c.customer_id
         where st.object_id = $1`,
        [id],
      );
      return rows[0] ?? { customerId: null, contractId: null, name: null };
    });
  }

  // -------------------------------------------------------------------
  // Nyckelregister
  // -------------------------------------------------------------------

  @Get('items')
  items(@Ctx() ctx: RequestContext, @Query('propertyId') propertyId?: string, @Query('objectId') objectId?: string) {
    const pid = idOrNull(propertyId);
    const oid = idOrNull(objectId);
    return withContext(keyContext(ctx), async (_db, client) =>
      (
        await client.query(
          `${ITEM_SELECT}
           where ($1::uuid is null or k.property_id = $1) and ($2::uuid is null or k.object_id = $2)
           order by p.name, k.key_nr`,
          [pid, oid],
        )
      ).rows,
    );
  }

  @Post('items')
  createItem(@Ctx() ctx: RequestContext, @Body() body: unknown) {
    const companyId = requireCompany(ctx, PERMISSION);
    const d = parse(keyItemSchema, body);
    return withContext(dbContext(ctx), async (_db, client) => {
      await checkPlace(client, companyId, d.propertyId, d.objectId);
      try {
        const { rows } = await client.query(
          `insert into key_item (company_id, property_id, object_id, key_nr, kind, key_system, description, total_count, notes)
           values ($1, $2, $3, $4, $5, $6, $7, $8, $9) returning id`,
          [companyId, d.propertyId, d.objectId, d.keyNr, d.kind, d.keySystem, d.description, d.totalCount, d.notes],
        );
        return (await client.query(`${ITEM_SELECT} where k.id = $1`, [rows[0].id])).rows[0];
      } catch (e) {
        if ((e as { code?: string }).code === '23505') throw new ConflictException(`Märkningen ${d.keyNr} finns redan på fastigheten`);
        throw e;
      }
    });
  }

  @Patch('items/:id')
  updateItem(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const companyId = requireCompany(ctx, PERMISSION);
    const d = parse(keyItemUpdateSchema, body);
    return withContext(dbContext(ctx), async (_db, client) => {
      await client.query(`select pg_advisory_xact_lock(hashtext('key_receipt:' || $1))`, [companyId]);
      const cur = (await client.query(`${ITEM_SELECT} where k.id = $1 and k.company_id = $2`, [id, companyId])).rows[0];
      if (!cur) throw new NotFoundException('Nyckeln finns inte i valt bolag');
      if (d.objectId !== undefined) await checkPlace(client, companyId, cur.propertyId, d.objectId);
      if (d.totalCount !== undefined && d.totalCount < cur.outCount) {
        throw new BadRequestException(`${cur.outCount} exemplar är utlämnade, så antalet kan inte vara lägre än så`);
      }
      const map: Record<string, string> = {
        objectId: 'object_id',
        keyNr: 'key_nr',
        kind: 'kind',
        keySystem: 'key_system',
        description: 'description',
        totalCount: 'total_count',
        notes: 'notes',
        active: 'active',
      };
      const entries = Object.entries(d).filter(([k, v]) => v !== undefined && map[k]);
      if (entries.length) {
        try {
          await client.query(`update key_item set ${entries.map(([k], i) => `${map[k]} = $${i + 2}`).join(', ')} where id = $1`, [id, ...entries.map(([, v]) => v)]);
        } catch (e) {
          if ((e as { code?: string }).code === '23505') throw new ConflictException(`Märkningen ${d.keyNr} finns redan på fastigheten`);
          throw e;
        }
      }
      return (await client.query(`${ITEM_SELECT} where k.id = $1`, [id])).rows[0];
    });
  }

  /** Tar bort en nyckel som aldrig lämnats ut. Annars markeras den som inaktiv. */
  @Delete('items/:id')
  @HttpCode(204)
  async deleteItem(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string) {
    const companyId = requireCompany(ctx, PERMISSION);
    await withContext(dbContext(ctx), async (_db, client) => {
      const used = await client.query('select 1 from key_receipt_line where key_id = $1 limit 1', [id]);
      if (used.rowCount) throw new ConflictException('Nyckeln finns på kvittenser och sparas i historiken. Markera den som inaktiv i stället.');
      const { rowCount } = await client.query('delete from key_item where id = $1 and company_id = $2', [id, companyId]);
      if (!rowCount) throw new NotFoundException('Nyckeln finns inte i valt bolag');
    });
  }

  // -------------------------------------------------------------------
  // Kvittenser
  // -------------------------------------------------------------------

  @Get('receipts')
  receipts(
    @Ctx() ctx: RequestContext,
    @Query('status') status?: string,
    @Query('customerId') customerId?: string,
    @Query('supplierId') supplierId?: string,
    @Query('objectId') objectId?: string,
    @Query('propertyId') propertyId?: string,
  ) {
    if (status && !['open', 'closed', 'all'].includes(status)) throw new BadRequestException('Ogiltig status');
    const f = { status, customerId: idOrNull(customerId), supplierId: idOrNull(supplierId), objectId: idOrNull(objectId), propertyId: idOrNull(propertyId) };
    return withContext(keyContext(ctx), (_db, client) => listReceipts(client, f));
  }

  @Get('receipts/:id')
  receipt(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string) {
    return withContext(keyContext(ctx), (_db, client) => receiptDetail(client, id));
  }

  @Post('receipts')
  create(@Ctx() ctx: RequestContext, @Body() body: unknown) {
    const companyId = requireCompany(ctx, PERMISSION);
    const d = parse(receiptSchema, body);
    return withContext(dbContext(ctx), async (_db, client) => {
      const r = await createReceipt(client, companyId, d);
      return { ...(await receiptDetail(client, r.id)), warnings: r.warnings };
    });
  }

  @Patch('receipts/:id')
  update(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const companyId = requireCompany(ctx, PERMISSION);
    const d = parse(receiptUpdateSchema, body);
    return withContext(dbContext(ctx), async (_db, client) => {
      const cur = await client.query('select handed_out_on::text as h, voided_at, signed from key_receipt where id = $1 and company_id = $2', [id, companyId]);
      if (!cur.rowCount) throw new NotFoundException('Kvittensen finns inte i valt bolag');
      if (cur.rows[0].voided_at) throw new ConflictException('Kvittensen är makulerad och kan inte ändras');
      if (d.dueBackOn && d.dueBackOn < cur.rows[0].h) throw new BadRequestException('Datumet kan inte vara före utlämningen');
      const changes: [string, unknown][] = [];
      if (d.signed === false && cur.rows[0].signed) throw new ConflictException('En underskriven kvittens kan inte ändras tillbaka. Makulera den om den blivit fel.');
      if (d.signed !== undefined) changes.push(['signed', d.signed]);
      if (d.dueBackOn !== undefined) changes.push(['due_back_on', d.dueBackOn]);
      if (body && typeof body === 'object' && 'note' in body) changes.push(['note', d.note]);
      if (changes.length) {
        await client.query(`update key_receipt set ${changes.map(([c], i) => `${c} = $${i + 2}`).join(', ')} where id = $1`, [id, ...changes.map(([, v]) => v)]);
      }
      return receiptDetail(client, id);
    });
  }

  /** Registrerar återlämnade och borttappade exemplar. */
  @Post('receipts/:id/return')
  @HttpCode(200)
  giveBack(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const companyId = requireCompany(ctx, PERMISSION);
    const d = parse(returnSchema, body);
    return withContext(dbContext(ctx), async (_db, client) => {
      await registerReturn(client, companyId, id, d);
      return receiptDetail(client, id);
    });
  }

  /** Tar bort en felaktig kvittens. Går bara innan något registrerats som tillbaka eller borttappat. */
  @Delete('receipts/:id')
  @HttpCode(204)
  async remove(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string) {
    const companyId = requireCompany(ctx, PERMISSION);
    await withContext(dbContext(ctx), async (_db, client) => {
      // Samma lås som utlämning och återlämning, så att en samtidig återlämning inte försvinner med kvittensen
      await client.query(`select pg_advisory_xact_lock(hashtext('key_receipt:' || $1))`, [companyId]);
      const cur = (await client.query('select signed, voided_at from key_receipt where id = $1 and company_id = $2', [id, companyId])).rows[0];
      if (!cur) throw new NotFoundException('Kvittensen finns inte i valt bolag');
      if (cur.signed || cur.voided_at) throw new ConflictException('En underskriven kvittens kan inte tas bort. Makulera den i stället, så finns den kvar i historiken.');
      const used = await client.query('select 1 from key_return z join key_receipt_line l on l.id = z.line_id where l.receipt_id = $1 limit 1', [id]);
      if (used.rowCount) throw new ConflictException('Kvittensen har återlämningar och sparas i historiken');
      const { rowCount } = await client.query('delete from key_receipt where id = $1 and company_id = $2', [id, companyId]);
      if (!rowCount) throw new NotFoundException('Kvittensen finns inte i valt bolag');
    });
  }

  /**
   * Makulerar en kvittens som blivit fel. Den ligger kvar i historiken med orsak, men nycklarna
   * räknas inte längre som utlämnade och numret används aldrig igen.
   */
  @Post('receipts/:id/void')
  voidReceipt(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const companyId = requireCompany(ctx, PERMISSION);
    const d = parse(voidSchema, body);
    return withContext(dbContext(ctx), async (_db, client) => {
      await client.query(`select pg_advisory_xact_lock(hashtext('key_receipt:' || $1))`, [companyId]);
      const cur = (await client.query('select voided_at from key_receipt where id = $1 and company_id = $2', [id, companyId])).rows[0];
      if (!cur) throw new NotFoundException('Kvittensen finns inte i valt bolag');
      if (cur.voided_at) throw new ConflictException('Kvittensen är redan makulerad');
      await client.query('update key_receipt set voided_at = now(), voided_by = app.current_user_id(), void_reason = $2 where id = $1', [id, d.reason]);
      return receiptDetail(client, id);
    });
  }

  /** Kvittensen som PDF. ?typ=aterlamning ger kvitto på återlämnade nycklar. */
  @Get('receipts/:id/kvittens.pdf')
  async pdf(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string, @Query('typ') typ: string | undefined, @Res() res: Response) {
    const kind = typ === 'aterlamning' ? 'return' : 'handout';
    const data = await withContext(keyContext(ctx), async (_db, client) => {
      const r = await receiptDetail(client, id);
      const company = (
        await client.query(`select name, org_nr as "orgNr", address_line as "addressLine", postal_code as "postalCode", city from company where id = $1`, [r.companyId])
      ).rows[0];
      const obj = r.objectId ? (await client.query('select address_line from rental_object where id = $1', [r.objectId])).rows[0] : null;
      return { kind, company, receipt: { ...r, addressLine: obj?.address_line ?? null }, lines: r.lines, returns: r.returns } as const;
    });
    const buf = await renderKeyReceipt(data);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="${kind === 'return' ? 'aterlamning' : 'nyckelkvittens'}-${data.receipt.receiptNr}.pdf"`);
    res.send(buf);
  }
}

async function checkPlace(client: import('pg').PoolClient, companyId: string, propertyId: string, objectId: string | null) {
  const p = await client.query('select 1 from property where id = $1 and company_id = $2', [propertyId, companyId]);
  if (!p.rowCount) throw new BadRequestException('Fastigheten finns inte i bolaget');
  if (objectId) {
    const o = await client.query('select 1 from rental_object where id = $1 and property_id = $2', [objectId, propertyId]);
    if (!o.rowCount) throw new BadRequestException('Objektet hör inte till fastigheten');
  }
}
