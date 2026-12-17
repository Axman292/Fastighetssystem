import { Injectable, Logger, OnApplicationBootstrap, OnApplicationShutdown } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { getPool, withContext } from '../db/db';
import { AUTONOMY } from './autonomy';
import { isPaused, loadSetting } from './control';
import { getTemplate } from './registry';

export type Trigger = 'schedule' | 'manual' | 'event' | 'test';

export interface RunRow {
  id: string;
  companyId: string;
  automationKey: string;
  trigger: Trigger;
  idempotencyKey: string;
  status: string;
  attempts: number;
  maxAttempts: number;
  startedAt: string | null;
  finishedAt: string | null;
  error: string | null;
  summary: string | null;
  result: unknown;
  itemsCreated: number;
  minutesSaved: number;
  aiCostOre: number;
  createdAt: string;
}

export const RUN_COLUMNS = `r.id, r.company_id as "companyId", r.automation_key as "automationKey", r.trigger,
  r.idempotency_key as "idempotencyKey", r.status, r.attempts, r.max_attempts as "maxAttempts",
  r.started_at as "startedAt", r.finished_at as "finishedAt", r.error, r.summary, r.result,
  r.items_created as "itemsCreated", r.minutes_saved::float as "minutesSaved", r.ai_cost_ore::float as "aiCostOre",
  r.created_at as "createdAt"`;

/**
 * Lägger en körning i kön. Samma idempotensnyckel ger samma körning tillbaka,
 * så att ett schema, en händelse eller ett dubbelklick aldrig kör arbetet två gånger.
 */
export async function enqueue(client: PoolClient, companyId: string, key: string, trigger: Trigger, idempotencyKey: string): Promise<RunRow> {
  const ins = await client.query(
    `insert into automation_run (company_id, automation_key, trigger, idempotency_key, created_by)
     values ($1, $2, $3, $4, app.current_user_id())
     on conflict (company_id, automation_key, idempotency_key) do nothing
     returning id`,
    [companyId, key, trigger, idempotencyKey],
  );
  const { rows } = await client.query(
    `select ${RUN_COLUMNS} from automation_run r where r.company_id = $1 and r.automation_key = $2 and r.idempotency_key = $3`,
    [companyId, key, idempotencyKey],
  );
  return { ...rows[0], created: Boolean(ins.rows[0]) } as RunRow;
}

/** Väntetid före nästa försök: 1, 4, 16 ... minuter. */
export function backoffMs(attempts: number): number {
  return 60_000 * 4 ** Math.max(0, attempts - 1);
}

/** Tar nästa körning som är redo och markerar den som pågående. */
async function claimNext(runId?: string): Promise<{ id: string; companyId: string; groupId: string; automationKey: string; trigger: Trigger; attempts: number; maxAttempts: number } | null> {
  const { rows } = await getPool().query(
    `update automation_run r set status = 'running', attempts = r.attempts + 1, started_at = now()
     from company c
     where c.id = r.company_id and r.id = (
       select id from automation_run
       where status = 'queued' and ($1::uuid is null or id = $1::uuid) and ($1::uuid is not null or next_attempt_at <= now())
       order by next_attempt_at limit 1 for update skip locked)
     returning r.id, r.company_id as "companyId", c.group_id as "groupId", r.automation_key as "automationKey",
               r.trigger, r.attempts, r.max_attempts as "maxAttempts"`,
    [runId ?? null],
  );
  return rows[0] ?? null;
}

async function finish(id: string, fields: { status: string; error?: string | null; summary?: string | null; result?: unknown; itemsCreated?: number; minutesSaved?: number; aiCostOre?: number; retryAt?: Date }) {
  await getPool().query(
    `update automation_run set status = $2, error = $3, summary = $4, result = $5, items_created = $6, minutes_saved = $7,
            ai_cost_ore = ai_cost_ore + $8, finished_at = case when $2 = 'queued' then null else now() end,
            next_attempt_at = coalesce($9, next_attempt_at)
     where id = $1`,
    [
      id,
      fields.status,
      fields.error?.slice(0, 2000) ?? null,
      fields.summary?.slice(0, 1000) ?? null,
      fields.result === undefined ? null : JSON.stringify(fields.result),
      fields.itemsCreated ?? 0,
      fields.minutesSaved ?? 0,
      fields.aiCostOre ?? 0,
      fields.retryAt ?? null,
    ],
  );
}

/**
 * Kör en körning som redan är markerad som pågående. Kontrollerar nödstoppet och
 * att automationen är påslagen precis innan den körs, inte bara när den lades i kön.
 */
async function execute(job: NonNullable<Awaited<ReturnType<typeof claimNext>>>): Promise<void> {
  const db = { userId: '', groupId: job.groupId, companyIds: [job.companyId] };
  const template = getTemplate(job.automationKey);
  try {
    const { paused, setting, event } = await withContext(db, async (_d, client) => {
      const run = (await client.query(`select idempotency_key from automation_run where id = $1`, [job.id])).rows[0];
      const eventId = typeof run?.idempotency_key === 'string' && run.idempotency_key.startsWith('event:') ? run.idempotency_key.slice(6) : null;
      const ev = eventId
        ? (
            await client.query(
              `select id, type, subject_type as "subjectType", subject_id as "subjectId", payload from domain_event where id = $1`,
              [eventId],
            )
          ).rows[0]
        : undefined;
      return { paused: await isPaused(client, job.groupId), setting: await loadSetting(client, job.companyId, job.automationKey), event: ev };
    });
    if (paused) return finish(job.id, { status: 'cancelled', summary: 'Stoppad: all agentisk aktivitet är pausad' });
    if (!template || template.planned || !template.handler) return finish(job.id, { status: 'skipped', summary: 'Mallen finns inte i den här versionen' });
    if (setting.autonomy < AUTONOMY.OBSERVE) return finish(job.id, { status: 'skipped', summary: 'Automationen är avstängd för bolaget' });

    const out = await template.handler({
      db,
      tx: (fn) => withContext(db, (_d, client) => fn(client)),
      companyId: job.companyId,
      groupId: job.groupId,
      runId: job.id,
      trigger: job.trigger,
      setting,
      event,
    });
    await finish(job.id, {
      status: 'succeeded',
      summary: out.summary,
      result: out.result,
      itemsCreated: out.itemsCreated,
      minutesSaved: out.minutesSaved,
      aiCostOre: out.aiCostOre,
    });
  } catch (e) {
    const message = (e as Error).message || 'Okänt fel';
    if (job.attempts < job.maxAttempts) {
      await finish(job.id, { status: 'queued', error: message, summary: `Försök ${job.attempts} misslyckades, försöker igen`, retryAt: new Date(Date.now() + backoffMs(job.attempts)) });
    } else {
      await finish(job.id, { status: 'failed', error: message, summary: `Misslyckades efter ${job.attempts} försök` });
    }
  }
}

/** Kör en bestämd körning direkt (Kör nu i Automation Center). */
export async function runNow(runId: string): Promise<void> {
  const job = await claimNext(runId);
  if (job) await execute(job);
}

/** Kör det som står på tur i kön. Returnerar antal körningar. */
export async function processQueue(max = 20): Promise<number> {
  // Körningar som fastnat som pågående (till exempel om servern startades om) läggs tillbaka.
  await getPool().query(
    `update automation_run set status = case when attempts >= max_attempts then 'failed' else 'queued' end,
            error = 'Körningen avbröts oväntat', finished_at = case when attempts >= max_attempts then now() end
     where status = 'running' and started_at < now() - interval '30 minutes'`,
  );
  let n = 0;
  while (n < max) {
    const job = await claimNext();
    if (!job) break;
    await execute(job);
    n += 1;
  }
  return n;
}

/**
 * Lägger schemalagda körningar i kön: påslagna automationer med klockslag, där
 * dagens veckodag ingår, klockan har passerat och dagen inte redan är schemalagd.
 */
export async function scheduleDue(): Promise<number> {
  const { rows } = await getPool().query(
    `select s.company_id as "companyId", c.group_id as "groupId", s.automation_key as "key", current_date::text as day
     from automation_setting s join company c on c.id = s.company_id
     where s.autonomy >= ${AUTONOMY.OBSERVE} and s.schedule_time is not null and c.active
       and extract(isodow from current_date)::smallint = any (s.schedule_days)
       and localtime >= s.schedule_time
       and (s.last_scheduled_for is null or s.last_scheduled_for < current_date)`,
  );
  for (const r of rows) {
    if (!getTemplate(r.key) || getTemplate(r.key)!.planned) continue;
    await withContext({ userId: '', groupId: r.groupId, companyIds: [r.companyId] }, async (_d, client) => {
      if (await isPaused(client, r.groupId)) return;
      await enqueue(client, r.companyId, r.key, 'schedule', `schedule:${r.day}`);
      await client.query(`update automation_setting set last_scheduled_for = $3 where company_id = $1 and automation_key = $2`, [
        r.companyId,
        r.key,
        r.day,
      ]);
    });
  }
  return rows.length;
}

/**
 * Schemaläggaren: varje minut läses händelser, scheman och kön. Stängs av med
 * AUTOMATION_SCHEDULER=off och körs aldrig i testerna. Alla automationer är
 * avstängda tills någon slår på dem per bolag, så schemaläggaren gör inget
 * förrän dess.
 */
@Injectable()
export class AutomationScheduler implements OnApplicationBootstrap, OnApplicationShutdown {
  private timer?: NodeJS.Timeout;
  private busy = false;
  private readonly log = new Logger('Automation');

  onApplicationBootstrap() {
    if (process.env.AUTOMATION_SCHEDULER === 'off' || process.env.VITEST) return;
    this.timer = setInterval(() => void this.tick(), 60_000);
    this.timer.unref();
  }

  onApplicationShutdown() {
    if (this.timer) clearInterval(this.timer);
  }

  async tick(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      const { dispatchEvents } = await import('./events');
      await dispatchEvents();
      await scheduleDue();
      await processQueue();
    } catch (e) {
      this.log.error(`Automation: ${(e as Error).message}`);
    } finally {
      this.busy = false;
    }
  }
}
