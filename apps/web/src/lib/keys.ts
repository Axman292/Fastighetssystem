export type KeyKind = 'key' | 'tag' | 'card' | 'remote' | 'other';
export type RecipientKind = 'tenant' | 'contractor' | 'other';

export const KEY_KIND_LABEL: Record<KeyKind, string> = {
  key: 'Nyckel',
  tag: 'Tagg',
  card: 'Kort',
  remote: 'Fjärrkontroll',
  other: 'Övrigt',
};

export const RECIPIENT_KIND_LABEL: Record<RecipientKind, string> = {
  tenant: 'Hyresgäst',
  contractor: 'Hantverkare',
  other: 'Annan',
};

export interface KeyItem {
  id: string;
  companyId: string;
  companyName: string;
  propertyId: string;
  propertyName: string;
  objectId: string | null;
  objectNr: string | null;
  keyNr: string;
  kind: KeyKind;
  keySystem: string | null;
  description: string | null;
  totalCount: number;
  notes: string | null;
  active: boolean;
  outCount: number;
  availableCount: number;
  lostCount: number;
}

export interface KeyReceipt {
  id: string;
  companyId: string;
  companyName: string;
  receiptNr: number;
  recipientKind: RecipientKind;
  customerId: string | null;
  supplierId: string | null;
  recipientName: string;
  recipientPhone: string | null;
  customerNr: number | null;
  propertyId: string;
  propertyName: string;
  objectId: string | null;
  objectNr: string | null;
  contractId: string | null;
  contractNr: number | null;
  handedOutOn: string;
  dueBackOn: string | null;
  signed: boolean;
  note: string | null;
  totalCount: number;
  outCount: number;
  lostCount: number;
  summary: string | null;
  lastReturnOn: string | null;
  moveOutOn: string | null;
  voidedAt: string | null;
  voidReason: string | null;
  voidedByName: string | null;
}

export interface KeyReceiptDetail extends KeyReceipt {
  lines: { id: string; keyId: string; keyNr: string; kind: KeyKind; keySystem: string | null; description: string | null; objectNr: string | null; count: number; returned: number; lost: number; outCount: number }[];
  returns: { id: string; lineId: string; keyNr: string; kind: 'returned' | 'lost'; count: number; occurredOn: string; note: string | null; createdByName: string | null }[];
  /** Bara när kvittensen just skapats: saker som kan vara fel men inte stoppar utlämningen. */
  warnings?: string[];
}

export interface KeyOverview {
  items: number;
  outCount: number;
  openReceipts: number;
  overdue: number;
  movingOut: number;
  unsigned: number;
  lostLastYear: number;
}

type Tone = 'neutral' | 'good' | 'warn' | 'bad' | 'accent';

/** Status för en kvittens: vad som är kvar ute och om något behöver göras. */
export function receiptState(r: KeyReceipt, today: string): { label: string; tone: Tone; hint?: string } {
  if (r.voidedAt) return { label: 'Makulerad', tone: 'neutral', hint: r.voidReason ?? undefined };
  if (r.outCount === 0) return { label: r.lostCount ? 'Klar, med förlust' : 'Återlämnad', tone: r.lostCount ? 'warn' : 'good' };
  if (r.moveOutOn && r.moveOutOn < today) return { label: 'Utflyttad, nycklar ute', tone: 'bad', hint: `Flyttade ${r.moveOutOn}` };
  if (r.dueBackOn && r.dueBackOn < today) return { label: 'Försenad', tone: 'bad', hint: `Skulle tillbaka ${r.dueBackOn}` };
  if (r.moveOutOn && r.moveOutOn <= addDays(today, 60)) return { label: 'Ska tillbaka', tone: 'warn', hint: `Flyttar ut ${r.moveOutOn}` };
  if (r.moveOutOn) return { label: r.outCount < r.totalCount ? 'Delvis tillbaka' : 'Ute', tone: r.outCount < r.totalCount ? 'accent' : 'neutral', hint: `Avtalet slutar ${r.moveOutOn}` };
  if (r.outCount < r.totalCount) return { label: 'Delvis tillbaka', tone: 'accent' };
  return { label: 'Ute', tone: 'neutral', hint: r.dueBackOn ? `Tillbaka senast ${r.dueBackOn}` : undefined };
}

function addDays(iso: string, days: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}
