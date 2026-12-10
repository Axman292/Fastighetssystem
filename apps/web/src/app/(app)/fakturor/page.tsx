'use client';

import Link from 'next/link';
import { useEffect, useMemo, useRef, useState } from 'react';
import { InvoicePaymentDialog } from '@/components/invoice-payment-dialog';
import { DEFAULT_INVOICE_COLUMNS, INVOICE_COLUMNS, InvoiceColumn, InvoiceRow, InvoiceTable } from '@/components/invoice-table';
import { Button, Field, Input, PageHeader, Select, Stat, Tabs, cx } from '@/components/ui';
import { api } from '@/lib/api';
import { fmtOre } from '@/lib/format';
import { useSession } from '@/lib/session';
import { useStoredState, useUrlFilters } from '@/lib/url-filters';

interface Summary {
  openOre: number;
  openCount: number;
  overdueOre: number;
  overdueCount: number;
  billedThisMonthOre: number;
  invoicedThisMonthNetOre: number;
  draftCount: number;
}

interface PropertyOption {
  id: string;
  companyId: string;
  name: string;
  designation: string;
}

const TABS = ['all', 'open', 'overdue', 'paid', 'draft', 'credit_note'] as const;
type Tab = (typeof TABS)[number];

/** Allt som kan filtreras. Sparas i adressen med samma namn. */
const DEFAULTS = {
  tab: 'all',
  q: '',
  companyId: '',
  invoiceNr: '',
  customer: '',
  periodFrom: '',
  periodTo: '',
  dateFrom: '',
  dateTo: '',
  dueFrom: '',
  dueTo: '',
  propertyId: '',
  deliveryMethod: '',
  deliveryStatus: '',
  autogiro: '',
  vat: '',
  kind: '',
};
type Filters = typeof DEFAULTS;
/** Filter i panelen (fliken och sökrutan räknas inte). */
const PANEL_KEYS = (Object.keys(DEFAULTS) as (keyof Filters)[]).filter((k) => k !== 'tab' && k !== 'q');

const LIMIT = 5000;
const PAGE_SIZES = [20, 50, 100];

const MONTHS = ['januari', 'februari', 'mars', 'april', 'maj', 'juni', 'juli', 'augusti', 'september', 'oktober', 'november', 'december'];
const ym = (y: number, m: number) => {
  const d = new Date(Date.UTC(y, m, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
};
const monthLabel = (v: string) => {
  const [y, m] = v.split('-').map(Number);
  const name = MONTHS[m - 1] ?? '';
  return `${name.charAt(0).toUpperCase()}${name.slice(1)} ${y}`;
};

/** Månader att välja bland: ett år framåt och tre år bakåt, nyast först. */
function monthOptions(now: Date, selected: string[]) {
  const y = now.getFullYear();
  const m = now.getMonth();
  const list: string[] = [];
  for (let i = 12; i >= -36; i--) list.push(ym(y, m + i));
  for (const s of selected) if (s && !list.includes(s)) list.push(s);
  return list.sort().reverse();
}

export default function InvoicesPage() {
  const { me, active, can, version } = useSession();
  const { filters, set, setFilters, reset, ready } = useUrlFilters(DEFAULTS);
  const tab = ((TABS as readonly string[]).includes(filters.tab) ? filters.tab : 'all') as Tab;
  const [rows, setRows] = useState<InvoiceRow[] | null>(null);
  const [summary, setSummary] = useState<Summary | null>(null);
  const [properties, setProperties] = useState<PropertyOption[]>([]);
  const [paying, setPaying] = useState<InvoiceRow | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [refresh, setRefresh] = useState(0);
  const [open, setOpen] = useStoredState('fakturor-filter-oppna', false);
  const [columns, setColumns] = useStoredState<InvoiceColumn[]>('fakturor-kolumner', DEFAULT_INVOICE_COLUMNS);
  const [pageSize, setPageSize] = useStoredState('fakturor-sidlangd', 50);

  const activeCount = PANEL_KEYS.filter((k) => filters[k]).length;
  const showCompanyFilter = !active && (me?.companies.length ?? 0) > 1;

  // Öppna panelen när någon kommer till sidan med filter i adressen.
  useEffect(() => {
    if (ready && activeCount > 0) setOpen(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready]);

  useEffect(() => {
    api<Summary>('/invoices/summary').then(setSummary);
  }, [version, refresh]);

  useEffect(() => {
    api<PropertyOption[]>('/properties')
      .then(setProperties)
      .catch(() => setProperties([]));
  }, [version]);

  useEffect(() => {
    if (!ready) return;
    const p = new URLSearchParams({ limit: String(LIMIT) });
    if (tab === 'credit_note') p.set('kind', 'credit_note');
    else if (tab !== 'all') p.set('state', tab);
    for (const k of PANEL_KEYS) {
      const v = filters[k].trim();
      if (!v) continue;
      if (k === 'companyId' && !showCompanyFilter) continue;
      if (k === 'kind' && tab === 'credit_note') continue;
      p.set(k, v);
    }
    if (filters.q.trim()) p.set('q', filters.q.trim());
    const typing = filters.q || filters.invoiceNr || filters.customer;
    const t = setTimeout(() => api<InvoiceRow[]>(`/invoices?${p}`).then(setRows), typing ? 250 : 0);
    return () => clearTimeout(t);
  }, [filters, tab, ready, showCompanyFilter, version, refresh]);

  const months = useMemo(() => monthOptions(new Date(), [filters.periodFrom, filters.periodTo]), [filters.periodFrom, filters.periodTo]);
  const propertyChoices = properties.filter((p) => !filters.companyId || p.companyId === filters.companyId);

  const totals = useMemo(() => {
    const list = rows ?? [];
    const sum = (f: (r: InvoiceRow) => number) => list.reduce((s, r) => s + f(r), 0);
    return {
      count: list.length,
      total: sum((r) => (r.status === 'draft' ? 0 : r.totalOre)),
      balance: sum((r) => (r.kind === 'credit_note' || r.status === 'draft' ? 0 : r.balanceOre)),
    };
  }, [rows]);

  /** Snabbval för period: sätter från- och tillmånad. */
  const setPeriod = (from: string, to: string) => setFilters((f) => ({ ...f, periodFrom: from, periodTo: to }));
  const now = new Date();
  const thisMonth = ym(now.getFullYear(), now.getMonth());
  const presets = [
    { label: 'Denna månad', from: thisMonth, to: thisMonth },
    {
      label: 'Förra månaden',
      from: ym(now.getFullYear(), now.getMonth() - 1),
      to: ym(now.getFullYear(), now.getMonth() - 1),
    },
    {
      label: 'Senaste 3 mån',
      from: ym(now.getFullYear(), now.getMonth() - 2),
      to: thisMonth,
    },
    {
      label: 'I år',
      from: ym(now.getFullYear(), 0),
      to: ym(now.getFullYear(), 11),
    },
    {
      label: 'Förra året',
      from: ym(now.getFullYear() - 1, 0),
      to: ym(now.getFullYear() - 1, 11),
    },
  ];

  return (
    <>
      <PageHeader
        title="Fakturor"
        description={active ? `Hyresavier, fakturor och krediteringar i ${active.companyName}.` : 'Hyresavier, fakturor och krediteringar i hela koncernen.'}
        actions={
          <>
            {active && can('company.write') && (
              <Link href={`/bolag/${active.companyId}/utseende`}>
                <Button variant="ghost">Fakturans utseende</Button>
              </Link>
            )}
            <Link href="/avisering">
              <Button variant="secondary">Avisering</Button>
            </Link>
            {can('invoice.write') && (
              <Link href="/fakturor/ny">
                <Button>Ny faktura</Button>
              </Link>
            )}
          </>
        }
      />
      <div className="mb-6 grid grid-cols-2 lg:grid-cols-4 gap-3">
        <Stat label="Obetalt" value={summary ? fmtOre(summary.openOre) : '–'} sub={summary ? `${summary.openCount} fakturor` : undefined} />
        <Stat
          label="Förfallet"
          value={summary ? fmtOre(summary.overdueOre) : '–'}
          sub={summary ? `${summary.overdueCount} fakturor efter förfallodagen` : undefined}
        />
        <Stat label="Aviserad hyra denna månad" value={summary ? fmtOre(summary.billedThisMonthOre) : '–'} sub="inkl. moms" />
        <Stat label="Utkast" value={summary ? summary.draftCount : '–'} sub="manuella fakturor som inte utfärdats" />
      </div>
      <Tabs
        tabs={[
          { key: 'all', label: 'Alla' },
          { key: 'open', label: 'Obetalda' },
          { key: 'overdue', label: 'Förfallna' },
          { key: 'paid', label: 'Betalda' },
          { key: 'draft', label: 'Utkast' },
          { key: 'credit_note', label: 'Krediteringar' },
        ]}
        value={tab}
        onChange={(t) => set('tab', t)}
      />

      <div className="mb-3 flex flex-wrap items-center gap-2">
        <Input className="max-w-xs" placeholder="Sök kund, fakturanummer, OCR eller avtal" value={filters.q} onChange={(e) => set('q', e.target.value)} />
        <Button variant="ghost" onClick={() => setOpen(!open)} aria-expanded={open} aria-controls="faktura-filter">
          <Chevron open={open} />
          {open ? 'Dölj filter' : 'Visa filter'}
          {activeCount > 0 && <span className="rounded-full bg-accent-soft px-1.5 py-px text-[11px] tabular text-accent">{activeCount}</span>}
        </Button>
        {(activeCount > 0 || filters.q) && (
          <Button variant="ghost" onClick={() => reset({ tab: filters.tab })}>
            Rensa filter
          </Button>
        )}
      </div>

      {open && (
        <div id="faktura-filter" className="mb-4 rounded-lg bg-surface p-4 shadow-card">
          <div className="grid grid-cols-2 gap-x-4 gap-y-3 md:grid-cols-3 xl:grid-cols-5">
            {showCompanyFilter && (
              <Field label="Bolag">
                <Select
                  value={filters.companyId}
                  onChange={(e) =>
                    setFilters((f) => ({
                      ...f,
                      companyId: e.target.value,
                      propertyId: '',
                    }))
                  }
                >
                  <option value="">Alla bolag</option>
                  {me?.companies.map((c) => (
                    <option key={c.companyId} value={c.companyId}>
                      {c.companyName}
                    </option>
                  ))}
                </Select>
              </Field>
            )}
            <Field label="Fakturanummer">
              <Input inputMode="numeric" placeholder="Nummer eller OCR" value={filters.invoiceNr} onChange={(e) => set('invoiceNr', e.target.value)} />
            </Field>
            <Field label="Hyresgäst">
              <Input placeholder="Namn eller kundnummer" value={filters.customer} onChange={(e) => set('customer', e.target.value)} />
            </Field>
            <Field label="Period fr.o.m.">
              <Select value={filters.periodFrom} onChange={(e) => set('periodFrom', e.target.value)}>
                <option value="">Alla</option>
                {months.map((m) => (
                  <option key={m} value={m}>
                    {monthLabel(m)}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Period t.o.m.">
              <Select value={filters.periodTo} onChange={(e) => set('periodTo', e.target.value)}>
                <option value="">Alla</option>
                {months.map((m) => (
                  <option key={m} value={m}>
                    {monthLabel(m)}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Fastighet">
              <Select value={filters.propertyId} onChange={(e) => set('propertyId', e.target.value)}>
                <option value="">Alla fastigheter</option>
                {propertyChoices.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Fakturadatum fr.o.m.">
              <Input type="date" value={filters.dateFrom} onChange={(e) => set('dateFrom', e.target.value)} />
            </Field>
            <Field label="Fakturadatum t.o.m.">
              <Input type="date" value={filters.dateTo} onChange={(e) => set('dateTo', e.target.value)} />
            </Field>
            <Field label="Förfaller fr.o.m.">
              <Input type="date" value={filters.dueFrom} onChange={(e) => set('dueFrom', e.target.value)} />
            </Field>
            <Field label="Förfaller t.o.m.">
              <Input type="date" value={filters.dueTo} onChange={(e) => set('dueTo', e.target.value)} />
            </Field>
            <Field label="Typ av faktura">
              <Select
                value={tab === 'credit_note' ? 'credit_note' : filters.kind}
                disabled={tab === 'credit_note'}
                onChange={(e) => set('kind', e.target.value)}
              >
                <option value="">Alla typer</option>
                <option value="rent_notice">Hyresavi</option>
                <option value="invoice">Faktura</option>
                <option value="credit_note">Kreditfaktura</option>
              </Select>
            </Field>
            <Field label="Leveranssätt">
              <Select value={filters.deliveryMethod} onChange={(e) => set('deliveryMethod', e.target.value)}>
                <option value="">Alla</option>
                <option value="email">E-post</option>
                <option value="post">Brev</option>
                <option value="e_invoice">E-faktura (Peppol)</option>
              </Select>
            </Field>
            <Field label="Leveransstatus">
              <Select value={filters.deliveryStatus} onChange={(e) => set('deliveryStatus', e.target.value)}>
                <option value="">Alla</option>
                <option value="sent">Skickad</option>
                <option value="queued">Väntar på att skickas</option>
                <option value="failed">Misslyckades</option>
                <option value="test">Testläge</option>
                <option value="none">Aldrig skickad</option>
              </Select>
            </Field>
            <Field label="Autogiro">
              <Select value={filters.autogiro} onChange={(e) => set('autogiro', e.target.value)}>
                <option value="">Alla</option>
                <option value="yes">Dras via Autogiro</option>
                <option value="no">Inte Autogiro</option>
              </Select>
            </Field>
            <Field label="Moms">
              <Select value={filters.vat} onChange={(e) => set('vat', e.target.value)}>
                <option value="">Alla</option>
                <option value="yes">Med moms</option>
                <option value="no">Utan moms</option>
              </Select>
            </Field>
          </div>
          <div className="mt-4 flex flex-wrap items-center gap-1.5 border-t border-line pt-3 text-[12.5px]">
            <span className="mr-1 text-ink-3">Snabbval period:</span>
            {presets.map((p) => {
              const on = filters.periodFrom === p.from && filters.periodTo === p.to;
              return (
                <button
                  key={p.label}
                  type="button"
                  onClick={() => (on ? setPeriod('', '') : setPeriod(p.from, p.to))}
                  className={cx(
                    'h-7 rounded-full px-2.5 font-medium transition-colors focus-visible:outline-2 focus-visible:outline-accent',
                    on ? 'bg-accent-soft text-accent' : 'bg-subtle text-ink-2 hover:text-ink',
                  )}
                >
                  {p.label}
                </button>
              );
            })}
          </div>
        </div>
      )}

      <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-[12.5px] text-ink-3">
        <div className="tabular">
          {rows ? (
            <>
              <span className="font-medium text-ink-2">
                {rows.length >= LIMIT ? `De ${LIMIT.toLocaleString('sv-SE')} senaste fakturorna visas` : `${totals.count} fakturor`}
              </span>
              {totals.count > 0 && (
                <>
                  {' · '}Belopp {fmtOre(totals.total)} · Kvar att betala {fmtOre(totals.balance)}
                  {rows.length >= LIMIT && ' för dessa'}
                </>
              )}
              {/* Summorna gäller bara de visade raderna. Korten ovanför räknar på alla fakturor. */}
              {rows.length >= LIMIT && <> · Filtrera för att se äldre</>}
            </>
          ) : (
            'Laddar…'
          )}
        </div>
        <div className="flex items-center gap-3">
          <ColumnPicker columns={columns} onChange={setColumns} showCompany={!active} />
          <div className="flex items-center gap-1">
            <span className="mr-1">Per sida</span>
            {PAGE_SIZES.map((n) => (
              <button
                key={n}
                type="button"
                onClick={() => setPageSize(n)}
                aria-pressed={pageSize === n}
                className={cx(
                  'h-6 min-w-8 rounded-md px-1.5 tabular font-medium transition-colors focus-visible:outline-2 focus-visible:outline-accent',
                  pageSize === n ? 'bg-accent-soft text-accent' : 'text-ink-3 hover:bg-subtle hover:text-ink',
                )}
              >
                {n}
              </button>
            ))}
          </div>
        </div>
      </div>

      {notice && <div className="mb-3 rounded-md bg-accent-soft px-3 py-2 text-[13px] text-accent">{notice}</div>}
      <InvoiceTable
        rows={rows ?? []}
        showCompany={!active}
        columns={columns}
        pageSize={pageSize}
        empty={rows ? (activeCount > 0 || filters.q ? 'Inga fakturor matchar filtren.' : 'Inga fakturor.') : 'Laddar…'}
        onPay={{
          canPay: (r) => can('payment.write', r.companyId),
          pay: (r) => {
            setNotice(null);
            setPaying(r);
          },
        }}
      />
      <InvoicePaymentDialog
        invoice={paying}
        onClose={() => setPaying(null)}
        onDone={(msg) => {
          setPaying(null);
          setNotice(msg);
          setRefresh((n) => n + 1);
        }}
      />
    </>
  );
}

function Chevron({ open }: { open: boolean }) {
  return (
    <svg
      width="12"
      height="12"
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
      className={cx('transition-transform', open && 'rotate-180')}
    >
      <path d="m5 8 5 5 5-5" />
    </svg>
  );
}

/** Välj vilka kolumner som visas. Valet sparas i webbläsaren. */
function ColumnPicker({ columns, onChange, showCompany }: { columns: InvoiceColumn[]; onChange: (c: InvoiceColumn[]) => void; showCompany: boolean }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', esc);
    return () => {
      document.removeEventListener('mousedown', close);
      document.removeEventListener('keydown', esc);
    };
  }, [open]);
  const choices = INVOICE_COLUMNS.filter((c) => showCompany || c.key !== 'company');
  const toggle = (key: InvoiceColumn) => {
    const next = columns.includes(key) ? columns.filter((c) => c !== key) : [...columns, key];
    if (next.length > 0) onChange(next);
  };
  return (
    <div ref={ref} className="relative">
      <Button size="sm" variant="ghost" onClick={() => setOpen(!open)} aria-expanded={open}>
        <svg width="13" height="13" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden>
          <rect x="3" y="4" width="14" height="12" rx="1.5" />
          <path d="M8 4v12M13 4v12" />
        </svg>
        Välj kolumner
      </Button>
      {open && (
        <div className="absolute right-0 top-full z-20 mt-1 w-56 rounded-lg bg-surface p-1.5 shadow-card ring-1 ring-line">
          {choices.map((c) => (
            <label key={c.key} className="flex h-8 cursor-pointer items-center gap-2 rounded-md px-2 text-[13px] text-ink hover:bg-subtle">
              <input type="checkbox" className="accent-[var(--color-accent)]" checked={columns.includes(c.key)} onChange={() => toggle(c.key)} />
              {c.label}
            </label>
          ))}
          <div className="mt-1 border-t border-line pt-1">
            <button
              type="button"
              className="h-8 w-full rounded-md px-2 text-left text-[13px] text-ink-2 hover:bg-subtle hover:text-ink"
              onClick={() => onChange(DEFAULT_INVOICE_COLUMNS)}
            >
              Återställ standard
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
