import { ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { requirePermission, RequestContext } from '../auth/request-context';
import { assertAction } from './autonomy';
import { isPaused, loadSetting } from './control';

/**
 * AI- och regelförslag som väntar på en människa.
 *
 * Varje funktion registrerar en SuggestionHandler som säger vilken behörighet och
 * åtgärd ett godkännande kräver, hur underlaget kontrolleras på nytt och hur
 * förslaget genomförs med befintlig affärslogik. Godkännandet sker i en
 * transaktion med radlås, så att samma förslag aldrig kan genomföras två gånger.
 */

export interface SuggestionRow {
  id: string;
  companyId: string;
  feature: string;
  subjectType: string;
  subjectId: string;
  status: string;
  title: string;
  proposal: Record<string, unknown>;
  evidence: { label: string; detail?: string }[];
  basis: Record<string, unknown>;
  source: 'rule' | 'ai';
  createdAt: string;
  decidedAt: string | null;
  decidedBy: string | null;
  decisionNote: string | null;
  outcome: unknown;
}

export const SUGGESTION_COLUMNS = `s.id, s.company_id as "companyId", s.feature, s.subject_type as "subjectType", s.subject_id as "subjectId",
  s.status, s.title, s.proposal, s.evidence, s.basis, s.source, s.created_at as "createdAt", s.decided_at as "decidedAt",
  s.decided_by as "decidedBy", s.decision_note as "decisionNote", s.outcome`;

export interface SuggestionHandler {
  feature: string;
  /** Åtgärd i ACTIONS som ett godkännande innebär. */
  action: string;
  /** Behörighet som krävs i bolaget när förslaget godkänns. */
  permission: string;
  /**
   * Kontrollerar att underlaget fortfarande gäller (till exempel att avin inte har
   * betalats eller krediterats sedan förslaget skapades). Returnerar skälet om inte.
   */
  verify: (client: PoolClient, s: SuggestionRow, changes: Record<string, unknown> | null) => Promise<string | null>;
  /** Genomför förslaget med befintlig affärslogik. Kastar för att avbryta allt. */
  apply: (client: PoolClient, s: SuggestionRow, changes: Record<string, unknown> | null, ctx: RequestContext) => Promise<unknown>;
  /**
   * false för förslag som används direkt i ett formulär (till exempel en tolkad faktura).
   * De visas inte i inkorgen "Att godkänna" medan de är öppna; utfallet sparas när formuläret sparas.
   */
  inbox?: boolean;
}

const HANDLERS = new Map<string, SuggestionHandler>();

export function registerSuggestionHandler(h: SuggestionHandler): void {
  HANDLERS.set(h.feature, h);
}

/** Funktioner vars öppna förslag hör till ett formulär och inte till inkorgen. */
export function formOnlyFeatures(): string[] {
  return [...HANDLERS.values()].filter((h) => h.inbox === false).map((h) => h.feature);
}

export interface NewSuggestion {
  companyId: string;
  feature: string;
  subjectType: string;
  subjectId: string;
  title: string;
  proposal: Record<string, unknown>;
  evidence?: { label: string; detail?: string }[];
  basis?: Record<string, unknown>;
  source?: 'rule' | 'ai';
  runId?: string | null;
  aiCallId?: string | null;
}

/**
 * Sparar ett förslag. Finns redan ett öppet förslag för samma sak och funktion
 * ersätts det inte; det befintliga returneras.
 */
export async function createSuggestion(client: PoolClient, s: NewSuggestion): Promise<{ id: string; created: boolean }> {
  const ins = await client.query(
    `insert into ai_suggestion (company_id, feature, subject_type, subject_id, title, proposal, evidence, basis, source, run_id, ai_call_id)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
     on conflict (company_id, feature, subject_type, subject_id) where status = 'proposed' do nothing
     returning id`,
    [
      s.companyId,
      s.feature,
      s.subjectType,
      s.subjectId,
      s.title.slice(0, 300),
      JSON.stringify(s.proposal),
      JSON.stringify(s.evidence ?? []),
      JSON.stringify(s.basis ?? {}),
      s.source ?? 'rule',
      s.runId ?? null,
      s.aiCallId ?? null,
    ],
  );
  if (ins.rows[0]) return { id: ins.rows[0].id, created: true };
  const { rows } = await client.query(
    `select id from ai_suggestion where company_id = $1 and feature = $2 and subject_type = $3 and subject_id = $4 and status = 'proposed'`,
    [s.companyId, s.feature, s.subjectType, s.subjectId],
  );
  return { id: rows[0].id, created: false };
}

export type Decision = 'approve' | 'reject';

/**
 * Godkänner eller avvisar ett förslag. Kontrollerar i tur och ordning: att
 * förslaget finns och fortfarande är öppet (radlås, så att ett samtidigt klick
 * väntar och sedan får "redan hanterat"), nödstoppet, användarens behörighet
 * just nu, att nivån tillåter åtgärden och att underlaget fortfarande stämmer.
 */
export async function decide(
  client: PoolClient,
  ctx: RequestContext,
  id: string,
  decision: Decision,
  note: string | null,
  changes: Record<string, unknown> | null,
  /** Anger om förslaget ändrades innan det användes; annars avgörs det av changes. */
  modified?: boolean,
): Promise<{ status: string; outcome: unknown }> {
  const { rows } = await client.query(`select ${SUGGESTION_COLUMNS} from ai_suggestion s where s.id = $1 for update`, [id]);
  const s = rows[0] as SuggestionRow | undefined;
  if (!s) throw new NotFoundException('Förslaget finns inte');
  if (s.status !== 'proposed') throw new ConflictException('Förslaget är redan hanterat');
  const handler = HANDLERS.get(s.feature);
  if (!handler) throw new ConflictException('Förslaget kan inte hanteras i den här versionen');
  requirePermission(ctx, s.companyId, handler.permission);

  const mark = async (status: string, outcome: unknown) => {
    await client.query(
      `update ai_suggestion set status = $2, decided_by = app.current_user_id(), decided_at = now(), decision_note = $3, outcome = $4 where id = $1`,
      [id, status, note, outcome === undefined ? null : JSON.stringify(outcome)],
    );
    return { status, outcome };
  };

  if (decision === 'reject') return mark('rejected', null);

  if (await isPaused(client, ctx.groupId)) throw new ForbiddenException('All agentisk aktivitet är pausad');
  const setting = await loadSetting(client, s.companyId, s.feature);
  assertAction(handler.action, { level: setting.autonomy, humanApproved: true });

  const stale = await handler.verify(client, s, changes);
  if (stale) {
    await mark('stale', { reason: stale });
    return { status: 'stale', outcome: { reason: stale } };
  }
  const outcome = await handler.apply(client, s, changes, ctx);
  const wasModified = modified ?? Boolean(changes && Object.keys(changes).length);
  return mark(wasModified ? 'modified' : 'approved', outcome);
}
