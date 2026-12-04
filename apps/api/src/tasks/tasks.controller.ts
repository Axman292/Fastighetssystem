import { BadRequestException, Body, Controller, Delete, Get, HttpCode, NotFoundException, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import { z } from 'zod';
import { isoDate, today } from '../common/money';
import { parse } from '../common/validation';
import { withContext } from '../db/db';
import { Ctx, dbContext, RequestContext, requireCompany } from '../auth/request-context';
import { registerDashboardExtra } from '../dashboard/extras';
import { addDays } from '../compliance/compliance';
import {
  checkRefs,
  completeTask,
  decorate,
  intervalLabel,
  loadTask,
  MANAGE,
  TASK_COLUMNS,
  TASK_FROM,
  TaskRow,
  TODO_STATUSES,
  undoCompletion,
  UNITS,
} from './tasks';

// Kortet "Uppgifter att göra" på startsidan, när det finns uppgifter
registerDashboardExtra(async (client) => {
  const rows = (
    await client.query(`select t.next_due::text as "nextDue", t.lead_days as "leadDays", t.done, t.active from task t where t.active and not t.done`)
  ).rows as { nextDue: string | null; leadDays: number; done: boolean; active: boolean }[];
  if (!rows.length) return null;
  const now = today();
  const late = rows.filter((r) => r.nextDue && r.nextDue < now).length;
  const todo = rows.filter((r) => !r.nextDue || r.nextDue <= addDays(now, r.leadDays)).length;
  return {
    key: 'tasks',
    label: 'Uppgifter att göra',
    value: String(todo),
    sub: late ? `${late} försenade` : todo ? 'inga försenade' : 'allt är gjort',
    href: '/uppgifter',
    tone: late ? 'bad' : todo ? 'warn' : 'neutral',
  };
});

const optText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullable()
    .optional()
    .transform((v) => (v ? v : null));
const optUuid = z
  .string()
  .uuid()
  .nullable()
  .optional()
  .or(z.literal('').transform(() => null))
  .transform((v) => v ?? null);
const optDate = isoDate
  .nullable()
  .optional()
  .or(z.literal('').transform(() => null))
  .transform((v) => v ?? null);

export const checklistSchema = z.array(z.string().trim().min(1).max(300)).max(50).default([]);

export const taskSchema = z
  .object({
    propertyId: optUuid,
    objectId: optUuid,
    title: z.string().trim().min(1, 'Skriv vad som ska göras').max(200),
    description: optText(5000),
    location: optText(200),
    assigneeUserId: optUuid,
    priority: z.enum(['normal', 'high']).default('normal'),
    /** Tomt = engångsuppgift. */
    intervalCount: z.number().int().min(1, 'Minst 1').max(366, 'Högst 366').nullable().optional(),
    intervalUnit: z.enum(UNITS).nullable().optional(),
    scheduleFrom: z.enum(['done', 'due']).default('done'),
    nextDue: optDate,
    leadDays: z.number().int().min(0).max(365).default(7),
    checklist: checklistSchema,
    active: z.boolean().default(true),
  })
  .transform((v) => (v.intervalCount && v.intervalUnit ? v : { ...v, intervalCount: null, intervalUnit: null }));

export const completeSchema = z.object({
  doneDate: isoDate.optional(),
  note: optText(2000),
  checklist: z.array(z.object({ text: z.string().trim().min(1).max(300), done: z.boolean() })).max(50).default([]),
});

@Controller('tasks')
export class TasksController {
  /** Uppgifter i valt bolag (eller koncernen). status: todo (standard), upcoming, done, inactive, all. */
  @Get()
  list(
    @Ctx() ctx: RequestContext,
    @Query('status') status = 'todo',
    @Query('assigneeUserId') assignee?: string,
    @Query('propertyId') propertyId?: string,
    @Query('q') q?: string,
  ) {
    const uuid = (v?: string) => (v && /^[0-9a-f-]{36}$/i.test(v) ? v : null);
    return withContext(dbContext(ctx), async (_db, client) => {
      const rows = (
        await client.query(
          `select ${TASK_COLUMNS},
                  (select count(*)::int from task_completion x where x.task_id = t.id) as "completionCount"
           ${TASK_FROM}
           where ($1::uuid is null or t.property_id = $1)
             and ($2::text = '' or ($2 = 'none' and t.assignee_user_id is null) or t.assignee_user_id::text = $2)
             and ($3::text = '' or t.title ilike '%' || $3 || '%' or t.description ilike '%' || $3 || '%'
                  or t.location ilike '%' || $3 || '%' or p.name ilike '%' || $3 || '%')
           order by t.next_due nulls last, t.title
           limit 2000`,
          [uuid(propertyId), assignee === 'none' ? 'none' : (uuid(assignee) ?? ''), (q ?? '').trim().slice(0, 100)],
        )
      ).rows as TaskRow[];
      const now = today();
      const all = rows.map((r) => decorate(r, now));
      const want = (s: string) => {
        if (status === 'all') return true;
        if (status === 'todo') return (TODO_STATUSES as string[]).includes(s);
        return s === status;
      };
      return all.filter((r) => want(r.status));
    });
  }

  @Get('summary')
  summary(@Ctx() ctx: RequestContext) {
    return withContext(dbContext(ctx), async (_db, client) => {
      const rows = (await client.query(`select ${TASK_COLUMNS} ${TASK_FROM}`)).rows as TaskRow[];
      const now = today();
      const st = rows.map((r) => decorate(r, now).status);
      const doneLast30 = (await client.query(`select count(*)::int as n from task_completion where done_date >= $1`, [addDays(now, -30)])).rows[0].n as number;
      return {
        overdue: st.filter((s) => s === 'overdue').length,
        todo: st.filter((s) => (TODO_STATUSES as string[]).includes(s)).length,
        upcoming: st.filter((s) => s === 'upcoming').length,
        recurring: rows.filter((r) => r.active && r.intervalCount).length,
        unassigned: rows.filter((r) => r.active && !r.done && !r.assigneeUserId).length,
        doneLast30,
      };
    });
  }

  /** Fastigheter, objekt och personer att välja bland i valt bolag. */
  @Get('options')
  options(@Ctx() ctx: RequestContext) {
    return withContext(dbContext(ctx), async (_db, client) => {
      const companyId = ctx.activeCompanyId;
      const properties = (
        await client.query(`select id, name, designation, company_id as "companyId" from property where sold_date is null order by name`)
      ).rows;
      const objects = (
        await client.query(
          `select o.id, o.object_nr as "objectNr", o.property_id as "propertyId", o.type
           from rental_object o join property p on p.id = o.property_id where p.sold_date is null order by o.object_nr`,
        )
      ).rows;
      // Personer med tillgång till bolaget, med roll. Fastighetsskötare först.
      const users = companyId
        ? (
            await client.query(
              `select u.id, u.name, coalesce(r.name, 'Koncernadministratör') as "roleName", coalesce(r.key, 'group_admin') as "roleKey"
               from app_user u
               left join membership m on m.user_id = u.id and m.company_id = $1 and (m.valid_until is null or m.valid_until >= current_date)
               left join role r on r.id = m.role_id
               where u.active and (u.is_group_admin or m.id is not null)
               order by (r.key = 'caretaker') desc nulls last, u.name`,
              [companyId],
            )
          ).rows
        : [];
      return { properties, objects, users, units: UNITS.map((u) => ({ value: u, label: intervalLabel(1, u) })) };
    });
  }

  @Get(':id')
  get(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string) {
    return withContext(dbContext(ctx), (_db, client) => loadTask(client, id));
  }

  @Post()
  create(@Ctx() ctx: RequestContext, @Body() body: unknown) {
    const companyId = requireCompany(ctx, MANAGE);
    const v = parse(taskSchema, body);
    return withContext(dbContext(ctx), async (_db, client) => {
      await checkRefs(client, companyId, v);
      const nextDue = v.nextDue ?? (v.intervalCount ? today() : null);
      const r = await client.query(
        `insert into task (company_id, property_id, object_id, title, description, location, assignee_user_id, priority,
                           interval_count, interval_unit, schedule_from, next_due, lead_days, checklist, active)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15) returning id`,
        [companyId, v.propertyId, v.objectId, v.title, v.description, v.location, v.assigneeUserId, v.priority,
         v.intervalCount, v.intervalUnit, v.scheduleFrom, nextDue, v.leadDays, JSON.stringify(v.checklist), v.active],
      );
      return loadTask(client, r.rows[0].id);
    });
  }

  @Put(':id')
  update(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const companyId = requireCompany(ctx, MANAGE);
    const v = parse(taskSchema, body);
    return withContext(dbContext(ctx), async (_db, client) => {
      const cur = (await client.query('select done from task where id = $1 and company_id = $2', [id, companyId])).rows[0];
      if (!cur) throw new NotFoundException('Uppgiften finns inte i valt bolag');
      await checkRefs(client, companyId, v);
      // En klar engångsuppgift som görs återkommande blir aktuell igen
      const done = cur.done && !v.intervalCount;
      if (v.intervalCount && !v.nextDue) throw new BadRequestException('Ange nästa datum för en återkommande uppgift');
      await client.query(
        `update task set property_id = $2, object_id = $3, title = $4, description = $5, location = $6, assignee_user_id = $7, priority = $8,
                interval_count = $9, interval_unit = $10, schedule_from = $11, next_due = $12, lead_days = $13, checklist = $14, active = $15, done = $16
         where id = $1`,
        [id, v.propertyId, v.objectId, v.title, v.description, v.location, v.assigneeUserId, v.priority,
         v.intervalCount, v.intervalUnit, v.scheduleFrom, done ? null : v.nextDue, v.leadDays, JSON.stringify(v.checklist), v.active, done],
      );
      return loadTask(client, id);
    });
  }

  @Delete(':id')
  @HttpCode(204)
  async remove(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string) {
    const companyId = requireCompany(ctx, MANAGE);
    await withContext(dbContext(ctx), async (_db, client) => {
      const r = await client.query('delete from task where id = $1 and company_id = $2', [id, companyId]);
      if (!r.rowCount) throw new NotFoundException('Uppgiften finns inte i valt bolag');
    });
  }

  /** Bockar av uppgiften. Återkommande uppgifter får nästa datum. */
  @Post(':id/complete')
  complete(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const v = parse(completeSchema, body);
    return withContext(dbContext(ctx), async (_db, client) => {
      await completeTask(client, ctx, id, { doneDate: v.doneDate ?? today(), note: v.note, checklist: v.checklist });
      return loadTask(client, id);
    });
  }

  @Delete(':id/completions/:completionId')
  undo(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string, @Param('completionId', ParseUUIDPipe) completionId: string) {
    return withContext(dbContext(ctx), async (_db, client) => {
      await undoCompletion(client, ctx, id, completionId);
      return loadTask(client, id);
    });
  }
}
