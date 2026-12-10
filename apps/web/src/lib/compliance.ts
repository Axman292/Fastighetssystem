type Tone = 'neutral' | 'good' | 'warn' | 'bad' | 'accent';

export type ItemStatus = 'overdue' | 'due' | 'ok' | 'no_date' | 'done' | 'inactive';

export const STATUS_TONE: Record<ItemStatus, Tone> = {
  overdue: 'bad',
  due: 'warn',
  ok: 'good',
  no_date: 'neutral',
  done: 'good',
  inactive: 'neutral',
};

export const RESULT_LABEL: Record<string, { label: string; tone: Tone }> = {
  approved: { label: 'Godkänd', tone: 'good' },
  remarks: { label: 'Anmärkningar', tone: 'warn' },
  failed: { label: 'Underkänd', tone: 'bad' },
};

export const CHECK_LABEL: Record<string, { label: string; tone: Tone }> = {
  ok: { label: 'OK', tone: 'good' },
  remark: { label: 'Anmärkning', tone: 'warn' },
  na: { label: 'Ej aktuellt', tone: 'neutral' },
};

/** Färgprick per kategori i kalendern. Bara färgtoken, så att mörkt läge fungerar. */
export const CATEGORY_DOT: Record<string, string> = {
  ventilation: 'bg-accent',
  fire: 'bg-bad',
  elevator: 'bg-warn',
  tank: 'bg-ink-2',
  electric: 'bg-warn',
  radon: 'bg-good',
  energy: 'bg-good',
  playground: 'bg-accent',
  refrigerant: 'bg-ink-3',
  water: 'bg-accent',
  doors: 'bg-ink-3',
  waste: 'bg-ink-3',
  other: 'bg-ink-3',
};

export function intervalLabel(months: number | null): string {
  if (!months) return 'Engång';
  if (months % 12 === 0) return months === 12 ? 'Varje år' : `Vart ${months / 12}:e år`;
  return months === 1 ? 'Varje månad' : `Var ${months}:e månad`;
}

export interface ComplianceItem {
  id: string;
  companyId: string;
  companyName: string;
  propertyId: string;
  propertyName: string;
  propertyDesignation: string;
  buildingId: string | null;
  buildingName: string | null;
  templateKey: string | null;
  name: string;
  category: string;
  categoryLabel: string;
  kind: 'external' | 'self';
  kindLabel: string;
  description: string | null;
  intervalMonths: number | null;
  leadDays: number;
  nextDue: string | null;
  lastDone: string | null;
  responsibleUserId: string | null;
  responsibleName: string | null;
  supplierId: string | null;
  supplierName: string | null;
  checklist: string[];
  active: boolean;
  notes: string | null;
  openRemarks: number;
  lastResult: string | null;
  status: ItemStatus;
  statusLabel: string;
}

export interface CheckResult {
  text: string;
  status: 'ok' | 'remark' | 'na';
  note?: string | null;
}

export interface Inspection {
  id: string;
  performedDate: string;
  performedBy: string | null;
  supplierId: string | null;
  supplierName: string | null;
  result: 'approved' | 'remarks' | 'failed';
  summary: string | null;
  checklist: CheckResult[];
  remedyDue: string | null;
  remediedAt: string | null;
  remediedNote: string | null;
  nextDue: string | null;
  signedAt: string | null;
  signedByName: string | null;
  voidedAt: string | null;
  voidReason: string | null;
  voidedByName: string | null;
  createdAt: string;
  createdByName: string | null;
}

export interface ComplianceDocument {
  id: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  description: string | null;
  inspectionId: string | null;
  createdAt: string;
  createdByName: string | null;
}

export interface ComplianceDetail extends ComplianceItem {
  inspections: Inspection[];
  documents: ComplianceDocument[];
}

export interface ComplianceAlert {
  key: string;
  kind: 'due' | 'no_date' | 'remark';
  label: string;
  date: string;
  overdue: boolean;
  severity: 'high' | 'normal';
  itemId: string;
  itemName: string;
  category: string;
  categoryLabel: string;
  propertyId: string;
  propertyName: string;
  buildingName: string | null;
  companyId: string;
  companyName: string;
  responsibleName: string | null;
  supplierName: string | null;
  message: string;
  inspectionId: string | null;
  projected?: boolean;
}

export interface ComplianceSummary {
  total: number;
  overdue: number;
  due: number;
  noDate: number;
  ok: number;
  within30: number;
  remarks: number;
  propertiesWithout: number;
  properties: number;
  doneLastYear: number;
}

export interface Template {
  key: string;
  name: string;
  category: string;
  categoryLabel: string;
  kind: 'external' | 'self';
  intervalMonths: number | null;
  leadDays: number;
  description: string;
  checklist: string[];
}

export interface ComplianceOptions {
  properties: { id: string; name: string; designation: string }[];
  buildings: { id: string; propertyId: string; name: string }[];
  users: { id: string; name: string; email: string }[];
  suppliers: { id: string; name: string }[];
  categories: { value: string; label: string }[];
  kinds: { value: string; label: string }[];
  templates: Template[];
}

export function alertTone(a: ComplianceAlert): Tone {
  if (a.overdue || a.label === 'Underkänd') return 'bad';
  if (a.kind === 'no_date') return 'neutral';
  if (a.kind === 'remark') return 'warn';
  return a.severity === 'high' ? 'warn' : 'accent';
}

export function fmtBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} kB`;
  return `${(n / 1024 / 1024).toFixed(1).replace('.', ',')} MB`;
}
