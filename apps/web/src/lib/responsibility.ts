export type Party = 'landlord' | 'tenant';

export const PARTY_LABEL: Record<Party, string> = { landlord: 'Hyresvärd', tenant: 'Hyresgäst' };

export interface ResponsibilityItem {
  category: string;
  item: string;
  operation: Party | null;
  maintenance: Party | null;
  note: string | null;
}

export interface ResponsibilityTemplate {
  id: string;
  companyId: string;
  companyName: string;
  name: string;
  contractType: string | null;
  description: string | null;
  isDefault: boolean;
  active: boolean;
  updatedAt: string;
  itemCount: number;
  items?: ResponsibilityItem[];
}

export interface StandardList {
  key: string;
  name: string;
  contractType: string;
  description: string;
  itemCount: number;
  items: ResponsibilityItem[];
}

export interface ContractResponsibility {
  items: ResponsibilityItem[];
  updatedAt: string | null;
  updatedBy: string | null;
  suggestedTemplate: { id: string; name: string } | null;
  suggestedStandard: string | null;
}

/** Raderna grupperade under sina rubriker, i den ordning rubrikerna först förekommer. */
export function groupItems<T extends { category: string }>(items: T[]): { category: string; rows: { row: T; index: number }[] }[] {
  const groups: { category: string; rows: { row: T; index: number }[] }[] = [];
  items.forEach((row, index) => {
    let g = groups.find((x) => x.category === row.category);
    if (!g) {
      g = { category: row.category, rows: [] };
      groups.push(g);
    }
    g.rows.push({ row, index });
  });
  return groups;
}

/** Hur många delar varje part ansvarar för (drift eller underhåll). */
export function partyCounts(items: ResponsibilityItem[]) {
  const n = (p: Party) => items.filter((i) => i.operation === p || i.maintenance === p).length;
  return { landlord: n('landlord'), tenant: n('tenant') };
}
