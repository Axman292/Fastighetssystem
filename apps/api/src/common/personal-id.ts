import type { RequestContext } from '../auth/request-context';

/** Rättighet att se hela personnummer. Utan den visas personnummer maskerade (ÅÅÅÅMMDD-****). */
export const PERSONAL_ID_PERMISSION = 'customer.personal_id.read';

export function canSeePersonalId(ctx: RequestContext, companyId: string | null | undefined): boolean {
  if (!companyId) return false;
  return !!ctx.access.find((a) => a.companyId === companyId)?.permissions.includes(PERSONAL_ID_PERMISSION);
}

/** Får användaren se hela personnummer i alla bolag som anropet läser? */
export function canSeePersonalIdEverywhere(ctx: RequestContext, companyIds: string[]): boolean {
  return companyIds.length > 0 && companyIds.every((id) => canSeePersonalId(ctx, id));
}

/** Döljer de fyra sista siffrorna: 19640823-3234 blir 19640823-****. */
export function maskPersonalId<T extends string | null | undefined>(value: T): T {
  if (!value) return value;
  return value.replace(/\d{4}$/, '****') as T;
}

/**
 * Maskerar personnumret på en hyresgäst (eller fakturamottagare) om användaren saknar rättigheten i bolaget.
 * Organisationsnummer visas alltid.
 */
export function guardPersonalId<T extends { kind?: string | null; nationalId?: string | null }>(
  ctx: RequestContext,
  companyId: string | null | undefined,
  row: T,
): T {
  if (!row || row.kind !== 'person' || !row.nationalId || canSeePersonalId(ctx, companyId)) return row;
  return { ...row, nationalId: maskPersonalId(row.nationalId) };
}

/** Visar bara de fyra sista siffrorna i ett kontonummer: 1234567 blir ***4567. */
export function maskAccountNr<T extends string | null | undefined>(value: T): T {
  if (!value) return value;
  return (value.length <= 4 ? '****' : `${'*'.repeat(Math.min(value.length - 4, 8))}${value.slice(-4)}`) as T;
}

/** Kontonummer i autogiro visas hela bara för den som får se hela personnummer. */
export function guardAccountNr(ctx: RequestContext, companyId: string, accountNr: string | null): string | null {
  if (!accountNr || canSeePersonalId(ctx, companyId)) return accountNr;
  return maskAccountNr(accountNr);
}

/** Rättighet att ladda ner autogirofiler, som innehåller personnummer och kontonummer för många betalare. */
export const BANK_FILE_DOWNLOAD_PERMISSION = 'bank_file.download';

/** Kontohavarens id i autogiro: 12 siffror, personnummer eller 00 + organisationsnummer. */
export function guardHolderId(ctx: RequestContext, companyId: string, holderId: string | null): string | null {
  if (!holderId || holderId.startsWith('00') || canSeePersonalId(ctx, companyId)) return holderId;
  return maskPersonalId(holderId);
}
