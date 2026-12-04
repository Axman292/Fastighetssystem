import { createParamDecorator, ExecutionContext, ForbiddenException, SetMetadata } from '@nestjs/common';
import type { Request } from 'express';
import type { DbContext } from '../db/db';

export const ALL_COMPANIES = 'all';

export interface CompanyAccess {
  companyId: string;
  companyName: string;
  /** Kortnamn som visas i bolagsväljaren, eller null. */
  shortName: string | null;
  /** Bolagets färg, en nyckel ur COMPANY_COLORS. */
  color: string | null;
  roleKey: string;
  roleName: string;
  permissions: string[];
}

/** Inloggad användare och valt bolag för ett anrop. */
export interface RequestContext {
  requestId: string;
  userId: string;
  groupId: string;
  name: string;
  email: string;
  isGroupAdmin: boolean;
  access: CompanyAccess[];
  /** Valt bolag, eller null när hela koncernen visas. */
  activeCompanyId: string | null;
  /** sha256 av sessionens token, för att känna igen den aktuella sessionen. */
  sessionTokenHash?: string;
  mfaEnabled?: boolean;
  /** Koncernen kräver tvåstegsverifiering och användaren har inte slagit på den än. */
  mfaSetupRequired?: boolean;
  sessionIdleMinutes?: number;
}

export type AuthedRequest = Request & { ctx?: RequestContext };

export const Ctx = createParamDecorator((_: unknown, host: ExecutionContext): RequestContext => {
  const req = host.switchToHttp().getRequest<AuthedRequest>();
  if (!req.ctx) throw new ForbiddenException();
  return req.ctx;
});

export const PUBLIC_KEY = 'public';
/** Markerar en route som öppen utan inloggning. */
export const Public = () => SetMetadata(PUBLIC_KEY, true);

export const MFA_SETUP_KEY = 'allow-during-mfa-setup';
/** Route som får användas innan tvåstegsverifiering är uppsatt (när koncernen kräver det). */
export const AllowDuringMfaSetup = () => SetMetadata(MFA_SETUP_KEY, true);

/** Rättigheten som ger tillgång till systemets vanliga sidor (fastigheter, hyresgäster, ekonomi ...). */
export const FULL_ACCESS_PERMISSION = 'company.read';
export const LIMITED_ROLE_KEY = 'allow-limited-role';
/**
 * Route som även roller utan company.read når, till exempel fastighetsskötaren
 * (Mina uppgifter, Mitt konto, inloggning). Alla andra routes ser bara bolag där
 * användaren har company.read.
 */
export const AllowLimitedRole = () => SetMetadata(LIMITED_ROLE_KEY, true);

/**
 * Tar bort bolag där användaren bara har en begränsad roll ur anropet. Har användaren
 * ingen vanlig roll alls, eller är ett sådant bolag valt, nekas anropet.
 */
export function restrictToFullAccess(ctx: RequestContext): void {
  const full = ctx.access.filter((a) => a.permissions.includes(FULL_ACCESS_PERMISSION));
  if (full.length === ctx.access.length) return;
  const denied = (message: string) => new ForbiddenException({ message, code: 'limited_role' });
  if (!full.length) throw denied('Din roll ger tillgång till Mina uppgifter men inte till den här delen av systemet.');
  if (ctx.activeCompanyId && !full.some((a) => a.companyId === ctx.activeCompanyId)) {
    throw denied('Din roll i det här bolaget ger tillgång till Mina uppgifter men inte till den här delen av systemet.');
  }
  ctx.access = full;
}

/** Bolag som får läsas i anropet: valt bolag, eller alla i koncernvyn. */
export function readableCompanyIds(ctx: RequestContext): string[] {
  if (ctx.activeCompanyId) return [ctx.activeCompanyId];
  return ctx.access.map((a) => a.companyId);
}

export function dbContext(ctx: RequestContext, companyIds = readableCompanyIds(ctx)): DbContext {
  return { userId: ctx.userId, groupId: ctx.groupId, companyIds, requestId: ctx.requestId };
}

/**
 * Kräver att exakt ett bolag är valt och att användaren har rättigheten där.
 * Skrivningar görs alltid i ett bolag, även när koncernvyn visas.
 */
export function requireCompany(ctx: RequestContext, permission: string): string {
  if (!ctx.activeCompanyId) {
    throw new ForbiddenException('Välj ett bolag för att göra ändringar');
  }
  requirePermission(ctx, ctx.activeCompanyId, permission);
  return ctx.activeCompanyId;
}

export function requirePermission(ctx: RequestContext, companyId: string, permission: string): void {
  const access = ctx.access.find((a) => a.companyId === companyId);
  if (!access || !access.permissions.includes(permission)) {
    throw new ForbiddenException('Du saknar behörighet för detta');
  }
}

export function requireGroupAdmin(ctx: RequestContext): void {
  if (!ctx.isGroupAdmin) throw new ForbiddenException('Kräver koncernadministratör');
}
