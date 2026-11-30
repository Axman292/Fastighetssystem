'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Badge, Button, Table, Td } from './ui';
import { DELIVERY_LABEL, DELIVERY_STATUS, INVOICE_KIND_LABEL, INVOICE_STATE, fmtOre, fmtPeriod } from '@/lib/format';

export interface InvoiceRow {
  id: string;
  companyId: string;
  companyName: string;
  kind: string;
  status: string;
  state: string;
  invoiceNr: number | null;
  ocr: string | null;
  invoiceDate: string;
  dueDate: string;
  periodFrom: string | null;
  periodTo: string | null;
  customerId: string;
  customerName: string;
  customerNr: number;
  contractId: string | null;
  contractNr: number | null;
  billingRunId: string | null;
  legacy?: boolean;
  netOre: number;
  vatOre: number;
  totalOre: number;
  paidOre: number;
  creditedOre: number;
  balanceOre: number;
  creditsInvoiceId: string | null;
  deliveryMethod: string;
  deliveryStatus: string | null;
  objects: string;
  properties?: string;
  autogiro?: boolean;
}

export function InvoiceStateBadge({ state }: { state: string }) {
  const s = INVOICE_STATE[state] ?? { label: state, tone: 'neutral' as const };
  return <Badge tone={s.tone}>{s.label}</Badge>;
}

/** Kolumner som kan visas i fakturalistan. */
export const INVOICE_COLUMNS = [
  { key: 'nr', label: 'Nr' },
  { key: 'kind', label: 'Typ' },
  { key: 'customer', label: 'Kund' },
  { key: 'company', label: 'Bolag' },
  { key: 'property', label: 'Fastighet' },
  { key: 'invoiceDate', label: 'Fakturadatum' },
  { key: 'period', label: 'Period' },
  { key: 'due', label: 'Förfaller' },
  { key: 'net', label: 'Exkl. moms' },
  { key: 'vat', label: 'Moms' },
  { key: 'total', label: 'Belopp' },
  { key: 'balance', label: 'Kvar att betala' },
  { key: 'delivery', label: 'Leveranssätt' },
  { key: 'deliveryStatus', label: 'Leveransstatus' },
  { key: 'autogiro', label: 'Autogiro' },
  { key: 'state', label: 'Status' },
] as const;
export type InvoiceColumn = (typeof INVOICE_COLUMNS)[number]['key'];
export const DEFAULT_INVOICE_COLUMNS: InvoiceColumn[] = ['nr', 'kind', 'customer', 'company', 'period', 'due', 'total', 'balance', 'state'];

/**
 * Fakturalista. Kolumner för kund och bolag kan döljas där de är givna.
 * Med `columns` väljs exakt vilka kolumner som visas (fakturasidans kolumnval).
 */
export function InvoiceTable({
  rows,
  showCustomer = true,
  showCompany = false,
  columns,
  pageSize,
  empty = 'Inga fakturor.',
  onPay,
}: {
  rows: InvoiceRow[];
  showCustomer?: boolean;
  showCompany?: boolean;
  columns?: InvoiceColumn[];
  pageSize?: number;
  empty?: string;
  /** Visar en knapp för att registrera betalning på obetalda rader. Returnerar false för rader användaren inte får betala. */
  onPay?: { canPay: (row: InvoiceRow) => boolean; pay: (row: InvoiceRow) => void };
}) {
  const router = useRouter();
  const wanted = new Set<InvoiceColumn>(columns ?? DEFAULT_INVOICE_COLUMNS.filter((c) => (c !== 'customer' || showCustomer) && (c !== 'company' || showCompany)));
  if (!showCompany) wanted.delete('company');
  const cols = INVOICE_COLUMNS.filter((c) => wanted.has(c.key));
  const credit = (r: InvoiceRow) => r.kind === 'credit_note';
  const cell = (key: InvoiceColumn, r: InvoiceRow) => {
    switch (key) {
      case 'nr':
        return (
          <Td key={key} className="font-medium tabular">
            <Link href={`/fakturor/${r.id}`}>{r.invoiceNr ?? 'Utkast'}</Link>
          </Td>
        );
      case 'kind':
        return (
          <Td key={key} className="text-ink-2">
            {INVOICE_KIND_LABEL[r.kind]}
          </Td>
        );
      case 'customer':
        return (
          <Td key={key}>
            <div className="max-w-56 truncate">{r.customerName}</div>
            {r.objects && <div className="max-w-56 truncate text-[12px] text-ink-3">{r.objects}</div>}
          </Td>
        );
      case 'company':
        return (
          <Td key={key} className="text-ink-2">
            {r.companyName}
          </Td>
        );
      case 'property':
        return (
          <Td key={key} className="text-ink-2">
            <div className="max-w-48 truncate">{r.properties || '–'}</div>
          </Td>
        );
      case 'invoiceDate':
        return (
          <Td key={key} className="tabular text-ink-2">
            {r.invoiceDate}
          </Td>
        );
      case 'period':
        return (
          <Td key={key} className="text-ink-2" sortValue={r.periodFrom ?? r.invoiceDate}>
            {fmtPeriod(r.periodFrom, r.periodTo) || r.invoiceDate}
          </Td>
        );
      case 'due':
        return (
          <Td key={key} className="tabular text-ink-2">
            {credit(r) ? '–' : r.dueDate}
          </Td>
        );
      case 'net':
        return (
          <Td key={key} className="tabular">
            {fmtOre(r.netOre, true)}
          </Td>
        );
      case 'vat':
        return (
          <Td key={key} className="tabular">
            {fmtOre(r.vatOre, true)}
          </Td>
        );
      case 'total':
        return (
          <Td key={key} className="tabular">
            {fmtOre(r.totalOre, true)}
          </Td>
        );
      case 'balance':
        return (
          <Td key={key} className="tabular">
            {credit(r) || r.status === 'draft' ? '–' : fmtOre(r.balanceOre, true)}
          </Td>
        );
      case 'delivery':
        return (
          <Td key={key} className="text-ink-2">
            {DELIVERY_LABEL[r.deliveryMethod] ?? r.deliveryMethod}
          </Td>
        );
      case 'deliveryStatus': {
        const d = r.deliveryStatus ? DELIVERY_STATUS[r.deliveryStatus] : null;
        return <Td key={key}>{d ? <Badge tone={d.tone}>{d.label}</Badge> : <span className="text-ink-3">–</span>}</Td>;
      }
      case 'autogiro':
        return (
          <Td key={key} className="text-ink-2">
            {r.autogiro ? 'Ja' : 'Nej'}
          </Td>
        );
      case 'state':
        return (
          <Td key={key}>
            <InvoiceStateBadge state={r.state} />
          </Td>
        );
    }
  };
  return (
    <Table
      head={[...cols.map((c) => c.label), ...(onPay ? [''] : [])]}
      empty={empty}
      pageSize={pageSize}
      sortKey={columns ? 'fakturor|lista' : undefined}
      scrollX={!!columns}
    >
      {rows.map((r) => (
        <tr key={r.id} className="cursor-pointer hover:bg-subtle/60" onClick={() => router.push(`/fakturor/${r.id}`)}>
          {cols.map((c) => cell(c.key, r))}
          {onPay && (
            <Td className="w-px text-right">
              {isPayable(r) && onPay.canPay(r) && (
                <Button
                  size="sm"
                  variant="secondary"
                  title="Registrera betalning utan att öppna fakturan"
                  aria-label={`Registrera betalning på faktura ${r.invoiceNr}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    onPay.pay(r);
                  }}
                >
                  + Betalning
                </Button>
              )}
            </Td>
          )}
        </tr>
      ))}
    </Table>
  );
}

/** Utfärdade fakturor (inte krediteringar) med något kvar att betala. */
export function isPayable(r: InvoiceRow) {
  return r.status === 'issued' && r.kind !== 'credit_note' && r.balanceOre > 0;
}
