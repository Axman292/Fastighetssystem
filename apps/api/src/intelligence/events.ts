import type { PoolClient } from 'pg';
import { getPool, withContext } from '../db/db';
import { AUTONOMY } from './autonomy';
import { allTemplates } from './registry';
import { enqueue } from './runner';

/**
 * Domänhändelser. En modul publicerar en händelse i samma transaktion som
 * ändringen, så att händelsen bara finns om ändringen sparades. Dispatchern
 * startar sedan de automationer som lyssnar på händelsen, en gång per händelse.
 */
export async function publishEvent(
  client: PoolClient,
  companyId: string,
  type: string,
  subject: { type?: string; id?: string } = {},
  payload: Record<string, unknown> = {},
): Promise<string> {
  const { rows } = await client.query(
    `insert into domain_event (company_id, type, subject_type, subject_id, payload, created_by)
     values ($1, $2, $3, $4, $5, app.current_user_id()) returning id`,
    [companyId, type, subject.type ?? null, subject.id ?? null, JSON.stringify(payload)],
  );
  return rows[0].id;
}

/** Läser obehandlade händelser och lägger körningar i kön. Returnerar antal händelser. */
export async function dispatchEvents(limit = 200): Promise<number> {
  const listeners = allTemplates().filter((t) => !t.planned && t.events?.length);
  const client = await getPool().connect();
  let handled = 0;
  try {
    await client.query('begin');
    const { rows } = await client.query(
      `select e.id, e.company_id as "companyId", e.type, c.group_id as "groupId"
       from domain_event e join company c on c.id = e.company_id
       where e.processed_at is null order by e.occurred_at limit $1 for update of e skip locked`,
      [limit],
    );
    for (const e of rows) {
      const keys = listeners.filter((t) => t.events!.includes(e.type)).map((t) => t.key);
      if (keys.length) {
        const enabled = (
          await client.query(
            `select automation_key from automation_setting where company_id = $1 and automation_key = any($2) and autonomy >= $3`,
            [e.companyId, keys, AUTONOMY.OBSERVE],
          )
        ).rows.map((r) => r.automation_key as string);
        for (const key of enabled) {
          await withContext({ userId: '', groupId: e.groupId, companyIds: [e.companyId] }, (_db, c) =>
            enqueue(c, e.companyId, key, 'event', `event:${e.id}`),
          );
        }
      }
      await client.query(`update domain_event set processed_at = now() where id = $1`, [e.id]);
      handled += 1;
    }
    await client.query('commit');
  } catch (err) {
    await client.query('rollback').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
  return handled;
}
