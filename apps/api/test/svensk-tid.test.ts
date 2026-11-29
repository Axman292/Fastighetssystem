import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { currentYear, today } from '../src/common/money';
import { startApp } from './helpers';

/** "I dag" ska vara dagens datum i Sverige, även strax efter midnatt. */
describe('dagens datum i svensk tid', () => {
  it('räknar dagen i Europe/Stockholm, inte UTC', () => {
    // 00:30 svensk vintertid den 1 december är 23:30 UTC den 30 november
    expect(today(new Date('2026-11-30T23:30:00Z'))).toBe('2026-12-01');
    // 01:30 svensk sommartid den 1 juli är 23:30 UTC den 30 juni
    expect(today(new Date('2026-06-30T23:30:00Z'))).toBe('2026-07-01');
    expect(today(new Date('2026-06-30T21:59:00Z'))).toBe('2026-06-30');
    // Nyårsnatten
    expect(currentYear(new Date('2026-12-31T23:15:00Z'))).toBe(2027);
  });
});

describe('databasens tidszon', () => {
  let stop: () => Promise<void>;
  beforeAll(async () => {
    ({ stop } = await startApp('fastighet_test_tidszon'));
  });
  afterAll(async () => stop());

  it('databasen och API:ets anslutningar använder svensk tid', async () => {
    const { getPool, withContext } = await import('../src/db/db');
    const { rows } = await getPool().query('show timezone');
    expect(rows[0].TimeZone).toBe('Europe/Stockholm');
    const inTx = await withContext({ userId: '00000000-0000-0000-0000-000000000000', groupId: '00000000-0000-0000-0000-000000000000', companyIds: [] }, async (_db, client) =>
      (await client.query(`select current_setting('timezone') as tz, current_date::text = $1 as same`, [today()])).rows[0],
    );
    expect(inTx).toEqual({ tz: 'Europe/Stockholm', same: true });
  });
});
