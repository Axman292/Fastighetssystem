import { ApiError } from './api';

/**
 * Anrop från Mina sidor (hyresgästens sidor). Egen inloggning: vid 401 skickas
 * hyresgästen till /mina-sidor/logga-in, aldrig till personalens inloggning.
 */
export async function portalApi<T>(path: string, options: { method?: string; body?: unknown; form?: FormData } = {}): Promise<T> {
  const headers: Record<string, string> = {};
  let body: BodyInit | undefined;
  if (options.form) body = options.form;
  else if (options.body !== undefined) {
    headers['content-type'] = 'application/json';
    body = JSON.stringify(options.body);
  }
  const res = await fetch(`/api${path}`, { method: options.method ?? 'GET', headers, body, credentials: 'same-origin', cache: 'no-store' });
  if (res.status === 204) return undefined as T;
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 401 && typeof window !== 'undefined' && !path.startsWith('/portal/auth/')) {
      window.location.href = '/mina-sidor/logga-in?utloggad=1';
    }
    throw new ApiError(res.status, data.message ?? 'Något gick fel', data.fields ?? []);
  }
  return data as T;
}

export interface PortalCompany {
  name: string;
  shortName: string | null;
  email: string | null;
  phone: string | null;
  website: string | null;
  bankgiro: string | null;
  plusgiro: string | null;
  addressLine: string | null;
  postalCode: string | null;
  city: string | null;
  hasLogo: boolean;
  logoVersion: number | null;
  accent: string;
}

export interface PortalMe {
  account: { email: string };
  customer: { name: string; customerNr: number };
  company: PortalCompany;
  settings: { welcomeText: string | null; allowFaultReports: boolean; allowContactUpdate: boolean };
  unreadMessages: number;
}

export interface PortalInvoice {
  id: string;
  kind: 'rent_notice' | 'invoice' | 'credit_note';
  invoiceNr: number;
  ocr: string | null;
  invoiceDate: string;
  dueDate: string;
  periodFrom: string | null;
  periodTo: string | null;
  totalOre: number;
  paidOre: number;
  creditedOre: number;
  balanceOre: number;
  objects: string;
  autogiro: boolean;
  state: string;
}

export interface PortalContract {
  id: string;
  contractNr: number;
  type: string;
  status: string;
  state: 'current' | 'notice' | 'upcoming' | 'ended';
  startDate: string;
  endDate: string | null;
  noticeMonths: number;
  monthlyOre: number;
  monthlyVatOre: number;
  hasResponsibility: boolean;
  objects: { objectNr: string; type: string; addressLine: string | null; apartmentNr: string | null; areaM2: number | null; rooms: number | null; propertyName: string }[];
}

export interface PortalKeyReceipt {
  id: string;
  receiptNr: number;
  handedOutOn: string;
  objectNr: string | null;
  propertyName: string;
  keys: { keyNr: string; kind: string; description: string | null; count: number }[];
}

export interface PortalCase {
  id: string;
  orderNr: number;
  title: string;
  category: string;
  categoryLabel: string;
  status: string;
  statusLabel: string;
  createdAt: string;
  doneAt: string | null;
  scheduledDate: string | null;
  objectNr: string | null;
}

export interface PortalCaseDetail {
  id: string;
  orderNr: number;
  title: string;
  category: string;
  status: string;
  statusLabel: string;
  propertyName: string;
  objectNr: string | null;
  createdAt: string;
  doneAt: string | null;
  scheduledDate: string | null;
  canWrite: boolean;
  events: { id: string; createdAt: string; kind: 'status' | 'message' | 'you'; body: string | null }[];
}

export interface PortalMessage {
  id: string;
  subject: string | null;
  body: string;
  sentAt: string;
  readAt: string | null;
}

export interface PortalNotice {
  id: string;
  title: string;
  body: string;
  pinned: boolean;
  publishFrom: string;
  publishUntil: string | null;
  propertyName: string | null;
}

export interface PortalOverview {
  toPayOre: number;
  overdueCount: number;
  nextInvoice: PortalInvoice | null;
  contracts: PortalContract[];
  openCases: PortalCase[];
  messages: PortalMessage[];
  notices: PortalNotice[];
}

export interface PortalProfile {
  name: string;
  customerNr: number;
  kind: string;
  email: string | null;
  phone: string | null;
  addressLine: string | null;
  careOf: string | null;
  postalCode: string | null;
  city: string | null;
  deliveryMethod: string;
  loginEmail: string;
  allowContactUpdate: boolean;
}

/** Betalstatus i hyresgästens ord. */
export const PORTAL_INVOICE_STATE: Record<string, { label: string; tone: 'neutral' | 'good' | 'warn' | 'bad' | 'accent' }> = {
  unpaid: { label: 'Att betala', tone: 'accent' },
  partially_paid: { label: 'Delvis betald', tone: 'warn' },
  overdue: { label: 'Förfallen', tone: 'bad' },
  paid: { label: 'Betald', tone: 'good' },
  overpaid: { label: 'Betald', tone: 'good' },
  credited: { label: 'Krediterad', tone: 'neutral' },
  credit_note: { label: 'Kreditfaktura', tone: 'neutral' },
};

export const PORTAL_CONTRACT_STATE: Record<string, { label: string; tone: 'neutral' | 'good' | 'warn' | 'bad' | 'accent' }> = {
  current: { label: 'Gäller', tone: 'good' },
  notice: { label: 'Uppsagt', tone: 'warn' },
  upcoming: { label: 'Börjar snart', tone: 'accent' },
  ended: { label: 'Avslutat', tone: 'neutral' },
};

export const CASE_TONE = (status: string): 'neutral' | 'good' | 'accent' =>
  status === 'cancelled' ? 'neutral' : status === 'done' || status === 'closed' ? 'good' : 'accent';

const MONTHS = ['januari', 'februari', 'mars', 'april', 'maj', 'juni', 'juli', 'augusti', 'september', 'oktober', 'november', 'december'];

/** "30 november 2026" från ÅÅÅÅ-MM-DD (eller en tidpunkt). */
export function fmtDay(iso: string): string {
  const [y, m, d] = iso.slice(0, 10).split('-').map(Number);
  return `${d} ${MONTHS[m - 1]} ${y}`;
}
