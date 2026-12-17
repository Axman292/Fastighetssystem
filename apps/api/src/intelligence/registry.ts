import type { PoolClient } from 'pg';
import type { DbContext } from '../db/db';
import { ACTIONS, AUTONOMY } from './autonomy';
import type { SettingRow } from './control';

/**
 * Automationsmallar. Varje modul registrerar sina mallar här, så att Automation
 * Center, schemaläggaren och händelserna fungerar likadant för Property i dag och
 * för Accounting, Finance, Treasury, Hospitality, Projects, Assets och Group senare.
 */

export type ModuleKey = 'property' | 'accounting' | 'finance' | 'treasury' | 'hospitality' | 'projects' | 'assets' | 'group';

export interface RunContext {
  /** Databaskontext för bolaget. Använd tx() för databasarbete. */
  db: DbContext;
  tx: <T>(fn: (client: PoolClient) => Promise<T>) => Promise<T>;
  companyId: string;
  groupId: string;
  runId: string;
  trigger: 'schedule' | 'manual' | 'event' | 'test';
  setting: SettingRow;
  /** Händelsen som startade körningen, om någon. */
  event?: { id: string; type: string; subjectType: string | null; subjectId: string | null; payload: Record<string, unknown> };
}

export interface RunOutcome {
  summary: string;
  result?: unknown;
  itemsCreated?: number;
  minutesSaved?: number;
  aiCostOre?: number;
}

export interface AutomationTemplate {
  key: string;
  module: ModuleKey;
  name: string;
  description: string;
  /** rule = deterministiska regler, ai = använder AI-lagret. */
  kind: 'rule' | 'ai';
  /** Högsta nivå som mallen kan ställas på. */
  maxAutonomy: number;
  /** Nivå som föreslås när mallen slås på. */
  defaultAutonomy: number;
  /** Åtgärder som mallen kan använda. Kontrolleras mot ACTIONS vid start. */
  actions: string[];
  /** Föreslaget schema när mallen slås på. */
  defaultSchedule?: { time: string; days: number[] };
  /** Händelser som startar mallen. */
  events?: string[];
  /** Uppskattad manuell tid i minuter som en körning eller ett godkänt förslag ersätter. */
  minutesPerItem?: number;
  /** Behörigheten som krävs för att godkänna mallens förslag. */
  approvePermission?: string;
  /** Visas som "kommer" i Automation Center och kan inte slås på ännu. */
  planned?: boolean;
  handler?: (run: RunContext) => Promise<RunOutcome>;
}

const TEMPLATES = new Map<string, AutomationTemplate>();

export function registerTemplate(t: AutomationTemplate): void {
  for (const a of t.actions) if (!ACTIONS[a]) throw new Error(`Okänd åtgärd ${a} i mallen ${t.key}`);
  if (t.maxAutonomy < AUTONOMY.OFF || t.maxAutonomy > AUTONOMY.AUTO_INTERNAL) throw new Error(`Ogiltig nivå i ${t.key}`);
  if (!t.planned && !t.handler) throw new Error(`Mallen ${t.key} saknar handler`);
  TEMPLATES.set(t.key, t);
}

export function getTemplate(key: string): AutomationTemplate | undefined {
  return TEMPLATES.get(key);
}

export function allTemplates(): AutomationTemplate[] {
  return [...TEMPLATES.values()];
}

/** Tar bort en mall, bara för tester. */
export function unregisterTemplate(key: string): void {
  TEMPLATES.delete(key);
}
