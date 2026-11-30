import { CanActivate, ExecutionContext, Injectable, UnauthorizedException, createParamDecorator } from '@nestjs/common';
import type { Request } from 'express';
import { randomUUID } from 'node:crypto';
import { getPool, withContext, type DbContext } from '../db/db';
import type { PoolClient } from 'pg';
import { hashToken, newSessionToken } from '../auth/password';
import type { RequestContext } from '../auth/request-context';
import { PERSONAL_ID_PERMISSION } from '../common/personal-id';

/**
 * Inloggning för hyresgäster på Mina sidor.
 *
 * Helt skild från personalens inloggning: egna konton (portal_account), egna
 * engångslänkar (portal_token), egna sessioner (portal_session) och en egen
 * cookie. En personalsession ger aldrig åtkomst till Mina sidor och tvärtom.
 *
 * Varje anrop får exakt ett bolag och en kund. Databasen släpper bara igenom
 * bolaget (radnivåsäkerhet) och varje fråga i portalen filtrerar på kunden.
 */

export const PORTAL_COOKIE = 'fs_portal';

/** Hur länge en inloggningslänk gäller. */
export const LOGIN_LINK_MINUTES = 30;
/** Hur länge en inbjudan gäller. */
export const INVITE_DAYS = 14;
/** Längsta tid en session gäller. */
export const SESSION_DAYS = 14;
/** Sessionen går ut efter så här lång tid utan aktivitet. */
export const IDLE_HOURS = 24 * 3;
const TOUCH_MS = 60_000;

export interface PortalContext {
  requestId: string;
  accountId: string;
  companyId: string;
  groupId: string;
  customerId: string;
  email: string;
  sessionTokenHash: string;
}

export type PortalRequest = Request & { portal?: PortalContext };

export const Portal = createParamDecorator((_: unknown, host: ExecutionContext): PortalContext => {
  const req = host.switchToHttp().getRequest<PortalRequest>();
  if (!req.portal) throw new UnauthorizedException('Inte inloggad');
  return req.portal;
});

/** Databaskontext för en hyresgäst: bara hyresgästens bolag släpps igenom. */
export function portalDb(p: PortalContext): DbContext {
  return { userId: '', groupId: p.groupId, companyIds: [p.companyId], requestId: p.requestId };
}

/** Kör fn med hyresgästens bolag som enda bolag som databasen släpper igenom. */
export function withPortal<T>(p: PortalContext, fn: (client: PoolClient) => Promise<T>): Promise<T> {
  return withContext(portalDb(p), (_db, client) => fn(client));
}

/**
 * En personalliknande kontext som bara används för att återanvända färdiga
 * utskrifter (avtal, faktura) för en rad som redan är kontrollerad att höra till
 * hyresgästen. Den har inga rättigheter utom att se sitt eget personnummer.
 */
export function portalRequestContext(p: PortalContext): RequestContext {
  return {
    requestId: p.requestId,
    userId: '',
    groupId: p.groupId,
    name: '',
    email: p.email,
    isGroupAdmin: false,
    access: [{ companyId: p.companyId, companyName: '', shortName: null, color: null, roleKey: 'tenant', roleName: 'Hyresgäst', permissions: [PERSONAL_ID_PERMISSION] }],
    activeCompanyId: p.companyId,
  };
}

// ---------------------------------------------------------------------
// Länkar och sessioner (systemåtkomst, utan bolagskontext)
// ---------------------------------------------------------------------

/** Skapar en engångslänk. client = pågående transaktion (t.ex. när kontot nyss skapats i den). */
export async function issuePortalToken(accountId: string, purpose: 'invite' | 'login', client?: PoolClient): Promise<string> {
  const token = newSessionToken();
  const ms = purpose === 'invite' ? INVITE_DAYS * 86_400_000 : LOGIN_LINK_MINUTES * 60_000;
  await (client ?? getPool()).query(`insert into portal_token (account_id, token_hash, purpose, expires_at) values ($1, $2, $3, $4)`, [
    accountId,
    hashToken(token),
    purpose,
    new Date(Date.now() + ms),
  ]);
  return token;
}

/** Löser in en länk. Den kan bara användas en gång. Returnerar en ny session, eller null. */
export async function redeemPortalToken(token: string, meta: { ip?: string; userAgent?: string }): Promise<{ token: string; expiresAt: Date } | null> {
  const client = await getPool().connect();
  try {
    await client.query('begin');
    const row = (
      await client.query(
        `update portal_token t set used_at = now()
         from portal_account a join company c on c.id = a.company_id
         left join portal_setting s on s.company_id = a.company_id
         where t.token_hash = $1 and t.used_at is null and t.expires_at > now()
           and a.id = t.account_id and a.status <> 'disabled' and c.active and coalesce(s.enabled, false)
         returning a.id`,
        [hashToken(token)],
      )
    ).rows[0] as { id: string } | undefined;
    if (!row) {
      await client.query('rollback');
      return null;
    }
    const session = newSessionToken();
    const expiresAt = new Date(Date.now() + SESSION_DAYS * 86_400_000);
    await client.query(
      `insert into portal_session (account_id, token_hash, expires_at, ip, user_agent) values ($1, $2, $3, $4, $5)`,
      [row.id, hashToken(session), expiresAt, meta.ip?.slice(0, 64) ?? null, meta.userAgent?.slice(0, 300) ?? null],
    );
    // Stämplarna i portal_account sätts av triggern; utan inloggad personal blir de tomma.
    await client.query(`update portal_account set status = 'active', last_login_at = now() where id = $1`, [row.id]);
    await client.query('commit');
    return { token: session, expiresAt };
  } catch (err) {
    await client.query('rollback').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

const lastTouch = new Map<string, number>();

/** Slår upp sessionen. Kontrollerar konto, bolag och att portalen är påslagen vid varje anrop. */
export async function resolvePortalSession(token: string): Promise<PortalContext | null> {
  const tokenHash = hashToken(token);
  const row = (
    await getPool().query(
      `select s.id as session_id, s.last_seen_at, a.id as account_id, a.company_id, a.customer_id, a.email, c.group_id
       from portal_session s
       join portal_account a on a.id = s.account_id
       join company c on c.id = a.company_id
       join customer cu on cu.id = a.customer_id and cu.company_id = a.company_id
       left join portal_setting ps on ps.company_id = a.company_id
       where s.token_hash = $1 and s.expires_at > now() and s.last_seen_at > now() - make_interval(hours => $2)
         and a.status <> 'disabled' and c.active and coalesce(ps.enabled, false) and cu.anonymized_at is null`,
      [tokenHash, IDLE_HOURS],
    )
  ).rows[0];
  if (!row) return null;
  const now = Date.now();
  if (now - (lastTouch.get(row.session_id) ?? 0) > TOUCH_MS) {
    lastTouch.set(row.session_id, now);
    if (lastTouch.size > 20_000) lastTouch.delete(lastTouch.keys().next().value as string);
    await getPool().query('update portal_session set last_seen_at = now() where id = $1', [row.session_id]);
  }
  return {
    requestId: randomUUID(),
    accountId: row.account_id,
    companyId: row.company_id,
    groupId: row.group_id,
    customerId: row.customer_id,
    email: row.email,
    sessionTokenHash: tokenHash,
  };
}

export async function endPortalSession(token: string): Promise<void> {
  await getPool().query('delete from portal_session where token_hash = $1', [hashToken(token)]);
}

/** Loggar ut kontot överallt, t.ex. när det spärras. */
export async function revokePortalSessions(accountId: string): Promise<void> {
  await getPool().query('delete from portal_session where account_id = $1', [accountId]);
  await getPool().query('update portal_token set used_at = now() where account_id = $1 and used_at is null', [accountId]);
}

/** Vakt för hyresgästens anrop. Personalens cookie räcker aldrig. */
@Injectable()
export class PortalGuard implements CanActivate {
  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<PortalRequest>();
    const token: string | undefined = req.cookies?.[PORTAL_COOKIE];
    if (!token) throw new UnauthorizedException('Inte inloggad');
    const p = await resolvePortalSession(token);
    if (!p) throw new UnauthorizedException('Du har loggats ut. Logga in igen.');
    req.portal = p;
    return true;
  }
}
