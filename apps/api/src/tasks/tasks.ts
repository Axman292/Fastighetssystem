import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { today } from '../common/money';
import { addDays, addMonths } from '../compliance/compliance';
import type { RequestContext } from '../auth/request-context';

/** Lägga upp, ändra och se alla uppgifter i bolaget. */
export const MANAGE = 'task.manage';
/** Se och bocka av sina egna uppgifter (fastighetsskötare). */
export const OWN = 'task.own';

export const UNITS = ['day', 'week', 'month', 'year'] as const;
export type Unit = (typeof UNITS)[number];

const UNIT_WORD: Record<Unit, [string, string]> = {
  day: ['dag', 'dagar'],
  week: ['vecka', 'veckor'],
  month: ['månad', 'månader'],
  year: ['år', 'år'],
};

/** "Var 10:e månad", "Varje vecka", "Var 2:a vecka". */
export function intervalLabel(count: number | null, unit: Unit | null): string {
  if (!count || !unit) return 'En gång';
  if (count === 1) return unit === 'year' ? 'Varje år' : `Varje ${UNIT_WORD[unit][0]}`;
  const suffix = count % 10 === 1 || count % 10 === 2 ? (count % 100 === 11 || count % 100 === 12 ? 'e' : 'a') : 'e';
  return `Var ${count}:${suffix} ${UNIT_WORD[unit][0]}`;
}

/** Ett intervall efter ett datum. Månader stannar på månadens sista dag (31 jan + 1 mån = 28/29 feb). */
export function advance(iso: string, count: number, unit: Unit): string {
  switch (unit) {
    case 'day':
      return addDays(iso, count);
    case 'week':
      return addDays(iso, 7 * count);
    case 'month':
      return addMonths(iso, count);
    case 'year':
      return addMonths(iso, 12 * count);
  }
}

/**
 * Nästa datum när en återkommande uppgift bockas av. Räknas från dagen den gjordes,
 * eller från planerat datum när schemat ska hålla fasta dagar. Med fasta dagar hoppar
 * det fram tills datumet ligger efter dagen den gjordes, så att en sen avbockning inte
 * lämnar uppgiften försenad.
 */
export function nextDueAfter(
  t: { intervalCount: number | null; intervalUnit: Unit | null; scheduleFrom: 'done' | 'due'; nextDue: string | null },
  doneDate: string,
): string | null {
  if (!t.intervalCount || !t.intervalUnit) return null;
  if (t.scheduleFrom === 'due' && t.nextDue) {
    let next = advance(t.nextDue, t.intervalCount, t.intervalUnit);
    for (let i = 0; i < 1000 && next <= doneDate; i++) next = advance(next, t.intervalCount, t.intervalUnit);
    return next;
  }
  return advance(doneDate, t.intervalCount, t.intervalUnit);
}

export type TaskStatus = 'overdue' | 'today' | 'due' | 'upcoming' | 'no_date' | 'done' | 'inactive';

export const STATUS_LABEL: Record<TaskStatus, string> = {
  overdue: 'Försenad',
  today: 'Idag',
  due: 'Snart',
  upcoming: 'Längre fram',
  no_date: 'Utan datum',
  done: 'Klar',
  inactive: 'Pausad',
};

/** Status ur nästa datum och framförhållningen. Uppgifter som är försenade, idag, snart eller utan datum ska göras. */
export function taskStatus(t: { active: boolean; done: boolean; nextDue: string | null; leadDays: number }, now = today()): TaskStatus {
  if (!t.active) return 'inactive';
  if (t.done) return 'done';
  if (!t.nextDue) return 'no_date';
  if (t.nextDue < now) return 'overdue';
  if (t.nextDue === now) return 'today';
  if (t.nextDue <= addDays(now, t.leadDays)) return 'due';
  return 'upcoming';
}

export const TODO_STATUSES: TaskStatus[] = ['overdue', 'today', 'due', 'no_date'];

// ---------------------------------------------------------------------
// Läsa
// ---------------------------------------------------------------------

export const TASK_COLUMNS = `
  t.id, t.company_id as "companyId", c.name as "companyName", t.property_id as "propertyId", p.name as "propertyName",
  coalesce(o.address_line, p.address_line) as "addressLine", t.object_id as "objectId", o.object_nr as "objectNr",
  t.title, t.description, t.location, t.assignee_user_id as "assigneeUserId", u.name as "assigneeName", t.priority,
  t.interval_count as "intervalCount", t.interval_unit as "intervalUnit", t.schedule_from as "scheduleFrom",
  t.next_due::text as "nextDue", t.last_done::text as "lastDone", t.lead_days as "leadDays", t.checklist, t.done, t.active,
  t.created_at as "createdAt", cb.name as "createdByName", t.updated_at as "updatedAt"`;
export const TASK_FROM = `
  from task t
  join company c on c.id = t.company_id
  left join property p on p.id = t.property_id
  left join rental_object o on o.id = t.object_id
  left join app_user u on u.id = t.assignee_user_id
  left join app_user cb on cb.id = t.created_by`;

export interface TaskRow {
  id: string;
  companyId: string;
  companyName: string;
  propertyId: string | null;
  assigneeUserId: string | null;
  title: string;
  intervalCount: number | null;
  intervalUnit: Unit | null;
  scheduleFrom: 'done' | 'due';
  nextDue: string | null;
  lastDone: string | null;
  leadDays: number;
  checklist: string[];
  done: boolean;
  active: boolean;
  [k: string]: unknown;
}

export function decorate<T extends TaskRow>(r: T, now = today()) {
  const status = taskStatus(r, now);
  return { ...r, status, statusLabel: STATUS_LABEL[status], intervalLabel: intervalLabel(r.intervalCount, r.intervalUnit) };
}

export async function loadTask(client: PoolClient, id: string) {
  const row = (await client.query(`select ${TASK_COLUMNS} ${TASK_FROM} where t.id = $1`, [id])).rows[0] as TaskRow | undefined;
  if (!row) throw new NotFoundException('Uppgiften finns inte');
  const completions = (
    await client.query(
      `select x.id, x.done_date::text as "doneDate", x.due_date::text as "dueDate", x.next_due::text as "nextDue", x.note, x.checklist,
              x.done_by as "doneBy", u.name as "doneByName", x.created_at as "createdAt"
       from task_completion x left join app_user u on u.id = x.done_by
       where x.task_id = $1 order by x.done_date desc, x.created_at desc limit 200`,
      [id],
    )
  ).rows as { id: string; doneDate: string; dueDate: string | null; doneBy: string | null; createdAt: string }[];
  return { ...decorate(row), completions };
}

// ---------------------------------------------------------------------
// Behörighet
// ---------------------------------------------------------------------

/** Bolag där användaren har någon av rättigheterna. */
export function companiesWith(ctx: RequestContext, ...permissions: string[]): string[] {
  return ctx.access.filter((a) => permissions.some((p) => a.permissions.includes(p))).map((a) => a.companyId);
}

export function has(ctx: RequestContext, companyId: string, permission: string): boolean {
  return !!ctx.access.find((a) => a.companyId === companyId)?.permissions.includes(permission);
}

/** Den som får bocka av: förvaltare med task.manage, eller den uppgiften är tilldelad med task.own. */
export function assertCanComplete(ctx: RequestContext, t: { companyId: string; assigneeUserId: string | null }) {
  if (has(ctx, t.companyId, MANAGE)) return;
  if (has(ctx, t.companyId, OWN) && t.assigneeUserId === ctx.userId) return;
  throw new ForbiddenException('Uppgiften är inte din');
}

// ---------------------------------------------------------------------
// Bocka av och ångra
// ---------------------------------------------------------------------

export interface CompleteInput {
  doneDate: string;
  note: string | null;
  checklist: { text: string; done: boolean }[];
}

export async function completeTask(client: PoolClient, ctx: RequestContext, id: string, v: CompleteInput) {
  const t = (await client.query(`select ${TASK_COLUMNS} ${TASK_FROM} where t.id = $1 for update of t`, [id])).rows[0] as TaskRow | undefined;
  if (!t) throw new NotFoundException('Uppgiften finns inte');
  assertCanComplete(ctx, t);
  if (!t.active) throw new BadRequestException('Uppgiften är pausad');
  if (t.done) throw new BadRequestException('Uppgiften är redan klar');
  if (v.doneDate > today()) throw new BadRequestException('Datumet kan inte ligga i framtiden');
  const next = nextDueAfter(t, v.doneDate);
  const recurring = !!t.intervalCount;
  await client.query(
    `insert into task_completion (company_id, task_id, done_date, due_date, done_by, note, checklist, next_due)
     values ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [t.companyId, id, v.doneDate, t.nextDue, ctx.userId, v.note, JSON.stringify(v.checklist), next],
  );
  await client.query(
    `update task set last_done = greatest(last_done, $2::date), next_due = $3, done = $4 where id = $1`,
    [id, v.doneDate, next, !recurring],
  );
  return next;
}

/** Ångrar den senaste avbockningen: datumet återställs. Bara den senaste kan ångras. */
export async function undoCompletion(client: PoolClient, ctx: RequestContext, taskId: string, completionId: string) {
  const t = (await client.query(`select ${TASK_COLUMNS} ${TASK_FROM} where t.id = $1 for update of t`, [taskId])).rows[0] as TaskRow | undefined;
  if (!t) throw new NotFoundException('Uppgiften finns inte');
  const rows = (
    await client.query(
      `select id, done_date::text as "doneDate", due_date::text as "dueDate", done_by as "doneBy"
       from task_completion where task_id = $1 order by done_date desc, created_at desc limit 2`,
      [taskId],
    )
  ).rows as { id: string; doneDate: string; dueDate: string | null; doneBy: string | null }[];
  const latest = rows[0];
  if (!latest || latest.id !== completionId) throw new BadRequestException('Bara den senaste avbockningen kan ångras');
  // Fastighetsskötaren kan ångra sin egen avbockning; förvaltaren kan ångra alla.
  if (!has(ctx, t.companyId, MANAGE)) {
    assertCanComplete(ctx, t);
    if (latest.doneBy !== ctx.userId) throw new ForbiddenException('Du kan bara ångra din egen avbockning');
  }
  await client.query('delete from task_completion where id = $1', [completionId]);
  await client.query(`update task set next_due = $2, last_done = $3, done = false where id = $1`, [taskId, latest.dueDate, rows[1]?.doneDate ?? null]);
}

// ---------------------------------------------------------------------
// Kontroller
// ---------------------------------------------------------------------

/** Kontrollerar att fastighet, objekt och ansvarig hör till bolaget. */
export async function checkRefs(
  client: PoolClient,
  companyId: string,
  v: { propertyId?: string | null; objectId?: string | null; assigneeUserId?: string | null },
) {
  if (v.propertyId) {
    const p = await client.query('select 1 from property where id = $1 and company_id = $2', [v.propertyId, companyId]);
    if (!p.rowCount) throw new BadRequestException('Fastigheten finns inte i bolaget');
  }
  if (v.objectId) {
    if (!v.propertyId) throw new BadRequestException('Välj fastighet för objektet');
    const o = await client.query('select 1 from rental_object where id = $1 and property_id = $2 and company_id = $3', [v.objectId, v.propertyId, companyId]);
    if (!o.rowCount) throw new BadRequestException('Objektet hör inte till fastigheten');
  }
  if (v.assigneeUserId) {
    const u = await client.query(
      `select 1 from app_user u where u.id = $1 and u.active and (u.is_group_admin or exists (
         select 1 from membership m where m.user_id = u.id and m.company_id = $2 and (m.valid_until is null or m.valid_until >= current_date)))`,
      [v.assigneeUserId, companyId],
    );
    if (!u.rowCount) throw new BadRequestException('Personen har inte tillgång till bolaget');
  }
}
