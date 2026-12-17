/** Typer och texter för TerraMetry Intelligence och Automation Center. */

export interface Control {
  groupId: string;
  paused: boolean;
  pausedAt: string | null;
  pauseReason: string | null;
  monthlyBudgetOre: number;
  realDataApproved: boolean;
}

export interface Template {
  key: string;
  module: string;
  name: string;
  description: string;
  kind: 'rule' | 'ai';
  maxAutonomy: number;
  defaultAutonomy: number;
  defaultSchedule: { time: string; days: number[] } | null;
  events: string[];
  planned: boolean;
  actions: { key: string; label: string; risk: string }[];
}

export interface Setting {
  id: string;
  companyId: string;
  automationKey: string;
  autonomy: number;
  scheduleTime: string | null;
  scheduleDays: number[];
  responsibleUserId: string | null;
  requireApproval: boolean;
}

export interface Run {
  id: string;
  companyId: string;
  companyName?: string;
  automationKey: string;
  trigger: 'schedule' | 'manual' | 'event' | 'test';
  status: 'queued' | 'running' | 'succeeded' | 'failed' | 'skipped' | 'cancelled';
  attempts: number;
  maxAttempts: number;
  startedAt: string | null;
  finishedAt: string | null;
  error: string | null;
  summary: string | null;
  result: unknown;
  itemsCreated: number;
  minutesSaved: number;
  aiCostOre: number;
  createdAt: string;
}

export interface Overview {
  control: Control;
  provider: { name: string; external: boolean };
  monthCostOre: number;
  monthCalls: number;
  autonomyLabels: Record<string, string>;
  canManage: boolean;
  templates: Template[];
  settings: Setting[];
  lastRuns: Run[];
}

export interface Suggestion {
  id: string;
  companyId: string;
  companyName: string;
  feature: string;
  status: 'proposed' | 'approved' | 'modified' | 'rejected' | 'stale' | 'failed';
  title: string;
  evidence: { label: string; detail?: string }[];
  source: 'rule' | 'ai';
  createdAt: string;
  decidedAt: string | null;
  decidedByName: string | null;
  decisionNote: string | null;
  outcome: { reason?: string } | null;
  costOre: number | null;
}

export interface DigestSection {
  key: string;
  label: string;
  count: number;
  amountOre?: number;
  tone: 'neutral' | 'warn' | 'bad';
  href: string;
  items: { label: string; detail?: string; href?: string }[];
}

export interface MorningRound {
  date: string;
  companyId: string;
  total: number;
  sections: DigestSection[];
}

export interface Usage {
  companyId: string;
  feature: string;
  runs?: number;
  succeeded?: number;
  failed?: number;
  calls?: number;
  blocked?: number;
  costOre?: number;
  total?: number;
  open?: number;
  approved?: number;
  modified?: number;
  rejected?: number;
  stale?: number;
  accuracy: number | null;
  minutesSaved: number;
  remainingManual: number;
}

export const RUN_STATUS: Record<Run['status'], { label: string; tone: 'neutral' | 'good' | 'warn' | 'bad' | 'accent' }> = {
  queued: { label: 'I kö', tone: 'neutral' },
  running: { label: 'Pågår', tone: 'accent' },
  succeeded: { label: 'Klar', tone: 'good' },
  failed: { label: 'Misslyckades', tone: 'bad' },
  skipped: { label: 'Hoppades över', tone: 'neutral' },
  cancelled: { label: 'Stoppad', tone: 'warn' },
};

export const TRIGGER: Record<Run['trigger'], string> = { schedule: 'Schema', manual: 'Manuellt', event: 'Händelse', test: 'Test' };

export const SUGGESTION_STATUS: Record<Suggestion['status'], { label: string; tone: 'neutral' | 'good' | 'warn' | 'bad' | 'accent' }> = {
  proposed: { label: 'Väntar', tone: 'accent' },
  approved: { label: 'Godkänd', tone: 'good' },
  modified: { label: 'Ändrad och godkänd', tone: 'good' },
  rejected: { label: 'Avvisad', tone: 'neutral' },
  stale: { label: 'Inaktuell', tone: 'warn' },
  failed: { label: 'Misslyckades', tone: 'bad' },
};

export const DAYS = ['', 'Mån', 'Tis', 'Ons', 'Tor', 'Fre', 'Lör', 'Sön'];

export function scheduleLabel(s: { scheduleTime: string | null; scheduleDays: number[] } | null): string {
  if (!s || !s.scheduleTime) return 'Vid händelse eller manuellt';
  const d = [...s.scheduleDays].sort();
  const days =
    d.join() === '1,2,3,4,5' ? 'Vardagar' : d.length === 7 ? 'Varje dag' : d.map((x) => DAYS[x]).join(', ');
  return `${days} ${s.scheduleTime}`;
}
