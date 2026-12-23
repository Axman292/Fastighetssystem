import { randomBytes } from 'node:crypto';
import { Client } from 'pg';
import { hashPassword } from '../auth/password';
import { passwordProblem } from '../auth/security';

/**
 * Lägger upp en koncern med tre bolag och en koncernadministratör för utveckling.
 * Bolagen har sina riktiga namn och organisationsnummer (samma som i Hogia DinHyresvärd).
 *
 * I driften (MILJO=drift) krävs en riktig administratör: SEED_ADMIN_EMAIL måste vara satt, lösenordet
 * följer samma regler som i appen och tvåstegsverifiering krävs för alla från start.
 */
export async function seed(connectionString: string, adminPassword: string, log = console.log) {
  const drift = process.env.MILJO === 'drift';
  const adminEmail = process.env.SEED_ADMIN_EMAIL?.trim().toLowerCase() || 'admin@example.se';
  const client = new Client({ connectionString });
  await client.connect();
  try {
    const existing = await client.query('select 1 from company_group limit 1');
    if (existing.rowCount) {
      log('Databasen har redan data, inget lades till.');
      return;
    }
    if (drift) {
      if (adminEmail === 'admin@example.se' || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(adminEmail)) {
        throw new Error('SEED_ADMIN_EMAIL måste vara administratörens riktiga e-postadress i driften');
      }
      const problem = passwordProblem(adminPassword, adminEmail);
      if (problem) throw new Error(`SEED_ADMIN_PASSWORD: ${problem}`);
    }
    await client.query('begin');
    const {
      rows: [group],
    } = await client.query(`insert into company_group (name, require_mfa) values ('Dahlqvist-koncernen', $1) returning id`, [drift]);
    const companies = [
      ['P Dahlqvist Förvaltning AB', withCheckDigit('556315142'), 'PDF', 'skiffer'],
      ['Fastighet AB Hemporten K', withCheckDigit('556719791'), 'Hemporten', 'terrakotta'],
      ['Fastighets AB Hardebergabanan', withCheckDigit('556752060'), 'Hardebergabanan', 'gron'],
    ];
    for (const [name, orgNr, shortName, color] of companies) {
      await client.query(`insert into company (group_id, name, org_nr, short_name, color) values ($1, $2, $3, $4, $5)`, [group.id, name, orgNr, shortName, color]);
    }
    await client.query(
      `insert into app_user (group_id, email, name, password_hash, is_group_admin)
       values ($1, $2, 'Administratör', $3, true)`,
      [group.id, adminEmail, await hashPassword(adminPassword)],
    );
    await client.query('commit');
    log(`Koncern, tre bolag och användaren ${adminEmail} är upplagda.`);
  } catch (err) {
    await client.query('rollback').catch(() => undefined);
    throw err;
  } finally {
    await client.end();
  }
}

/** Lägger till Luhn-kontrollsiffra på nio siffror och formaterar som NNNNNN-NNNN. */
export function withCheckDigit(nine: string): string {
  let sum = 0;
  for (let i = 0; i < 9; i++) {
    let d = Number(nine[i]) * (i % 2 === 0 ? 2 : 1);
    if (d > 9) d -= 9;
    sum += d;
  }
  const check = (10 - (sum % 10)) % 10;
  const ten = nine + check;
  return `${ten.slice(0, 6)}-${ten.slice(6)}`;
}

if (require.main === module) {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL saknas');
  const password = process.env.SEED_ADMIN_PASSWORD ?? randomBytes(9).toString('base64url');
  seed(url, password)
    .then(() => {
      if (!process.env.SEED_ADMIN_PASSWORD) console.log(`Lösenord för administratören: ${password}`);
    })
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
