import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  HttpCode,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
  Req,
} from '@nestjs/common';
import type { Request } from 'express';
import { and, asc, desc, eq, gt, inArray, isNull, lt } from 'drizzle-orm';
import { z } from 'zod';
import { parse } from '../common/validation';
import { getPool, systemDb, withContext } from '../db/db';
import { namePatterns, PERMANENT_BLOCKLIST } from '../billing/email-guard';
import { appUser, authToken, company, companyGroup, loginEvent, membership, role, userSecurity } from '../db/schema';
import { hashPassword } from '../auth/password';
import { clearMfa } from '../auth/account.controller';
import { Ctx, dbContext, readableCompanyIds, RequestContext, requireCompany, requireGroupAdmin } from '../auth/request-context';
import {
  appUrl,
  assertPassword,
  clientMeta,
  ensureSecurityRow,
  EVENT_LABELS,
  inviteMailText,
  issueToken,
  logEvent,
  revokeSessions,
  sendAuthMail,
} from '../auth/security';

const ROLE_KEYS = ['group_admin', 'finance', 'manager', 'approver', 'reader', 'auditor', 'caretaker'] as const;

const createSchema = z.object({
  email: z.string().email('Ange en giltig e-postadress').transform((v) => v.trim().toLowerCase()),
  name: z.string().trim().min(2, 'Ange namnet').max(200),
  /** Utan lösenord skickas en inbjudan där användaren väljer eget lösenord. */
  password: z.string().optional(),
  roleKey: z.enum(ROLE_KEYS),
});

const grantSchema = z.object({ roleKey: z.enum(ROLE_KEYS) });

const settingsSchema = z.object({
  requireMfa: z.boolean(),
  sessionIdleMinutes: z.number().int().min(5, 'Minst 5 minuter').max(720, 'Högst 12 timmar'),
});

const blockSchema = z.object({
  pattern: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[^@\s]*@[^@\s]+\.[^@\s]+$/, 'Ange en e-postadress (namn@domän.se) eller en domän (@domän.se)')
    .max(200),
  reason: z.string().trim().max(300).optional().nullable(),
});

@Controller('users')
export class UsersController {
  /** Användare med tillgång till valt bolag (eller koncernens bolag i koncernvyn), med säkerhetsstatus. */
  @Get()
  async list(@Ctx() ctx: RequestContext) {
    const ids = readableCompanyIds(ctx);
    const result = await withContext(dbContext(ctx), async (db) => {
      const rows = await db
        .select({
          userId: appUser.id,
          name: appUser.name,
          email: appUser.email,
          isGroupAdmin: appUser.isGroupAdmin,
          active: appUser.active,
          companyId: membership.companyId,
          companyName: company.name,
          roleKey: role.key,
          roleName: role.name,
        })
        .from(membership)
        .innerJoin(appUser, eq(appUser.id, membership.userId))
        .innerJoin(company, eq(company.id, membership.companyId))
        .innerJoin(role, eq(role.id, membership.roleId))
        .where(inArray(membership.companyId, ids))
        .orderBy(asc(appUser.name), asc(company.name));
      const admins = await db
        .select({ id: appUser.id, name: appUser.name, email: appUser.email, active: appUser.active })
        .from(appUser)
        .where(eq(appUser.isGroupAdmin, true));
      return { memberships: rows, groupAdmins: admins };
    });

    // Säkerhetsstatus per användare
    const userIds = [...new Set([...result.memberships.map((m) => m.userId), ...result.groupAdmins.map((a) => a.id)])];
    const status: Record<string, { mfaEnabled: boolean; lastLoginAt: Date | null; lockedUntil: Date | null; hasPassword: boolean; invitePending: boolean }> = {};
    if (userIds.length) {
      const db = systemDb();
      const sec = await db
        .select({ id: appUser.id, hasPw: appUser.passwordHash, sec: userSecurity })
        .from(appUser)
        .leftJoin(userSecurity, eq(userSecurity.userId, appUser.id))
        .where(and(inArray(appUser.id, userIds), eq(appUser.groupId, ctx.groupId)));
      const invites = await db
        .select({ userId: authToken.userId })
        .from(authToken)
        .where(
          and(
            inArray(authToken.userId, userIds),
            eq(authToken.purpose, 'invite'),
            isNull(authToken.usedAt),
            gt(authToken.expiresAt, new Date()),
          ),
        );
      const pending = new Set(invites.map((i) => i.userId));
      for (const s of sec) {
        status[s.id] = {
          mfaEnabled: !!s.sec?.totpEnabledAt,
          lastLoginAt: s.sec?.lastLoginAt ?? null,
          lockedUntil: s.sec?.lockedUntil && s.sec.lockedUntil > new Date() ? s.sec.lockedUntil : null,
          hasPassword: !!s.hasPw,
          invitePending: pending.has(s.id),
        };
      }
    }
    return {
      memberships: result.memberships.map((m) => ({ ...m, ...status[m.userId] })),
      groupAdmins: result.groupAdmins.map((a) => ({ ...a, ...status[a.id] })),
    };
  }

  @Get('roles')
  roles(@Ctx() ctx: RequestContext) {
    return withContext(dbContext(ctx), (db) =>
      db.select({ key: role.key, name: role.name, description: role.description }).from(role),
    );
  }

  /**
   * Bjuder in en användare till valt bolag. Finns e-postadressen redan i koncernen
   * får den befintliga användaren rollen i bolaget i stället.
   */
  @Post()
  async create(@Ctx() ctx: RequestContext, @Body() body: unknown, @Req() req: Request) {
    const companyId = requireCompany(ctx, 'user.manage');
    const data = parse(createSchema, body);
    if (data.password !== undefined && data.password !== '') assertPassword(data.password, data.email);
    const passwordHash = data.password ? await hashPassword(data.password) : null;

    const [existing] = await systemDb().select().from(appUser).where(eq(appUser.email, data.email));
    if (existing && existing.groupId !== ctx.groupId) throw new BadRequestException('E-postadressen används redan');

    const user = await withContext(dbContext(ctx), async (db) => {
      const u = existing
        ? { id: existing.id, name: existing.name, email: existing.email }
        : (
            await db
              .insert(appUser)
              .values({ groupId: ctx.groupId, email: data.email, name: data.name, passwordHash })
              .returning({ id: appUser.id, name: appUser.name, email: appUser.email })
          )[0];
      const roleId = await roleIdFor(db, data.roleKey);
      await db
        .insert(membership)
        .values({ companyId, userId: u.id, roleId })
        .onConflictDoUpdate({ target: [membership.userId, membership.companyId], set: { roleId } });
      return u;
    });
    await ensureSecurityRow(user.id);
    if (passwordHash) {
      await systemDb().update(userSecurity).set({ passwordChangedAt: new Date() }).where(eq(userSecurity.userId, user.id));
    }

    if (existing || passwordHash) return { ...user, existing: !!existing, invite: null };
    const invite = await this.sendInvite(ctx, user.id, req);
    return { ...user, existing: false, invite };
  }

  /** Skickar en ny inbjudan (eller länk för nytt lösenord om användaren redan har ett). */
  @Post(':userId/invite')
  @HttpCode(200)
  async resendInvite(@Ctx() ctx: RequestContext, @Param('userId', ParseUUIDPipe) userId: string, @Req() req: Request) {
    await this.requireManageUser(ctx, userId);
    return this.sendInvite(ctx, userId, req);
  }

  /** Ger en befintlig användare en roll i valt bolag, eller byter rollen. */
  @Post(':userId/membership')
  @HttpCode(200)
  async grant(@Ctx() ctx: RequestContext, @Param('userId', ParseUUIDPipe) userId: string, @Body() body: unknown) {
    const companyId = requireCompany(ctx, 'user.manage');
    const { roleKey } = parse(grantSchema, body);
    return withContext(dbContext(ctx), async (db) => {
      const [user] = await db.select({ id: appUser.id }).from(appUser).where(eq(appUser.id, userId));
      if (!user) throw new NotFoundException('Användaren finns inte');
      const roleId = await roleIdFor(db, roleKey);
      await db
        .insert(membership)
        .values({ companyId, userId, roleId })
        .onConflictDoUpdate({ target: [membership.userId, membership.companyId], set: { roleId } });
      return { ok: true };
    });
  }

  @Delete(':userId/membership')
  @HttpCode(204)
  async revoke(@Ctx() ctx: RequestContext, @Param('userId', ParseUUIDPipe) userId: string) {
    const companyId = requireCompany(ctx, 'user.manage');
    await withContext(dbContext(ctx), (db) =>
      db.delete(membership).where(and(eq(membership.userId, userId), eq(membership.companyId, companyId))),
    );
  }

  /** Stänger av ett konto helt (alla bolag) och loggar ut det. Kräver koncernadministratör. */
  @Post(':userId/deactivate')
  @HttpCode(200)
  async deactivate(@Ctx() ctx: RequestContext, @Param('userId', ParseUUIDPipe) userId: string, @Req() req: Request) {
    requireGroupAdmin(ctx);
    if (userId === ctx.userId) throw new BadRequestException('Du kan inte inaktivera dig själv');
    const user = await this.groupUser(ctx, userId);
    await withContext(dbContext(ctx), (db) => db.update(appUser).set({ active: false }).where(eq(appUser.id, userId)));
    await revokeSessions(userId);
    await logEvent({ event: 'user_deactivated', groupId: ctx.groupId, userId, email: user.email, meta: clientMeta(req), detail: `Av ${ctx.name}` });
    return { ok: true };
  }

  @Post(':userId/activate')
  @HttpCode(200)
  async activate(@Ctx() ctx: RequestContext, @Param('userId', ParseUUIDPipe) userId: string, @Req() req: Request) {
    requireGroupAdmin(ctx);
    const user = await this.groupUser(ctx, userId);
    await withContext(dbContext(ctx), (db) => db.update(appUser).set({ active: true }).where(eq(appUser.id, userId)));
    await logEvent({ event: 'user_activated', groupId: ctx.groupId, userId, email: user.email, meta: clientMeta(req), detail: `Av ${ctx.name}` });
    return { ok: true };
  }

  /** När någon tappat telefonen: tar bort tvåstegsverifieringen så att den kan sättas upp igen. */
  @Post(':userId/reset-mfa')
  @HttpCode(200)
  async resetMfa(@Ctx() ctx: RequestContext, @Param('userId', ParseUUIDPipe) userId: string, @Req() req: Request) {
    requireGroupAdmin(ctx);
    if (userId === ctx.userId) throw new BadRequestException('Stäng av din egen tvåstegsverifiering under Mitt konto');
    const user = await this.groupUser(ctx, userId);
    await clearMfa(userId);
    await revokeSessions(userId);
    await logEvent({ event: 'mfa_reset_by_admin', groupId: ctx.groupId, userId, email: user.email, meta: clientMeta(req), detail: `Av ${ctx.name}` });
    return { ok: true };
  }

  @Post(':userId/unlock')
  @HttpCode(200)
  async unlock(@Ctx() ctx: RequestContext, @Param('userId', ParseUUIDPipe) userId: string, @Req() req: Request) {
    requireGroupAdmin(ctx);
    const user = await this.groupUser(ctx, userId);
    await ensureSecurityRow(userId);
    await systemDb().update(userSecurity).set({ lockedUntil: null, failedLogins: 0 }).where(eq(userSecurity.userId, userId));
    await logEvent({ event: 'account_unlocked', groupId: ctx.groupId, userId, email: user.email, meta: clientMeta(req), detail: `Av ${ctx.name}` });
    return { ok: true };
  }

  @Post(':userId/logout')
  @HttpCode(200)
  async logoutUser(@Ctx() ctx: RequestContext, @Param('userId', ParseUUIDPipe) userId: string, @Req() req: Request) {
    requireGroupAdmin(ctx);
    const user = await this.groupUser(ctx, userId);
    await revokeSessions(userId, userId === ctx.userId ? ctx.sessionTokenHash : undefined);
    await logEvent({ event: 'sessions_revoked', groupId: ctx.groupId, userId, email: user.email, meta: clientMeta(req), detail: `Av ${ctx.name}` });
    return { ok: true };
  }

  /** Inloggningslogg för koncernen, nyast först. */
  @Get('login-log')
  async loginLog(@Ctx() ctx: RequestContext, @Query('before') before?: string, @Query('userId') userId?: string) {
    requireGroupAdmin(ctx);
    const rows = await systemDb()
      .select({
        id: loginEvent.id,
        occurredAt: loginEvent.occurredAt,
        event: loginEvent.event,
        email: loginEvent.email,
        ip: loginEvent.ip,
        userAgent: loginEvent.userAgent,
        detail: loginEvent.detail,
        userName: appUser.name,
      })
      .from(loginEvent)
      .leftJoin(appUser, eq(appUser.id, loginEvent.userId))
      .where(
        and(
          eq(loginEvent.groupId, ctx.groupId),
          before ? lt(loginEvent.id, Number(before)) : undefined,
          userId && /^[0-9a-f-]{36}$/i.test(userId) ? eq(loginEvent.userId, userId) : undefined,
        ),
      )
      .orderBy(desc(loginEvent.id))
      .limit(200);
    return rows.map((r) => ({ ...r, label: EVENT_LABELS[r.event] ?? r.event }));
  }

  @Get('security-settings')
  async settings(@Ctx() ctx: RequestContext) {
    const [g] = await systemDb().select().from(companyGroup).where(eq(companyGroup.id, ctx.groupId));
    return { requireMfa: g.requireMfa, sessionIdleMinutes: g.sessionIdleMinutes };
  }

  @Put('security-settings')
  async saveSettings(@Ctx() ctx: RequestContext, @Body() body: unknown, @Req() req: Request) {
    requireGroupAdmin(ctx);
    const data = parse(settingsSchema, body);
    await systemDb().update(companyGroup).set(data).where(eq(companyGroup.id, ctx.groupId));
    await logEvent({
      event: 'security_settings_changed',
      groupId: ctx.groupId,
      userId: ctx.userId,
      email: ctx.email,
      meta: clientMeta(req),
      detail: `Tvåstegsverifiering ${data.requireMfa ? 'krävs' : 'frivillig'}, utloggning efter ${data.sessionIdleMinutes} min inaktivitet`,
    });
    return data;
  }

  /** Spärrlistan för e-post: adresser som aldrig får ta emot e-post från systemet. */
  @Get('email-blocklist')
  async blocklist(@Ctx() ctx: RequestContext) {
    requireGroupAdmin(ctx);
    const { rows } = await getPool().query(
      `select b.id, b.pattern, b.reason, b.created_at as "createdAt", u.name as "createdBy"
       from email_blocklist b left join app_user u on u.id = b.created_by order by b.pattern`,
    );
    return {
      entries: rows,
      permanent: PERMANENT_BLOCKLIST,
      fromEnvironment: (process.env.EMAIL_BLOCKLIST ?? '').split(/[,;\s]+/).map((x) => x.trim().toLowerCase()).filter(Boolean),
      namePatterns: namePatterns(),
    };
  }

  @Post('email-blocklist')
  async addBlock(@Ctx() ctx: RequestContext, @Body() body: unknown, @Req() req: Request) {
    requireGroupAdmin(ctx);
    const data = parse(blockSchema, body);
    const { rows } = await getPool().query(
      `insert into email_blocklist (pattern, reason, created_by) values ($1, $2, $3)
       on conflict (pattern) do update set reason = coalesce(excluded.reason, email_blocklist.reason) returning id, pattern, reason`,
      [data.pattern, data.reason ?? null, ctx.userId],
    );
    await logEvent({
      event: 'email_blocklist_changed',
      groupId: ctx.groupId,
      userId: ctx.userId,
      email: ctx.email,
      meta: clientMeta(req),
      detail: `Lade till ${data.pattern} på spärrlistan för e-post`,
    });
    return rows[0];
  }

  @Delete('email-blocklist/:id')
  @HttpCode(204)
  async removeBlock(@Ctx() ctx: RequestContext, @Param('id', ParseUUIDPipe) id: string, @Req() req: Request) {
    requireGroupAdmin(ctx);
    const { rows } = await getPool().query(`delete from email_blocklist where id = $1 returning pattern`, [id]);
    if (!rows[0]) throw new NotFoundException('Spärren finns inte');
    await logEvent({
      event: 'email_blocklist_changed',
      groupId: ctx.groupId,
      userId: ctx.userId,
      email: ctx.email,
      meta: clientMeta(req),
      detail: `Tog bort ${rows[0].pattern} från spärrlistan för e-post`,
    });
  }

  private async sendInvite(ctx: RequestContext, userId: string, req: Request) {
    const user = await this.groupUser(ctx, userId);
    if (!user.active) throw new BadRequestException('Användaren är inaktiverad');
    const purpose = user.passwordHash ? 'password_reset' : 'invite';
    const token = await issueToken(userId, purpose, ctx.userId);
    const link = `${appUrl(req)}/nytt-losenord?token=${token}`;
    const mail = await sendAuthMail(
      user.email,
      purpose === 'invite' ? 'Inbjudan till Fastighetssystem' : 'Nytt lösenord till Fastighetssystem',
      inviteMailText(user.name, ctx.name, link),
      `inbjudan-${userId}`,
    );
    await logEvent({
      event: 'invite_sent',
      groupId: ctx.groupId,
      userId,
      email: user.email,
      meta: clientMeta(req),
      detail: `Av ${ctx.name}. ${mail.status === 'sent' ? 'E-post skickad' : `E-post ej skickad: ${mail.note ?? 'testläge'}`}`,
    });
    // Länken går bara till mottagarens e-post. Den som skickar ser den aldrig, eftersom den annars
    // kunde byta lösenord åt kollegan och logga in som hen. Enda undantaget: systemet kör i testläge
    // för e-post (ingen riktig e-post till adressen) och avsändaren är koncernadministratör, som ändå
    // styr alla konton. Vid ett tillfälligt e-postfel eller en spärrad adress visas länken inte, utan
    // inbjudan skickas om (SECURITY_REVIEW 18).
    const showLink = mail.status === 'test' && !('blocked' in mail && mail.blocked) && ctx.isGroupAdmin;
    return {
      link: showLink ? link : null,
      emailStatus: mail.status,
      emailNote: mail.note,
      expiresInDays: purpose === 'invite' ? 7 : null,
    };
  }

  /**
   * Den som har user.manage i valt bolag får hantera användare med roll där. Koncernadministratören alla.
   * Ett konto som är koncernadministratör, eller har roll i ett bolag där man själv inte får hantera
   * användare, kan bara koncernadministratören skicka ny länk till.
   */
  private async requireManageUser(ctx: RequestContext, userId: string) {
    if (ctx.isGroupAdmin) return;
    const companyId = requireCompany(ctx, 'user.manage');
    const target = await this.groupUser(ctx, userId);
    const memberships = await systemDb()
      .select({ companyId: membership.companyId })
      .from(membership)
      .where(eq(membership.userId, userId));
    if (!memberships.some((m) => m.companyId === companyId)) throw new ForbiddenException('Användaren har ingen roll i valt bolag');
    const manageable = new Set(ctx.access.filter((a) => a.permissions.includes('user.manage')).map((a) => a.companyId));
    if (target.isGroupAdmin || memberships.some((m) => !manageable.has(m.companyId))) {
      throw new ForbiddenException('Bara koncernadministratören kan skicka ny länk till den här användaren');
    }
  }

  private async groupUser(ctx: RequestContext, userId: string) {
    const [u] = await systemDb()
      .select()
      .from(appUser)
      .where(and(eq(appUser.id, userId), eq(appUser.groupId, ctx.groupId)));
    if (!u) throw new NotFoundException('Användaren finns inte');
    return u;
  }
}

async function roleIdFor(db: Parameters<Parameters<typeof withContext>[1]>[0], key: string): Promise<string> {
  const [r] = await db.select({ id: role.id }).from(role).where(eq(role.key, key));
  if (!r) throw new NotFoundException('Rollen finns inte');
  return r.id;
}
