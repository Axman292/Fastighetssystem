import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Client } from 'pg';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { migrate } from '../src/scripts/migrate';
import { seed } from '../src/scripts/seed';

const root = join(__dirname, '../../..');
const baseUrl = process.env.TEST_DATABASE_URL ?? 'postgres://postgres@localhost:5432/postgres';
const DB = 'drift_render_test';
const url = baseUrl.replace(/\/[^/]*$/, `/${DB}`);

async function sql(connectionString: string, ...queries: string[]) {
  const c = new Client({ connectionString });
  await c.connect();
  try {
    let rows: Record<string, unknown>[] = [];
    for (const q of queries) rows = (await c.query(q)).rows;
    return rows;
  } finally {
    await c.end();
  }
}

describe('driften på Render', () => {
  beforeEach(async () => {
    delete process.env.MILJO;
    delete process.env.SEED_ADMIN_EMAIL;
    await sql(baseUrl, `drop database if exists ${DB} with (force)`, `create database ${DB}`);
    await migrate(url, () => undefined);
  });
  afterAll(async () => {
    delete process.env.MILJO;
    delete process.env.SEED_ADMIN_EMAIL;
    await sql(baseUrl, `drop database if exists ${DB} with (force)`);
  });

  it('kräver en riktig administratör och ett starkt lösenord', async () => {
    process.env.MILJO = 'drift';
    await expect(seed(url, 'Kastanj-Regn-Brygga-71', () => undefined)).rejects.toThrow('SEED_ADMIN_EMAIL');
    process.env.SEED_ADMIN_EMAIL = 'agare@bolaget.example';
    await expect(seed(url, 'kort', () => undefined)).rejects.toThrow('SEED_ADMIN_PASSWORD');
    expect(await sql(url, 'select 1 from company_group')).toHaveLength(0);
  });

  it('börjar med administratören, kravet på tvåsteg och bolagen, och inget mer', async () => {
    process.env.MILJO = 'drift';
    process.env.SEED_ADMIN_EMAIL = 'Agare@bolaget.example';
    await seed(url, 'Kastanj-Regn-Brygga-71', () => undefined);
    expect(await sql(url, 'select email from app_user')).toEqual([{ email: 'agare@bolaget.example' }]);
    expect(await sql(url, 'select require_mfa from company_group')).toEqual([{ require_mfa: true }]);
    expect(await sql(url, 'select bankgiro from company')).toEqual([{ bankgiro: null }, { bankgiro: null }, { bankgiro: null }]);
    expect(await sql(url, 'select (select count(*) from customer)::int + (select count(*) from property)::int as n')).toEqual([{ n: 0 }]);
  });

  it('render.yaml för driften: ingen automatisk uppdatering, spärr mot utskick, stängd databas, inga hemligheter', () => {
    const yaml = readFileSync(join(root, 'deploy/render/render.yaml'), 'utf8');
    expect(yaml.match(/autoDeployTrigger: "off"/g)).toHaveLength(2);
    expect(yaml).toMatch(/key: EMAIL_ALLOWLIST_ONLY\s+value: "true"/);
    expect(yaml).toMatch(/key: MILJO\s+value: drift/);
    expect(yaml).toContain('ipAllowList: []');
    expect(yaml).not.toMatch(/DEMO_DATA|TEST_COMPANY_DATA|SMS_PROVIDER/);
    for (const k of ['SEED_ADMIN_EMAIL', 'SEED_ADMIN_PASSWORD', 'BREVO_API_KEY', 'EMAIL_ALLOWLIST', 'BACKUP_PASSPHRASE', 'R2_SECRET_ACCESS_KEY']) {
      expect(yaml).toMatch(new RegExp(`key: ${k}\\s+sync: false`));
    }
  });
});
