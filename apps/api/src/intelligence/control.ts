import type { PoolClient } from 'pg';
import { AUTONOMY } from './autonomy';

export interface ControlRow {
  groupId: string;
  paused: boolean;
  pausedAt: string | null;
  pauseReason: string | null;
  monthlyBudgetOre: number;
  realDataApproved: boolean;
}

/** Koncernens nödstopp, budget och godkännande av riktiga data. Skapar raden om den saknas. */
export async function loadControl(client: PoolClient, groupId: string): Promise<ControlRow> {
  await client.query(`insert into intelligence_control (group_id) values ($1) on conflict do nothing`, [groupId]);
  const { rows } = await client.query(
    `select group_id as "groupId", paused, paused_at as "pausedAt", pause_reason as "pauseReason",
            monthly_budget_ore::float as "monthlyBudgetOre", real_data_approved as "realDataApproved"
     from intelligence_control where group_id = $1`,
    [groupId],
  );
  return rows[0];
}

export async function isPaused(client: PoolClient, groupId: string): Promise<boolean> {
  return (await loadControl(client, groupId)).paused;
}

export interface SettingRow {
  id: string | null;
  companyId: string;
  automationKey: string;
  autonomy: number;
  scheduleTime: string | null;
  scheduleDays: number[];
  responsibleUserId: string | null;
  requireApproval: boolean;
  config: Record<string, unknown>;
  lastScheduledFor: string | null;
}

export const SETTING_COLUMNS = `s.id, s.company_id as "companyId", s.automation_key as "automationKey", s.autonomy,
  to_char(s.schedule_time, 'HH24:MI') as "scheduleTime", s.schedule_days as "scheduleDays",
  s.responsible_user_id as "responsibleUserId", s.require_approval as "requireApproval", s.config,
  s.last_scheduled_for::text as "lastScheduledFor"`;

/** Inställningen för en automation i ett bolag. Saknas den är automationen avstängd. */
export async function loadSetting(client: PoolClient, companyId: string, key: string): Promise<SettingRow> {
  const { rows } = await client.query(
    `select ${SETTING_COLUMNS} from automation_setting s where s.company_id = $1 and s.automation_key = $2`,
    [companyId, key],
  );
  return (
    rows[0] ?? {
      id: null,
      companyId,
      automationKey: key,
      autonomy: AUTONOMY.OFF,
      scheduleTime: null,
      scheduleDays: [1, 2, 3, 4, 5],
      responsibleUserId: null,
      requireApproval: true,
      config: {},
      lastScheduledFor: null,
    }
  );
}
