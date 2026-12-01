import { BadRequestException, Body, Controller, Delete, Get, HttpCode, NotFoundException, Param, ParseUUIDPipe, Patch, Post, Put, Req } from '@nestjs/common';
import type { Request } from 'express';
import { z } from 'zod';
import { Ctx, dbContext, requireCompany, RequestContext } from '../auth/request-context';
import { appUrl } from '../auth/security';
import { parse } from '../common/validation';
import { withContext } from '../db/db';
import { revokePortalSessions } from './portal-auth';
import { EMAIL_RE, inviteCustomer, portalSettings, settingsSchema } from './portal';

const inviteSchema = z.object({
  customerId: z.string().uuid(),
  email: z.string().trim().max(200).regex(EMAIL_RE, 'Ange en giltig e-postadress').optional().or(z.literal('').transform(() => undefined)),
});
const statusSchema = z.object({ status: z.enum(['active', 'disabled']) });

/** Hyresgäster med gällande eller kommande avtal, med eller utan konto på Mina sidor. */
const TENANTS_SQL = `
  select cu.id as "customerId", cu.customer_nr as "customerNr", cu.name, cu.email,
         a.id as "accountId", a.email as "accountEmail", a.status, a.invited_at as "invitedAt", a.last_login_at as "lastLoginAt",
         coalesce((select string_agg(distinct o.object_nr, ', ') from contract k join contract_object x on x.contract_id = k.id
                   join rental_object o on o.id = x.object_id where k.customer_id = cu.id and k.status in ('active', 'terminated')
                   and (k.end_date is null or k.end_date >= current_date)), '') as objects,
         exists (select 1 from contract k where k.customer_id = cu.id and k.status in ('active', 'terminated')
                 and (k.end_date is null or k.end_date >= current_date)) as "hasContract"
  from customer cu
  left join portal_account a on a.customer_id = cu.id and a.company_id = cu.company_id
  where cu.company_id = $1 and cu.anonymized_at is null`;

/** Mina sidor för personalen: slå på per bolag, bjud in hyresgäster och spärra konton. */
@Controller('portal-admin')
export class PortalAdminController {
  @Get('settings')
  settings(@Ctx() ctx: RequestContext) {
    const companyId = requireCompany(ctx, 'company.read');
    return withContext(dbContext(ctx), (_db, client) => portalSettings(client, companyId));
  }

  @Put('settings')
  saveSettings(@Ctx() ctx: RequestContext, @Body() body: unknown) {
    const companyId = requireCompany(ctx, 'portal.manage');
    const v = parse(settingsSchema, body);
    return withContext(dbContext(ctx), async (_db, client) => {
      await client.query(
        `insert into portal_setting (company_id, enabled, welcome_text, allow_fault_reports, allow_contact_update)
         values ($1, $2, $3, $4, $5)
         on conflict (company_id) do update set enabled = excluded.enabled, welcome_text = excluded.welcome_text,
           allow_fault_reports = excluded.allow_fault_reports, allow_contact_update = excluded.allow_contact_update`,
        [companyId, v.enabled, v.welcomeText, v.allowFaultReports, v.allowContactUpdate],
      );
      return portalSettings(client, companyId);
    });
  }

  /** Hyresgästerna i bolaget och deras konton. Utan ?alla visas bara de med gällande avtal eller ett konto. */
  @Get('accounts')
  accounts(@Ctx() ctx: RequestContext) {
    const companyId = requireCompany(ctx, 'company.read');
    return withContext(dbContext(ctx), async (_db, client) => {
      const rows = (await client.query(`${TENANTS_SQL} order by cu.name`, [companyId])).rows;
      return rows.filter((r) => r.hasContract || r.accountId);
    });
  }

  @Post('accounts')
  @HttpCode(201)
  invite(@Ctx() ctx: RequestContext, @Body() body: unknown, @Req() req: Request) {
    const companyId = requireCompany(ctx, 'portal.manage');
    const v = parse(inviteSchema, body);
    return withContext(dbContext(ctx), async (_db, client) => {
      await requireEnabled(client, companyId);
      return inviteCustomer(client, companyId, v.customerId, v.email, appUrl(req), ctx.userId);
    });
  }

  /** Bjuder in alla hyresgäster med gällande avtal och e-post som inte redan har ett konto. */
  @Post('invite-all')
  @HttpCode(200)
  inviteAll(@Ctx() ctx: RequestContext, @Req() req: Request) {
    const companyId = requireCompany(ctx, 'portal.manage');
    return withContext(dbContext(ctx), async (_db, client) => {
      await requireEnabled(client, companyId);
      const rows = (await client.query(`${TENANTS_SQL} order by cu.customer_nr`, [companyId])).rows.filter((r) => r.hasContract && !r.accountId);
      let invited = 0;
      let failed = 0;
      const missingEmail: string[] = [];
      for (const r of rows) {
        if (!r.email || !EMAIL_RE.test(String(r.email).trim())) {
          missingEmail.push(r.name);
          continue;
        }
        const res = await inviteCustomer(client, companyId, r.customerId, null, appUrl(req), ctx.userId);
        if (res.mail.status === 'failed') failed++;
        else invited++;
      }
      return { invited, failed, missingEmail };
    });
  }

  @Post('accounts/:id/resend')
  @HttpCode(200)
  resend(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string, @Req() req: Request) {
    const companyId = requireCompany(ctx, 'portal.manage');
    return withContext(dbContext(ctx), async (_db, client) => {
      await requireEnabled(client, companyId);
      const a = (await client.query('select customer_id, email, status from portal_account where id = $1 and company_id = $2', [id, companyId])).rows[0];
      if (!a) throw new NotFoundException('Kontot finns inte i valt bolag');
      if (a.status === 'disabled') throw new BadRequestException('Kontot är spärrat. Öppna det först.');
      return inviteCustomer(client, companyId, a.customer_id, a.email, appUrl(req), ctx.userId);
    });
  }

  /** Spärrar eller öppnar ett konto. Spärr loggar ut hyresgästen direkt. */
  @Patch('accounts/:id')
  async setStatus(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const companyId = requireCompany(ctx, 'portal.manage');
    const { status } = parse(statusSchema, body);
    const row = await withContext(dbContext(ctx), async (_db, client) => {
      const r = (
        await client.query(
          `update portal_account set status = case when $3 = 'disabled' then 'disabled'
                                                   when last_login_at is null then 'invited' else 'active' end
           where id = $1 and company_id = $2 returning id, status`,
          [id, companyId, status],
        )
      ).rows[0];
      if (!r) throw new NotFoundException('Kontot finns inte i valt bolag');
      return r;
    });
    if (status === 'disabled') await revokePortalSessions(id);
    return row;
  }

  @Delete('accounts/:id')
  @HttpCode(204)
  async remove(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string) {
    const companyId = requireCompany(ctx, 'portal.manage');
    // Sessioner och länkar tas bort med kontot.
    await withContext(dbContext(ctx), async (_db, client) => {
      const r = await client.query('delete from portal_account where id = $1 and company_id = $2', [id, companyId]);
      if (!r.rowCount) throw new NotFoundException('Kontot finns inte i valt bolag');
    });
  }
}

async function requireEnabled(client: import('pg').PoolClient, companyId: string) {
  const s = await portalSettings(client, companyId);
  if (!s.enabled) throw new BadRequestException('Slå på Mina sidor för bolaget innan du bjuder in hyresgäster.');
}
