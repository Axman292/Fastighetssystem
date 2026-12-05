export type TaskStatus = 'overdue' | 'today' | 'due' | 'upcoming' | 'no_date' | 'done' | 'inactive';
export type Unit = 'day' | 'week' | 'month' | 'year';

export interface Task {
  id: string;
  companyId: string;
  companyName: string;
  propertyId: string | null;
  propertyName: string | null;
  addressLine: string | null;
  objectId: string | null;
  objectNr: string | null;
  title: string;
  description: string | null;
  location: string | null;
  assigneeUserId: string | null;
  assigneeName: string | null;
  priority: 'normal' | 'high';
  intervalCount: number | null;
  intervalUnit: Unit | null;
  scheduleFrom: 'done' | 'due';
  nextDue: string | null;
  lastDone: string | null;
  leadDays: number;
  checklist: string[];
  done: boolean;
  active: boolean;
  status: TaskStatus;
  statusLabel: string;
  intervalLabel: string;
  completionCount?: number;
  createdByName?: string | null;
}

export interface Completion {
  id: string;
  doneDate: string;
  dueDate: string | null;
  nextDue: string | null;
  note: string | null;
  checklist: { text: string; done: boolean }[];
  doneBy: string | null;
  doneByName: string | null;
  createdAt: string;
}

export type TaskDetail = Task & { completions: Completion[] };

export interface TaskSummary {
  overdue: number;
  todo: number;
  upcoming: number;
  recurring: number;
  unassigned: number;
  doneLast30: number;
}

export interface TaskOptions {
  properties: { id: string; name: string; designation: string; companyId: string }[];
  objects: { id: string; objectNr: string; propertyId: string; type: string }[];
  users: { id: string; name: string; roleName: string; roleKey: string }[];
}

export interface MyWorkOrder {
  id: string;
  companyId: string;
  companyName: string;
  orderNr: number;
  title: string;
  priority: string;
  priorityLabel: string;
  status: string;
  statusLabel: string;
  propertyName: string;
  addressLine: string | null;
  objectNr: string | null;
  location: string | null;
  dueDate: string | null;
  scheduledDate: string | null;
  overdue: boolean;
}

export interface MyWork {
  tasks: Task[];
  workOrders: MyWorkOrder[];
  recentlyDone: { id: string; taskId: string; title: string; propertyName: string | null; doneDate: string; note: string | null; nextDue: string | null }[];
  canCreateIn: { companyId: string; companyName: string }[];
}

export type Tone = 'neutral' | 'good' | 'warn' | 'bad' | 'accent';

export function statusTone(s: TaskStatus): Tone {
  if (s === 'overdue') return 'bad';
  if (s === 'today' || s === 'due') return 'warn';
  if (s === 'done') return 'good';
  if (s === 'no_date') return 'accent';
  return 'neutral';
}

export const UNIT_OPTIONS: { value: Unit; one: string; many: string }[] = [
  { value: 'day', one: 'dag', many: 'dagar' },
  { value: 'week', one: 'vecka', many: 'veckor' },
  { value: 'month', one: 'månad', many: 'månader' },
  { value: 'year', one: 'år', many: 'år' },
];

/** "om 3 dagar", "idag", "4 dagar sen". */
export function relativeDay(iso: string | null, today: string): string {
  if (!iso) return 'Inget datum';
  const d = Math.round((Date.parse(`${iso}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000);
  if (d === 0) return 'Idag';
  if (d === 1) return 'Imorgon';
  if (d === -1) return 'Igår';
  if (d < 0) return `${-d} dagar sen`;
  if (d < 14) return `Om ${d} dagar`;
  if (d < 60) return `Om ${Math.round(d / 7)} veckor`;
  return `Om ${Math.round(d / 30)} månader`;
}
