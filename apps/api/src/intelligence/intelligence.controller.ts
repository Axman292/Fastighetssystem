import { BadRequestException, Body, ConflictException, Controller, ForbiddenException, Get, HttpCode, NotFoundException, Param, ParseUUIDPipe, Post, Put, Query, UploadedFile, UseInterceptors } from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { parse } from '../common/validation';
import { withContext } from '../db/db';
import { Ctx, dbContext, readableCompanyIds, RequestContext, requireCompany, requireGroupAdmin } from '../auth/request-context';
import { registerDashboardExtra } from '../dashboard/extras';
import { ACTIONS, AUTONOMY, AUTONOMY_LABELS } from './autonomy';
import { isPaused, loadControl, loadSetting, SETTING_COLUMNS } from './control';
import { currentProvider } from './ai/provider';
import { compileMorningRound } from './morning-round';
import './features/payment-match';
import { compareWithInvoice, FEATURE as SUPPLIER_INVOICE_FEATURE, interpretSupplierInvoice, invoiceForComparison } from './features/supplier-invoice';
import { FileInterceptor } from '@nestjs/platform-express';
import { contentMatchesType } from '../common/file-check';
import { allTemplates, getTemplate } from './registry';
import { enqueue, RUN_COLUMNS, runNow } from './runner';
import { decide, formOnlyFeatures, SUGGESTION_COLUMNS } from './suggestions';

export const READ = 'automation.read';
export const MANAGE = 'automation.manage';

// Kortet "Att godkänna" på startsidan när det finns öppna förslag
registerDashboardExtra(async (client) => {
  const { rows } = await client.query(`select count(*)::int as n from ai_suggestion where status = 'proposed' and feature <> all($1::text[])`, [formOnlyFeatures()]);
  if (!rows[0].n) return null;
  return { key: 'ai_suggestions', label: 'Att godkänna', value: String(rows[0].n), sub: 'förslag från automation och AI', href: '/automation?tab=forslag', tone: 'warn' };
});

/** Bolag där användaren har rättigheten, bland de bolag som anropet läser. */
function companiesWith(ctx: RequestContext, permission: string): string[] {
  const readable = new Set(readableCompanyIds(ctx));
  return ctx.access.filter((a) => readable.has(a.companyId) && a.permissions.includes(permission)).map((a) => a.companyId);
}

function requireRead(ctx: RequestContext): string[] {
  const ids = companiesWith(ctx, READ);
  if (!ids.length) throw new ForbiddenException('Du saknar behörighet för detta');
  return ids;
}

const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Ange tid som TT:MM');

const settingSchema = z.object({
  autonomy: z.number().int().min(0).max(5),
  scheduleTime: time.nullable().optional(),
  scheduleDays: z.array(z.number().int().min(1).max(7)).max(7).optional(),
  responsibleUserId: z.string().uuid().nullable().optional(),
  requireApproval: z.boolean().optional(),
});

const decideSchema = z.object({
  decision: z.enum(['approve', 'reject']),
  note: z.string().trim().max(1000).nullable().optional(),
  changes: z.record(z.string(), z.unknown()).nullable().optional(),
});

/**
 * TerraMetry Intelligence och Automation Center: inställningar per bolag,
 * nödstopp, körningshistorik, förslag att godkänna och kostnader.
 */
@Controller('intelligence')
export class IntelligenceController {
  @Get()
  overview(@Ctx() ctx: RequestContext) {
    const ids = requireRead(ctx);
    return withContext(dbContext(ctx, ids), async (_db, client) => {
      const control = await loadControl(client, ctx.groupId);
      const settings = (await client.query(`select ${SETTING_COLUMNS} from automation_setting s where s.company_id = any($1)`, [ids])).rows;
      const last = (
        await client.query(
          `select distinct on (r.company_id, r.automation_key) ${RUN_COLUMNS}
           from automation_run r where r.company_id = any($1) order by r.company_id, r.automation_key, r.created_at desc`,
          [ids],
        )
      ).rows;
      const [month] = (
        await client.query(
          `select coalesce(sum(coalesce(cost_ore, reserved_ore)) filter (where status in ('reserved','succeeded','failed')), 0)::float as "costOre",
                  count(*) filter (where status in ('succeeded','failed'))::int as calls
           from ai_call where created_at >= date_trunc('month', now())`,
        )
      ).rows;
      const provider = currentProvider();
      return {
        control,
        provider: { name: provider.name, external: provider.external },
        monthCostOre: month.costOre,
        monthCalls: month.calls,
        autonomyLabels: AUTONOMY_LABELS,
        canManage: companiesWith(ctx, MANAGE).length > 0,
        templates: allTemplates().map((t) => ({
          key: t.key,
          module: t.module,
          name: t.name,
          description: t.description,
          kind: t.kind,
          maxAutonomy: t.maxAutonomy,
          defaultAutonomy: t.defaultAutonomy,
          defaultSchedule: t.defaultSchedule ?? null,
          events: t.events ?? [],
          planned: Boolean(t.planned),
          actions: t.actions.map((a) => ({ key: a, label: ACTIONS[a].label, risk: ACTIONS[a].risk })),
        })),
        settings,
        lastRuns: last,
      };
    });
  }

  /** Slår på, av eller ändrar en automation i valt bolag. */
  @Put('settings/:key')
  saveSetting(@Ctx() ctx: RequestContext, @Param('key') key: string, @Body() body: unknown) {
    const companyId = requireCompany(ctx, MANAGE);
    const t = getTemplate(key);
    if (!t) throw new NotFoundException('Automationen finns inte');
    const data = parse(settingSchema, body);
    if (t.planned && data.autonomy > 0) throw new BadRequestException('Automationen är inte klar ännu och kan inte slås på');
    if (data.autonomy > t.maxAutonomy) throw new BadRequestException(`Högsta nivå för ${t.name} är ${AUTONOMY_LABELS[t.maxAutonomy as 0]}`);
    return withContext(dbContext(ctx, [companyId]), async (_db, client) => {
      if (data.responsibleUserId) {
        const ok = await client.query(`select 1 from membership where user_id = $1 and company_id = $2`, [data.responsibleUserId, companyId]);
        if (!ok.rows[0]) throw new BadRequestException('Den ansvariga användaren har ingen behörighet i bolaget');
      }
      const schedule = data.scheduleTime === undefined ? t.defaultSchedule?.time ?? null : data.scheduleTime;
      const days = data.scheduleDays ?? t.defaultSchedule?.days ?? [1, 2, 3, 4, 5];
      const { rows } = await client.query(
        `insert into automation_setting (company_id, automation_key, autonomy, schedule_time, schedule_days, responsible_user_id, require_approval)
         values ($1, $2, $3, $4, $5, $6, $7)
         on conflict (company_id, automation_key) do update
           set autonomy = excluded.autonomy, schedule_time = excluded.schedule_time, schedule_days = excluded.schedule_days,
               responsible_user_id = excluded.responsible_user_id, require_approval = excluded.require_approval
         returning id`,
        [companyId, key, data.autonomy, schedule, [...new Set(days)].sort(), data.responsibleUserId ?? null, data.requireApproval ?? true],
      );
      return (await client.query(`select ${SETTING_COLUMNS} from automation_setting s where s.id = $1`, [rows[0].id])).rows[0];
    });
  }

  /** Användare i valt bolag som kan vara ansvariga för en automation. */
  @Get('people')
  people(@Ctx() ctx: RequestContext) {
    const companyId = requireCompany(ctx, MANAGE);
    return withContext(dbContext(ctx, [companyId]), async (_db, client) =>
      (
        await client.query(
          `select u.id, u.name from membership m join app_user u on u.id = m.user_id
           where m.company_id = $1 and (m.valid_until is null or m.valid_until >= current_date) order by u.name`,
          [companyId],
        )
      ).rows,
    );
  }

  /** Nödstopp: pausar all automation och alla AI-anrop i hela koncernen. */
  @Post('pause')
  @HttpCode(200)
  pause(@Ctx() ctx: RequestContext, @Body() body: unknown) {
    if (!ctx.isGroupAdmin && !ctx.access.some((a) => a.permissions.includes(MANAGE))) throw new ForbiddenException('Du saknar behörighet för detta');
    const { reason } = parse(z.object({ reason: z.string().trim().max(500).nullable().optional() }), body ?? {});
    return withContext(dbContext(ctx), async (_db, client) => {
      await loadControl(client, ctx.groupId);
      await client.query(
        `update intelligence_control set paused = true, paused_at = now(), paused_by = app.current_user_id(), pause_reason = $2 where group_id = $1`,
        [ctx.groupId, reason ?? null],
      );
      // Köade körningar stoppas också
      await client.query(
        `update automation_run set status = 'cancelled', summary = 'Stoppad: all agentisk aktivitet pausades', finished_at = now()
         where status = 'queued' and company_id = any (app.allowed_companies())`,
      );
      return loadControl(client, ctx.groupId);
    });
  }

  /** Startar automation och AI igen. Bara koncernadministratör. */
  @Post('resume')
  @HttpCode(200)
  resume(@Ctx() ctx: RequestContext) {
    requireGroupAdmin(ctx);
    return withContext(dbContext(ctx), async (_db, client) => {
      await loadControl(client, ctx.groupId);
      await client.query(`update intelligence_control set paused = false, paused_at = null, paused_by = null, pause_reason = null where group_id = $1`, [
        ctx.groupId,
      ]);
      return loadControl(client, ctx.groupId);
    });
  }

  /** Månadstaket för AI-kostnad. Bara koncernadministratör. */
  @Put('budget')
  budget(@Ctx() ctx: RequestContext, @Body() body: unknown) {
    requireGroupAdmin(ctx);
    const { monthlyBudgetKr } = parse(z.object({ monthlyBudgetKr: z.number().int().min(0).max(100000) }), body);
    return withContext(dbContext(ctx), async (_db, client) => {
      await loadControl(client, ctx.groupId);
      await client.query(`update intelligence_control set monthly_budget_ore = $2 where group_id = $1`, [ctx.groupId, monthlyBudgetKr * 100]);
      return loadControl(client, ctx.groupId);
    });
  }

  /** Kör en automation nu i valt bolag. */
  @Post('automations/:key/run')
  @HttpCode(200)
  async run(@Ctx() ctx: RequestContext, @Param('key') key: string) {
    const companyId = requireCompany(ctx, MANAGE);
    const t = getTemplate(key);
    if (!t || t.planned) throw new NotFoundException('Automationen finns inte');
    const run = await withContext(dbContext(ctx, [companyId]), async (_db, client) => {
      const control = await loadControl(client, ctx.groupId);
      if (control.paused) throw new ForbiddenException('All agentisk aktivitet är pausad');
      return enqueue(client, companyId, key, 'manual', `manual:${randomUUID()}`);
    });
    await runNow(run.id);
    return withContext(dbContext(ctx, [companyId]), async (_db, client) =>
      (await client.query(`select ${RUN_COLUMNS} from automation_run r where r.id = $1`, [run.id])).rows[0],
    );
  }

  /** Körningshistorik, senaste först. */
  @Get('runs')
  runs(@Ctx() ctx: RequestContext, @Query('key') key?: string, @Query('status') status?: string) {
    const ids = requireRead(ctx);
    return withContext(dbContext(ctx, ids), async (_db, client) =>
      (
        await client.query(
          `select ${RUN_COLUMNS}, co.name as "companyName" from automation_run r join company co on co.id = r.company_id
           where ($1::text is null or r.automation_key = $1) and ($2::text is null or r.status = $2)
           order by r.created_at desc limit 200`,
          [key ?? null, status ?? null],
        )
      ).rows,
    );
  }

  /** Förslag att godkänna, eller hanterade förslag (AI-loggen). */
  @Get('suggestions')
  suggestions(@Ctx() ctx: RequestContext, @Query('status') status?: string) {
    const ids = requireRead(ctx);
    return withContext(dbContext(ctx, ids), async (_db, client) =>
      (
        await client.query(
          `select ${SUGGESTION_COLUMNS}, co.name as "companyName", u.name as "decidedByName", c.cost_ore::float as "costOre"
           from ai_suggestion s join company co on co.id = s.company_id
           left join app_user u on u.id = s.decided_by
           left join ai_call c on c.id = s.ai_call_id
           where ($1::text is null or s.status = $1) and not (s.status = 'proposed' and s.feature = any($2::text[]))
           order by s.created_at desc limit 200`,
          [status ?? null, formOnlyFeatures()],
        )
      ).rows,
    );
  }

  @Post('suggestions/:id/decide')
  @HttpCode(200)
  decide(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const data = parse(decideSchema, body);
    return withContext(dbContext(ctx), async (_db, client) => {
      const f = (await client.query(`select feature from ai_suggestion where id = $1`, [id])).rows[0];
      if (f && data.decision === 'approve' && formOnlyFeatures().includes(f.feature)) throw new ConflictException('Förslaget används i formuläret och godkänns när fakturan sparas');
      return decide(client, ctx, id, data.decision, data.note ?? null, data.changes ?? null);
    });
  }

  /** Om AI-tolkning av leverantörsfakturor är påslagen i valt bolag (styr knappen i formuläret). */
  @Get('supplier-invoice/enabled')
  interpretEnabled(@Ctx() ctx: RequestContext) {
    const companyId = requireCompany(ctx, 'supplier_invoice.write');
    return withContext(dbContext(ctx), async (_db, client) => {
      const setting = await loadSetting(client, companyId, SUPPLIER_INVOICE_FEATURE);
      return { enabled: setting.autonomy >= AUTONOMY.RECOMMEND && !(await isPaused(client, ctx.groupId)) };
    });
  }

  /** Läser en leverantörsfaktura (PDF) och returnerar uppgifter för formuläret. Inget registreras. */
  @Post('supplier-invoice/interpret')
  @HttpCode(200)
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 15 * 1024 * 1024 } }))
  interpret(@Ctx() ctx: RequestContext, @UploadedFile() file?: Express.Multer.File) {
    const companyId = requireCompany(ctx, 'supplier_invoice.write');
    if (!file?.buffer?.length) throw new BadRequestException('Välj en fil');
    const mime = file.mimetype || 'application/octet-stream';
    if (!/^(application\/pdf|image\/(png|jpeg|webp|tiff))$/.test(mime)) throw new BadRequestException('Läs in fakturan som PDF');
    if (!contentMatchesType(mime, file.buffer)) throw new BadRequestException('Filens innehåll stämmer inte med filtypen');
    return interpretSupplierInvoice(dbContext(ctx), companyId, { buffer: file.buffer, mimetype: mime, sha256: createHash('sha256').update(file.buffer).digest('hex') });
  }

  /** Sparar utfallet av en tolkad faktura när den har registrerats: oförändrad eller ändrad, och vilka fält. */
  @Post('suggestions/:id/record')
  @HttpCode(200)
  record(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const data = parse(z.object({ invoiceId: z.string().uuid() }), body);
    return withContext(dbContext(ctx), async (_db, client) => {
      const s = (await client.query(`select ${SUGGESTION_COLUMNS} from ai_suggestion s where s.id = $1`, [id])).rows[0];
      if (!s) throw new NotFoundException('Förslaget finns inte');
      if (s.feature !== SUPPLIER_INVOICE_FEATURE) throw new BadRequestException('Bara tolkade fakturor sparas så här');
      const inv = await invoiceForComparison(client, data.invoiceId);
      if (!inv) throw new NotFoundException('Fakturan finns inte i bolaget');
      const changed = compareWithInvoice(s, inv);
      return decide(client, ctx, id, 'approve', null, { invoiceId: data.invoiceId, changed }, changed.length > 0);
    });
  }

  /** Morgonrundan: senaste sparade körning per bolag och en färsk sammanställning. */
  @Get('morning-round')
  morningRound(@Ctx() ctx: RequestContext) {
    const ids = requireRead(ctx);
    return withContext(dbContext(ctx, ids), async (_db, client) => {
      const live = [];
      for (const id of ids) live.push(await compileMorningRound(client, id));
      const stored = (
        await client.query(
          `select distinct on (r.company_id) ${RUN_COLUMNS} from automation_run r
           where r.automation_key = 'morning_round' and r.status = 'succeeded'
           order by r.company_id, r.created_at desc`,
        )
      ).rows;
      return { live, stored };
    });
  }

  /**
   * Mätning per funktion och bolag: körningar, AI-anrop och kostnad, förslag per
   * utfall, träffsäkerhet (godkända utan ändring av alla hanterade), uppskattad
   * tidsbesparing och det som återstår att hantera manuellt.
   */
  @Get('usage')
  usage(@Ctx() ctx: RequestContext, @Query('month') month?: string) {
    const ids = requireRead(ctx);
    const m = month && /^\d{4}-\d{2}$/.test(month) ? `${month}-01` : null;
    return withContext(dbContext(ctx, ids), async (_db, client) => {
      const params = [m];
      const runs = (
        await client.query(
          `select r.company_id as "companyId", r.automation_key as feature, count(*)::int as runs,
                  count(*) filter (where r.status = 'succeeded')::int as succeeded,
                  count(*) filter (where r.status = 'failed')::int as failed,
                  coalesce(sum(r.items_created), 0)::int as "itemsCreated",
                  coalesce(sum(r.minutes_saved), 0)::float as "minutesSaved"
           from automation_run r
           where r.created_at >= coalesce($1::date, date_trunc('month', now())) and r.created_at < coalesce($1::date, date_trunc('month', now())) + interval '1 month'
           group by 1, 2`,
          params,
        )
      ).rows;
      const calls = (
        await client.query(
          `select c.company_id as "companyId", c.feature, count(*) filter (where c.status <> 'blocked')::int as calls,
                  count(*) filter (where c.status = 'failed')::int as failed,
                  count(*) filter (where c.status = 'blocked')::int as blocked,
                  coalesce(sum(coalesce(c.cost_ore, c.reserved_ore)) filter (where c.status in ('reserved','succeeded','failed')), 0)::float as "costOre"
           from ai_call c
           where c.created_at >= coalesce($1::date, date_trunc('month', now())) and c.created_at < coalesce($1::date, date_trunc('month', now())) + interval '1 month'
           group by 1, 2`,
          params,
        )
      ).rows;
      const sugg = (
        await client.query(
          `select s.company_id as "companyId", s.feature,
                  count(*)::int as total,
                  count(*) filter (where s.status = 'proposed')::int as open,
                  count(*) filter (where s.status = 'approved')::int as approved,
                  count(*) filter (where s.status = 'modified')::int as modified,
                  count(*) filter (where s.status = 'rejected')::int as rejected,
                  count(*) filter (where s.status = 'stale')::int as stale
           from ai_suggestion s
           where s.created_at >= coalesce($1::date, date_trunc('month', now())) and s.created_at < coalesce($1::date, date_trunc('month', now())) + interval '1 month'
           group by 1, 2`,
          params,
        )
      ).rows;
      const key = (r: { companyId: string; feature: string }) => `${r.companyId}|${r.feature}`;
      const rows = new Map<string, Record<string, unknown>>();
      for (const list of [runs, calls, sugg]) for (const r of list) rows.set(key(r), { ...(rows.get(key(r)) ?? {}), ...r });
      return [...rows.values()].map((r) => {
        const decided = Number(r.approved ?? 0) + Number(r.modified ?? 0) + Number(r.rejected ?? 0);
        const t = getTemplate(String(r.feature));
        return {
          ...r,
          // Andel förslag som godkändes utan ändring, av dem som hanterats. Uppmätt, inte AI:ns egen bedömning.
          accuracy: decided ? Number(r.approved ?? 0) / decided : null,
          minutesSaved: Number(r.minutesSaved ?? 0) + (Number(r.approved ?? 0) + Number(r.modified ?? 0)) * (t?.kind === 'ai' ? t.minutesPerItem ?? 0 : 0),
          remainingManual: Number(r.open ?? 0),
        };
      });
    });
  }
}
