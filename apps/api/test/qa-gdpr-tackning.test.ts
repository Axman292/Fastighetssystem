import type { INestApplication } from '@nestjs/common';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startApp } from './helpers';

/**
 * QA: varje tabell med personuppgifter om hyresgäster, kunder eller inbetalare ska finnas med i
 * gallringen och registerutdraget (gdpr/gdpr.ts, gdpr/extract.ts). Testet läser databasens kolumner
 * efter alla migreringar och larmar när en ny tabell med sådana kolumner saknas där.
 */

// Uppgifter om bolag, personal, fastigheter och leverantörer, inte om de registrerade hyresgästerna
const NOT_TENANT_DATA = new Set([
  'accounting_setting', 'app_user', 'bank_account', 'bank_connection', 'building', 'company', 'login_event',
  'message_campaign', 'property', 'rental_object', 'supplier', 'work_order_setting',
]);
// Kända luckor, SECURITY_REVIEW punkt 8 (plan A5). Ta bort härifrån när de är åtgärdade.
const KNOWN_GAPS = new Set(['autogiro_mandate', 'key_receipt']);

const PII = '(personal_id|national_id|email|phone|payer_name|payer_address|reporter_name|holder_name|recipient_name|address_line|account_nr|clearing_nr)';

let app: INestApplication;
let stop: () => Promise<void>;
let db: Client;

beforeAll(async () => {
  ({ app, stop } = await startApp('fastighet_test_qa_gdpr'));
  void app;
  db = new Client({ connectionString: process.env.DATABASE_URL });
  await db.connect();
});
afterAll(async () => {
  await db.end();
  await stop();
});

describe('gallring och registerutdrag täcker alla tabeller med personuppgifter', () => {
  it('inga nya tabeller med personuppgifter utanför GDPR-modulen', async () => {
    const { rows } = await db.query(
      `select distinct c.table_name as t from information_schema.columns c
       join information_schema.tables t on t.table_name = c.table_name and t.table_schema = c.table_schema and t.table_type = 'BASE TABLE'
       where c.table_schema = 'public' and c.column_name ~ $1 order by 1`,
      [PII],
    );
    const code = ['gdpr.ts', 'extract.ts'].map((f) => readFileSync(join(__dirname, '..', 'src', 'gdpr', f), 'utf8')).join('\n');
    const uncovered = rows.map((r) => r.t as string).filter((t) => !new RegExp(`\\b${t}\\b`).test(code));
    expect(uncovered.filter((t) => !NOT_TENANT_DATA.has(t) && !KNOWN_GAPS.has(t))).toEqual([]);
    // De kända luckorna finns fortfarande. Blir detta rött är en lucka åtgärdad: ta bort den ur KNOWN_GAPS.
    expect(uncovered.filter((t) => KNOWN_GAPS.has(t)).sort()).toEqual([...KNOWN_GAPS].sort());
  });
});
