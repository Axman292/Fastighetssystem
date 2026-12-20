import { BadRequestException, Body, Controller, Delete, Get, HttpCode, NotFoundException, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { Ctx, dbContext, RequestContext, requireCompany } from '../auth/request-context';
import { today } from '../common/money';
import { parse } from '../common/validation';
import { withContext } from '../db/db';
import { NOTICE_COLUMNS, noticeSchema, noticeState } from './notices';

async function checkProperty(client: PoolClient, companyId: string, propertyId: string | null | undefined) {
  if (!propertyId) return;
  const r = await client.query('select 1 from property where id = $1 and company_id = $2', [propertyId, companyId]);
  if (!r.rowCount) throw new BadRequestException('Fastigheten finns inte i valt bolag');
}

/** Anslagstavlan: anslag som hyresgästerna ser på Mina sidor. */
@Controller('notices')
export class NoticesController {
  @Get()
  list(@Ctx() ctx: RequestContext) {
    return withContext(dbContext(ctx), async (_db, client) => {
      const { rows } = await client.query(
        `select ${NOTICE_COLUMNS}, co.name as "companyName", u.name as "createdByName",
                exists (select 1 from portal_setting ps where ps.company_id = n.company_id and ps.enabled) as "portalEnabled"
         from notice n
         join company co on co.id = n.company_id
         left join property p on p.id = n.property_id
         left join app_user u on u.id = n.created_by
         order by n.pinned desc, n.publish_from desc, n.created_at desc`,
      );
      const t = today();
      return rows.map((r) => ({ ...r, state: noticeState(r, t) }));
    });
  }

  @Post()
  create(@Ctx() ctx: RequestContext, @Body() body: unknown) {
    const companyId = requireCompany(ctx, 'message.send');
    const n = parse(noticeSchema, body);
    return withContext(dbContext(ctx, [companyId]), async (_db, client) => {
      await checkProperty(client, companyId, n.propertyId);
      return (
        await client.query(
          `insert into notice (company_id, property_id, title, body, pinned, publish_from, publish_until)
           values ($1, $2, $3, $4, $5, $6, $7) returning id`,
          [companyId, n.propertyId ?? null, n.title, n.body, n.pinned, n.publishFrom, n.publishUntil ?? null],
        )
      ).rows[0];
    });
  }

  @Patch(':id')
  update(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const companyId = requireCompany(ctx, 'message.send');
    const n = parse(noticeSchema, body);
    return withContext(dbContext(ctx, [companyId]), async (_db, client) => {
      await checkProperty(client, companyId, n.propertyId);
      const r = await client.query(
        `update notice set property_id = $2, title = $3, body = $4, pinned = $5, publish_from = $6, publish_until = $7
         where id = $1 returning id`,
        [id, n.propertyId ?? null, n.title, n.body, n.pinned, n.publishFrom, n.publishUntil ?? null],
      );
      if (!r.rowCount) throw new NotFoundException('Anslaget finns inte');
      return r.rows[0];
    });
  }

  /** Tar ner anslaget i dag: sista dag blir i går så att det inte längre syns. */
  @Post(':id/end')
  @HttpCode(200)
  end(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string) {
    const companyId = requireCompany(ctx, 'message.send');
    return withContext(dbContext(ctx, [companyId]), async (_db, client) => {
      const r = await client.query(
        `update notice set publish_until = $2::date - 1,
                           publish_from = least(publish_from, $2::date - 1)
         where id = $1 returning id`,
        [id, today()],
      );
      if (!r.rowCount) throw new NotFoundException('Anslaget finns inte');
      return r.rows[0];
    });
  }

  @Delete(':id')
  @HttpCode(204)
  async remove(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string) {
    const companyId = requireCompany(ctx, 'message.send');
    await withContext(dbContext(ctx, [companyId]), async (_db, client) => {
      const r = await client.query('delete from notice where id = $1', [id]);
      if (!r.rowCount) throw new NotFoundException('Anslaget finns inte');
    });
  }
}
