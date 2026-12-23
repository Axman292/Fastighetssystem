import { Injectable, Logger, OnApplicationBootstrap, OnApplicationShutdown } from '@nestjs/common';
import { DbContext, getPool, withContext } from '../db/db';

/**
 * Utskick görs alltid utanför databastransaktionen, i tre steg:
 *  1. raden reserveras (status 'sending') och reservationen sparas
 *  2. mejlet eller SMS:et skickas
 *  3. resultatet sparas
 * Två samtidiga klick kan därför aldrig skicka samma rad, och ett avbrott mellan steg 1 och 3
 * lämnar raden som 'sending'. Den skickas aldrig om automatiskt: efter STALE_MINUTES markeras den
 * som misslyckad med en uppmaning att kontrollera om mottagaren redan fått meddelandet.
 */
export type OutboxTable = 'invoice_delivery' | 'reminder' | 'message_recipient';

const TEXT_COLUMN: Record<OutboxTable, string> = { invoice_delivery: 'error', reminder: 'error', message_recipient: 'note' };
const STALE_MINUTES = 15;
export const INTERRUPTED =
  'Utskicket avbröts medan meddelandet skickades, så det är osäkert om det kom fram. Kontrollera med mottagaren eller i e-posttjänstens logg innan du skickar igen.';

/** Reserverar en rad för sändning. False om någon annan redan har tagit eller skickat den. */
export async function claim(ctx: DbContext, table: OutboxTable, id: string, from: string[] = ['queued']): Promise<boolean> {
  return withContext(ctx, async (_db, client) => {
    const { rowCount } = await client.query(`update ${table} set status = 'sending', claimed_at = now() where id = $1 and status = any($2)`, [id, from]);
    return rowCount === 1;
  });
}

/** Sparar hur sändningen gick. */
export async function settle(ctx: DbContext, table: OutboxTable, id: string, status: 'sent' | 'test' | 'failed', text: string | null): Promise<void> {
  await withContext(ctx, (_db, client) =>
    client.query(
      `update ${table} set status = $2, ${TEXT_COLUMN[table]} = $3, sent_at = case when $2 in ('sent','test') then now() else sent_at end where id = $1`,
      [id, status, text?.slice(0, 500) ?? null],
    ),
  );
}

/** Markerar sändningar som avbröts av en omstart. Returnerar antalet. */
export async function failInterrupted(minutes = STALE_MINUTES): Promise<number> {
  let n = 0;
  for (const table of Object.keys(TEXT_COLUMN) as OutboxTable[]) {
    const { rowCount } = await getPool().query(
      `update ${table} set status = 'failed', ${TEXT_COLUMN[table]} = $1 where status = 'sending' and claimed_at < now() - make_interval(mins => $2)`,
      [INTERRUPTED, minutes],
    );
    n += rowCount ?? 0;
  }
  return n;
}

@Injectable()
export class OutboxWatch implements OnApplicationBootstrap, OnApplicationShutdown {
  private timer?: NodeJS.Timeout;
  private readonly log = new Logger('Utskick');

  onApplicationBootstrap() {
    if (process.env.VITEST) return;
    this.timer = setInterval(() => void this.tick(), 5 * 60_000);
    this.timer.unref();
  }

  onApplicationShutdown() {
    if (this.timer) clearInterval(this.timer);
  }

  async tick(): Promise<void> {
    try {
      const n = await failInterrupted();
      if (n) this.log.warn(`${n} utskick avbröts och behöver kontrolleras`);
    } catch (e) {
      this.log.error(`Kontroll av avbrutna utskick misslyckades: ${(e as Error).message}`);
    }
  }
}
