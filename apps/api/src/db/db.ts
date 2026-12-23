import { Logger } from '@nestjs/common';
import { Pool, PoolClient } from 'pg';
import { drizzle, NodePgDatabase } from 'drizzle-orm/node-postgres';
import { TIME_ZONE } from '../common/money';
import * as schema from './schema';

export type Db = NodePgDatabase<typeof schema>;

/** Det som avgör vad databasen släpper igenom för ett anrop. */
export interface DbContext {
  userId: string;
  groupId: string;
  /** Bolag som RLS ska släppa igenom i den här transaktionen. */
  companyIds: string[];
  requestId?: string;
}

let pool: Pool | undefined;
const log = new Logger('Databas');

/** Sådant som ska göras först när transaktionen är sparad, till exempel skicka e-post. */
const hooks = new WeakMap<PoolClient, ((ctx: DbContext) => Promise<unknown>)[]>();

/**
 * Kör fn efter att den pågående transaktionen sparats, aldrig om den rullas tillbaka.
 * Fel loggas men påverkar inte svaret, eftersom ändringen redan är sparad.
 */
export function afterCommit(client: PoolClient, fn: (ctx: DbContext) => Promise<unknown>): void {
  const list = hooks.get(client);
  if (!list) throw new Error('afterCommit kräver en transaktion från withContext');
  list.push(fn);
}

export function getPool(): Pool {
  if (!pool) {
    const connectionString = process.env.DATABASE_URL;
    if (!connectionString) throw new Error('DATABASE_URL saknas');
    pool = new Pool({ connectionString, max: 10 });
    // En vilande anslutning som databasen stänger (omstart, Neons viloläge) ger en felhändelse på poolen.
    // Utan lyssnare avslutar Node hela processen.
    pool.on('error', (err) => log.warn(`Vilande databasanslutning stängdes: ${err.message}`));
    // current_date, now()::date och datumtext i databasen ska följa svensk tid, inte UTC.
    // Migrering 0024 sätter samma standard på databasen; det här täcker en databas där den inte gick att sätta.
    pool.on('connect', (client) => {
      client.query(`set timezone to '${TIME_ZONE}'`).catch(() => undefined);
      // JIT-kompilering kostar 0,3 till 0,8 sekunder per sammanställning och ger inget tillbaka för våra frågor.
      client.query('set jit = off').catch(() => undefined);
    });
  }
  return pool;
}

export async function closePool(): Promise<void> {
  await pool?.end();
  pool = undefined;
}

/**
 * Kör fn i en transaktion som rollen fastighet_app, med bolagskontext satt.
 * Radnivåsäkerheten i databasen filtrerar sedan på app.company_ids,
 * så att ett bolags data aldrig kan läcka till ett annat även vid en bugg i koden.
 */
export async function withContext<T>(ctx: DbContext, fn: (db: Db, client: PoolClient) => Promise<T>): Promise<T> {
  const client = await getPool().connect();
  const after: ((ctx: DbContext) => Promise<unknown>)[] = [];
  hooks.set(client, after);
  let broken: Error | undefined;
  let result: T;
  // Utan lyssnare fäller en anslutning som bryts mitt i ett anrop hela processen
  const onError = (err: Error) => (broken = err);
  client.on('error', onError);
  try {
    await client.query('begin');
    await client.query('set local role fastighet_app');
    await client.query(
      `select set_config('app.user_id', $1, true),
              set_config('app.group_id', $2, true),
              set_config('app.company_ids', $3, true),
              set_config('app.request_id', $4, true),
              set_config('timezone', $5, true)`,
      [ctx.userId, ctx.groupId, toPgArray(ctx.companyIds), ctx.requestId ?? '', TIME_ZONE],
    );
    result = await fn(drizzle(client, { schema }), client);
    await client.query('commit');
  } catch (err) {
    await client.query('rollback').catch((e: Error) => (broken = e));
    throw err;
  } finally {
    hooks.delete(client);
    client.off('error', onError);
    // En anslutning som inte gick att återställa slängs i stället för att återanvändas
    client.release(broken);
  }
  for (const f of after) await f(ctx).catch((err) => log.error(`Efter sparad ändring: ${(err as Error).message}`));
  return result;
}

/** Ändrar vilka bolag RLS släpper igenom, inom pågående transaktion. */
export async function setCompanyIds(client: PoolClient, companyIds: string[]): Promise<void> {
  await client.query(`select set_config('app.company_ids', $1, true)`, [toPgArray(companyIds)]);
}

/**
 * Systemåtkomst utan RLS. Används bara för inloggning och sessioner,
 * där användarens bolag ännu inte är kända.
 */
export function systemDb(): Db {
  return drizzle(getPool(), { schema });
}

function toPgArray(ids: string[]): string {
  for (const id of ids) {
    if (!/^[0-9a-f-]{36}$/i.test(id)) throw new Error(`Ogiltigt bolags-id: ${id}`);
  }
  return `{${ids.join(',')}}`;
}
