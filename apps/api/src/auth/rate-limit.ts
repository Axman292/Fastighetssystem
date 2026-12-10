import { createHash } from 'node:crypto';
import { HttpException, HttpStatus } from '@nestjs/common';
import { getPool } from '../db/db';

/**
 * Spärr mot gissningsattacker. Räknar händelser per nyckel (t.ex. IP-adress eller
 * e-postadress) inom ett tidsfönster. Räknarna ligger i databasen (migrering 0040),
 * så de gäller även efter omstart och delas mellan flera serverprocesser.
 * Nyckeln sparas bara som hash.
 */

function keyHash(key: string): string {
  return createHash('sha256').update(`rate-limit:${key}`).digest('hex');
}

let lastCleanup = 0;

/** Tar bort gamla rader högst en gång i minuten. */
async function cleanup(now: number): Promise<void> {
  if (now - lastCleanup < 60_000) return;
  lastCleanup = now;
  await getPool().query(`delete from rate_limit_hit where hit_at < now() - interval '1 day'`);
}

export async function isLimited(key: string, limit: number, windowMs: number): Promise<boolean> {
  const { rows } = await getPool().query<{ n: number }>(
    `select count(*)::int n from rate_limit_hit where key_hash = $1 and hit_at > now() - $2 * interval '1 millisecond'`,
    [keyHash(key), windowMs],
  );
  return rows[0].n >= limit;
}

export async function record(key: string): Promise<void> {
  await getPool().query(`insert into rate_limit_hit (key_hash) values ($1)`, [keyHash(key)]);
  await cleanup(Date.now());
}

/**
 * Kastar 429 om gränsen är nådd, annars räknas försöket. Kontroll och räkning sker
 * under ett lås per nyckel, så många samtidiga anrop kan inte alla smita förbi gränsen.
 */
export async function limitOrThrow(key: string, limit: number, windowMs: number): Promise<void> {
  const h = keyHash(key);
  const client = await getPool().connect();
  let limited = false;
  try {
    await client.query('begin');
    await client.query('select pg_advisory_xact_lock(hashtext($1))', [h]);
    const { rows } = await client.query<{ n: number }>(
      `select count(*)::int n from rate_limit_hit where key_hash = $1 and hit_at > now() - $2 * interval '1 millisecond'`,
      [h, windowMs],
    );
    limited = rows[0].n >= limit;
    if (!limited) await client.query(`insert into rate_limit_hit (key_hash) values ($1)`, [h]);
    await client.query('commit');
  } catch (err) {
    await client.query('rollback').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
  if (limited) {
    throw new HttpException('För många försök. Vänta en stund och försök igen.', HttpStatus.TOO_MANY_REQUESTS);
  }
  await cleanup(Date.now());
}

/** Bara för tester: nollställer alla räknare. */
export async function clearLimits(): Promise<void> {
  await getPool().query('delete from rate_limit_hit');
}

export const LIMITS = {
  /** Felaktiga inloggningar per IP-adress */
  loginFailuresPerIp: { limit: Number(process.env.LOGIN_FAILURES_PER_IP ?? 30), windowMs: 15 * 60_000 },
  /** Begäran om nytt lösenord per IP-adress och per e-postadress */
  forgotPerIp: { limit: 10, windowMs: 15 * 60_000 },
  forgotPerEmail: { limit: 3, windowMs: 60 * 60_000 },
  /** Felaktiga försök på kontot innan det spärras en stund */
  accountFailures: 5,
  accountLockMinutes: 15,
};
