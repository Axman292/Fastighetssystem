export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    public fields: { path: string; message: string }[] = [],
  ) {
    super(message);
  }
}

/** Anropar API:et via /api. companyId skickas som header när ett visst bolag ska användas. */
/**
 * Byter sida en enda gång. Flera samtidiga anrop (t.ex. sessionen och ett API-svar som båda
 * vill skicka fastighetsskötaren till Mina uppgifter) startar annars var sin navigering,
 * och den andra kan avbryta den första.
 */
let redirectingTo: string | null = null;
export function redirectOnce(path: string, replace = false): void {
  if (typeof window === 'undefined' || redirectingTo) return;
  redirectingTo = path;
  if (replace) window.location.replace(path);
  else window.location.href = path;
}

export async function api<T>(
  path: string,
  options: { method?: string; body?: unknown; companyId?: string } = {},
): Promise<T> {
  const headers: Record<string, string> = {};
  if (options.body !== undefined) headers['content-type'] = 'application/json';
  if (options.companyId) headers['x-company-id'] = options.companyId;
  const res = await fetch(`/api${path}`, {
    method: options.method ?? 'GET',
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
    credentials: 'same-origin',
    cache: 'no-store',
  });
  if (res.status === 204) return undefined as T;
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 401 && typeof window !== 'undefined' && !path.startsWith('/auth/')) {
      redirectOnce('/login?utloggad=1');
    }
    if (res.status === 401 && typeof window !== 'undefined' && path === '/auth/me') {
      redirectOnce('/login');
    }
    if (res.status === 403 && data.code === 'mfa_setup_required' && typeof window !== 'undefined' && window.location.pathname !== '/konto') {
      redirectOnce('/konto');
      // Sidan byts ut: svara aldrig, så att sidan inte hinner visa eller kasta ett fel innan den lämnas.
      return new Promise<T>(() => undefined);
    }
    // Fastighetsskötaren når bara Mina uppgifter
    if (res.status === 403 && data.code === 'limited_role' && typeof window !== 'undefined' && !window.location.pathname.startsWith('/mina-uppgifter')) {
      redirectOnce('/mina-uppgifter');
      // Sidan byts ut: svara aldrig, så att sidan inte hinner visa eller kasta ett fel innan den lämnas.
      return new Promise<T>(() => undefined);
    }
    throw new ApiError(res.status, data.message ?? 'Något gick fel', data.fields ?? []);
  }
  return data as T;
}

/**
 * Felmeddelande för fel som inte visas vid något av fälten i formuläret (keys).
 * Gör att ett fel från API:et aldrig försvinner tyst. null när allt redan syns vid fälten.
 */
export function errorsOutside(error: ApiError | null | undefined, keys: string[]): string | null {
  if (!error) return null;
  if (!error.fields.length) return error.message;
  const rest = error.fields.filter((f) => !keys.some((k) => f.path === k || f.path.startsWith(`${k}.`)));
  if (!rest.length) return null;
  return rest.map((f) => (f.path ? `${f.path}: ${f.message}` : f.message)).join('. ');
}

export interface CompanyAccess {
  companyId: string;
  companyName: string;
  shortName: string | null;
  color: string | null;
  roleKey: string;
  roleName: string;
  permissions: string[];
}

export interface Me {
  user: { id: string; name: string; email: string; isGroupAdmin: boolean; mfaEnabled: boolean };
  companies: CompanyAccess[];
  activeCompanyId: string | null;
  /** Koncernen kräver tvåstegsverifiering och den är inte uppsatt än. */
  mfaSetupRequired: boolean;
  sessionIdleMinutes: number;
}

export interface Company {
  id: string;
  name: string;
  orgNr: string;
  vatNr: string | null;
  addressLine: string | null;
  postalCode: string | null;
  city: string | null;
  bankgiro: string | null;
  plusgiro: string | null;
  fiscalYearStart: number;
  hogiaClientId: string | null;
  invoiceEmail: string | null;
  emailSenderName: string | null;
  fTax: boolean;
  invoiceFooter: string | null;
  roundToKrona: boolean;
  active: boolean;
  updatedAt: string;
  reminderFeeOre: number;
  reminderFeeAgreed: boolean;
  reminderGraceDays: number;
  reminderDueDays: number;
  lateInterestBp: number;
  lateInterestReference: boolean;
  lateInterestMarginBp: number;
  lateInterestMinOre: number;
  lateInterestMethod: 'next_notice' | 'invoice';
  lateInterestFrom: string;
  badDebtAccount: string;
  shortName: string | null;
  color: string | null;
  invoiceAccent: string;
  invoiceLogoSize: 'small' | 'medium' | 'large';
  invoiceShowName: boolean;
  invoicePhone: string | null;
  invoiceWebsite: string | null;
  invoiceMessage: string | null;
  invoiceLogoName: string | null;
  invoiceLogoUpdatedAt: string | null;
}

export interface BankAccount {
  id: string;
  companyId: string;
  companyName: string;
  purpose: string;
  bankName: string | null;
  clearingNr: string | null;
  accountNr: string | null;
  iban: string | null;
}

export interface CostCenter {
  id: string;
  companyId: string;
  companyName: string;
  code: string;
  name: string;
  active: boolean;
}

export interface AuditRow {
  id: number;
  occurredAt: string;
  companyId: string;
  tableName: string;
  rowId: string;
  action: string;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
  userName: string | null;
}
