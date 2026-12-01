'use client';

import { useState } from 'react';
import { fmtOre, fmtPeriod, INVOICE_KIND_LABEL } from '@/lib/format';
import { fmtDay, PORTAL_INVOICE_STATE, PortalCompany, PortalInvoice } from '@/lib/portal';
import { Badge, Card, cx } from './ui';

/** Kopierar ett värde (OCR, bankgiro) med en tryckning. Viktigt på mobilen. */
export function CopyValue({ label, value }: { label: string; value: string }) {
  const [copied, setCopied] = useState(false);
  async function copy() {
    try {
      await navigator.clipboard.writeText(value.replace(/\s/g, ''));
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      /* kopiering stöds inte, värdet syns ändå */
    }
  }
  return (
    <div className="flex items-center justify-between gap-3 py-2">
      <div className="min-w-0">
        <div className="text-[12px] text-ink-3">{label}</div>
        <div className="font-mono text-[15px] font-medium tabular tracking-wide [overflow-wrap:anywhere]">{value}</div>
      </div>
      <button
        type="button"
        onClick={copy}
        className="h-8 shrink-0 rounded-md px-2.5 text-[12.5px] font-medium text-accent ring-1 ring-inset ring-line transition-colors hover:bg-accent-soft"
        aria-label={`Kopiera ${label.toLowerCase()}`}
      >
        {copied ? 'Kopierat' : 'Kopiera'}
      </button>
    </div>
  );
}

/** En avi med det som behövs för att betala: belopp, förfallodag, bankgiro och OCR. */
export function InvoiceCard({ inv, company, highlight }: { inv: PortalInvoice; company: PortalCompany; highlight?: boolean }) {
  const st = PORTAL_INVOICE_STATE[inv.state] ?? { label: inv.state, tone: 'neutral' as const };
  const open = ['unpaid', 'overdue', 'partially_paid'].includes(inv.state);
  const period = fmtPeriod(inv.periodFrom, inv.periodTo);
  return (
    <Card className={cx('p-4 sm:p-5', highlight && 'ring-2 ring-accent/30')}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="text-[13px] text-ink-3">
            {INVOICE_KIND_LABEL[inv.kind] ?? 'Faktura'} {inv.invoiceNr}
            {inv.objects ? ` · ${inv.objects}` : ''}
          </div>
          <div className="mt-0.5 text-[15px] font-medium first-letter:uppercase">{period || `Fakturadatum ${fmtDay(inv.invoiceDate)}`}</div>
        </div>
        <Badge tone={st.tone}>{st.label}</Badge>
      </div>
      <div className="mt-3 flex flex-wrap items-end justify-between gap-x-6 gap-y-1">
        <div>
          <div className="text-[12px] text-ink-3">{open ? 'Att betala' : 'Belopp'}</div>
          <div className="text-[24px] font-semibold leading-tight tabular tracking-[-0.02em]">{fmtOre(open ? inv.balanceOre : inv.totalOre, true)}</div>
        </div>
        <div className="text-right">
          <div className="text-[12px] text-ink-3">{inv.autogiro ? 'Dras via autogiro' : 'Förfallodag'}</div>
          <div className={cx('text-[14px] font-medium', inv.state === 'overdue' && 'text-bad')}>{fmtDay(inv.dueDate)}</div>
        </div>
      </div>
      {open && !inv.autogiro && inv.ocr && (
        <div className="mt-3 divide-y divide-line border-t border-line">
          {company.bankgiro ? <CopyValue label="Bankgiro" value={company.bankgiro} /> : company.plusgiro ? <CopyValue label="Plusgiro" value={company.plusgiro} /> : null}
          <CopyValue label="OCR-nummer" value={inv.ocr} />
        </div>
      )}
      {open && inv.autogiro && <p className="mt-3 text-[12.5px] text-ink-2">Beloppet dras automatiskt från ditt konto. Du ska inte betala själv.</p>}
      {inv.state === 'partially_paid' && <p className="mt-2 text-[12.5px] text-ink-3">Du har betalat {fmtOre(inv.paidOre, true)} av {fmtOre(inv.totalOre, true)}.</p>}
      <a
        href={`/api/portal/invoices/${inv.id}/pdf`}
        target="_blank"
        rel="noopener"
        className="mt-3 inline-flex h-9 items-center gap-1.5 rounded-md px-1 text-[13px] font-medium text-accent hover:underline"
      >
        <svg width="15" height="15" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
          <path d="M10 3v10M6 9.5 10 13.5l4-4M4 16.5h12" />
        </svg>
        Ladda ner PDF
      </a>
    </Card>
  );
}

export function Section({ title, action, children }: { title: string; action?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section className="mt-7">
      <div className="mb-2.5 flex items-center justify-between gap-2">
        <h2 className="text-[14px] font-semibold">{title}</h2>
        {action}
      </div>
      {children}
    </section>
  );
}

export function Empty({ children }: { children: React.ReactNode }) {
  return <Card className="px-5 py-8 text-center text-[13.5px] text-ink-3">{children}</Card>;
}
