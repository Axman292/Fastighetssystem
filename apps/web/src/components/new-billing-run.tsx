'use client';

import Link from 'next/link';
import { FormEvent, ReactNode, useEffect, useMemo, useState } from 'react';
import { Button, Dialog, ErrorNote, Field, Input, Select, cx } from '@/components/ui';
import { api, ApiError, errorsOutside } from '@/lib/api';
import { MONTH_LABEL, fmtPeriod } from '@/lib/format';
import { useSession } from '@/lib/session';

type PeriodKind = 'month' | 'quarter' | 'half_year' | 'year' | 'custom';
type DueMode = 'contract' | 'date' | 'terms';

const KINDS: { key: PeriodKind; label: string }[] = [
  { key: 'month', label: 'Månad' },
  { key: 'quarter', label: 'Kvartal' },
  { key: 'half_year', label: 'Halvår' },
  { key: 'year', label: 'År' },
  { key: 'custom', label: 'Egen period' },
];

interface PropertyOption {
  id: string;
  companyId: string;
  name: string;
  designation: string;
}
interface CustomerOption {
  id: string;
  companyId: string;
  name: string;
  customerNr: number;
  active: boolean;
  activeContracts: number;
}
interface ObjectOption {
  id: string;
  companyId: string;
  propertyId: string;
  propertyName: string;
  objectNr: string;
  tenantName: string | null;
  active: boolean;
}

interface Outcome {
  companyName: string;
  runId?: string;
  status?: string;
  invoiceCount?: number;
  autoResult?: string | null;
  error?: string;
}

const pad = (n: number) => String(n).padStart(2, '0');
const ym = (y: number, m: number) => `${y}-${pad(m)}`;
const lastDay = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);

/** Månaderna som en period omfattar, som ÅÅÅÅ-MM. */
function periodMonths(kind: PeriodKind, start: string, end: string): string[] {
  if (!start) return [];
  const [y, m] = start.split('-').map(Number);
  const len = { month: 1, quarter: 3, half_year: 6, year: 12 } as const;
  let first = m;
  let count = 1;
  if (kind === 'custom') {
    if (!end) return [];
    const [ey, em] = end.split('-').map(Number);
    count = (ey - y) * 12 + (em - m) + 1;
    if (count < 1) return [];
  } else {
    count = len[kind];
    first = Math.floor((m - 1) / count) * count + 1;
  }
  const out: string[] = [];
  for (let i = 0; i < count; i++) {
    const t = y * 12 + first - 1 + i;
    out.push(ym(Math.floor(t / 12), (t % 12) + 1));
  }
  return out;
}

function monthsText(months: string[]): string {
  const names = months.map((m) => `${MONTH_LABEL[Number(m.slice(5)) - 1]}${months.some((x) => x.slice(0, 4) !== m.slice(0, 4)) ? ` ${m.slice(0, 4)}` : ''}`);
  const sameYear = months.every((x) => x.slice(0, 4) === months[0].slice(0, 4));
  const list = names.length > 1 ? `${names.slice(0, -1).join(', ')} och ${names[names.length - 1]}` : names[0];
  const text = sameYear ? `${list} ${months[0].slice(0, 4)}` : list;
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/**
 * Ny aviseringskörning: period (månad, kvartal, halvår, år eller egen), en avi
 * per månad eller en samlad faktura, urval av bolag, fastigheter, hyresgäster
 * och objekt, datum och villkor, och om avierna ska skickas direkt.
 */
export function NewBillingRunDialog({ open, onClose, onCreated }: { open: boolean; onClose: () => void; onCreated: (runId: string | null) => void }) {
  const { me, active, can, version } = useSession();
  const companies = me.companies.filter((c) => can('billing.run', c.companyId));
  const [companyIds, setCompanyIds] = useState<string[]>([]);
  const [kind, setKind] = useState<PeriodKind>('month');
  const [start, setStart] = useState('');
  const [end, setEnd] = useState('');
  const [mode, setMode] = useState<'separate' | 'combined'>('separate');
  const [invoiceDate, setInvoiceDate] = useState('');
  const [dueMode, setDueMode] = useState<DueMode>('contract');
  const [dueDate, setDueDate] = useState('');
  const [termsDays, setTermsDays] = useState('30');
  const [autoSend, setAutoSend] = useState(false);
  const [properties, setProperties] = useState<PropertyOption[]>([]);
  const [customers, setCustomers] = useState<CustomerOption[]>([]);
  const [objects, setObjects] = useState<ObjectOption[]>([]);
  const [propertyIds, setPropertyIds] = useState<string[]>([]);
  const [customerIds, setCustomerIds] = useState<string[]>([]);
  const [objectIds, setObjectIds] = useState<string[]>([]);
  const [error, setError] = useState<ApiError | null>(null);
  const [busy, setBusy] = useState(false);
  const [outcomes, setOutcomes] = useState<Outcome[] | null>(null);

  useEffect(() => {
    if (!open) return;
    setError(null);
    setOutcomes(null);
    setCompanyIds(active ? [active.companyId] : companies.map((c) => c.companyId));
    api<{ periodMonth: string; invoiceDate: string }>('/billing-runs/suggestion').then((s) => {
      setStart(s.periodMonth);
      setEnd(s.periodMonth);
      setInvoiceDate(s.invoiceDate);
    });
    // Listorna hämtas för alla bolag användaren har; urvalet filtreras på valda bolag
    const all = companies.map((c) => c.companyId);
    Promise.all(all.map((companyId) => api<PropertyOption[]>('/properties', { companyId }))).then((r) => setProperties(dedupe(r.flat())));
    Promise.all(all.map((companyId) => api<CustomerOption[]>('/customers', { companyId }))).then((r) =>
      setCustomers(dedupe(r.flat()).filter((c) => c.active && c.activeContracts > 0)),
    );
    Promise.all(all.map((companyId) => api<ObjectOption[]>('/objects', { companyId }))).then((r) => setObjects(dedupe(r.flat()).filter((o) => o.active)));
    setPropertyIds([]);
    setCustomerIds([]);
    setObjectIds([]);
    setKind('month');
    setMode('separate');
    setDueMode('contract');
    setDueDate('');
    setAutoSend(false);
  }, [open, version]);

  const inCompanies = <T extends { companyId: string }>(rows: T[]) => rows.filter((r) => companyIds.includes(r.companyId));
  const months = useMemo(() => periodMonths(kind, start, end), [kind, start, end]);
  const tooLong = months.length > 24;

  const startOptions = useMemo(() => {
    const now = new Date();
    const y0 = now.getUTCFullYear();
    const out: { value: string; label: string }[] = [];
    if (kind === 'month' || kind === 'custom') {
      for (let i = -12; i <= 18; i++) {
        const t = y0 * 12 + now.getUTCMonth() + i;
        const v = ym(Math.floor(t / 12), (t % 12) + 1);
        out.push({ value: v, label: `${MONTH_LABEL[(t % 12)]} ${Math.floor(t / 12)}` });
      }
    } else {
      for (let y = y0 - 1; y <= y0 + 2; y++) {
        if (kind === 'quarter') for (let q = 1; q <= 4; q++) out.push({ value: ym(y, q * 3 - 2), label: `Q${q} ${y} (${MONTH_LABEL[q * 3 - 3]}–${MONTH_LABEL[q * 3 - 1]})` });
        if (kind === 'half_year') for (let h = 1; h <= 2; h++) out.push({ value: ym(y, h === 1 ? 1 : 7), label: `Halvår ${h} ${y} (${h === 1 ? 'januari–juni' : 'juli–december'})` });
        if (kind === 'year') out.push({ value: ym(y, 1), label: `Helår ${y}` });
      }
    }
    return out;
  }, [kind]);

  // Startvärdet följer med när periodtyp byts: Q1 för januari–mars osv.
  const startValue = kind === 'month' || kind === 'custom' ? start : months[0] ?? start;

  const selectedCount = (ids: string[], rows: { id: string; companyId: string }[]) => inCompanies(rows).filter((r) => ids.includes(r.id)).length;

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!companyIds.length) return;
    setBusy(true);
    setError(null);
    const results: Outcome[] = [];
    for (const companyId of companyIds) {
      const companyName = companies.find((c) => c.companyId === companyId)?.companyName ?? '';
      const pick = (ids: string[], rows: { id: string; companyId: string }[]) => {
        if (!ids.length) return { ids: null, skip: false };
        const own = rows.filter((r) => r.companyId === companyId && ids.includes(r.id)).map((r) => r.id);
        return { ids: own.length ? own : null, skip: !own.length };
      };
      const p = pick(propertyIds, properties);
      const c = pick(customerIds, customers);
      const o = pick(objectIds, objects);
      // Har man valt fastigheter, hyresgäster eller objekt i andra bolag hoppas det här bolaget över
      if (p.skip || c.skip || o.skip) continue;
      try {
        const run = await api<{ id: string; status: string; invoiceCount: number; autoResult: string | null }>('/billing-runs', {
          method: 'POST',
          companyId,
          body: {
            periodKind: kind,
            periodMonth: startValue,
            periodEndMonth: kind === 'custom' ? end : null,
            invoiceMode: kind === 'month' ? 'separate' : mode,
            invoiceDate,
            dueDate: dueMode === 'date' ? dueDate || null : null,
            paymentTermsDays: dueMode === 'terms' ? Number(termsDays) : null,
            propertyIds: p.ids,
            customerIds: c.ids,
            objectIds: o.ids,
            autoSend,
          },
        });
        results.push({ companyName, runId: run.id, status: run.status, invoiceCount: run.invoiceCount, autoResult: run.autoResult });
      } catch (err) {
        const ae = err as ApiError;
        if (companyIds.length === 1) {
          setError(ae);
          setBusy(false);
          return;
        }
        results.push({ companyName, error: ae.fields.length ? ae.fields.map((f) => f.message).join(', ') : ae.message });
      }
    }
    setBusy(false);
    if (results.length === 1 && results[0].runId && results[0].status === 'draft') {
      onCreated(results[0].runId);
      return;
    }
    setOutcomes(results);
    onCreated(null);
  }

  const fe = (p: string) => error?.fields.find((f) => f.path === p)?.message;

  if (outcomes) {
    return (
      <Dialog open={open} onClose={onClose} title="Aviseringskörningar" wide>
        <div className="space-y-3 text-[13px]">
          {!outcomes.length && <p className="text-ink-2">Inget bolag hade något i urvalet.</p>}
          {outcomes.map((r) => (
            <div key={r.companyName} className="flex items-start gap-3 rounded-md border border-line px-3 py-2.5">
              <div className="min-w-0 flex-1">
                <div className="font-medium">{r.companyName}</div>
                <div className={cx('mt-0.5', r.error ? 'text-bad' : 'text-ink-2')}>
                  {r.error
                    ? r.error
                    : r.status === 'issued'
                      ? `${r.invoiceCount} ${r.invoiceCount === 1 ? 'avi godkänd och skickad' : 'avier godkända och skickade'}.`
                      : `${r.invoiceCount} ${r.invoiceCount === 1 ? 'avi väntar' : 'avier väntar'} på granskning.${r.autoResult ? ` ${r.autoResult}` : ''}`}
                </div>
              </div>
              {r.runId && (
                <Link href={`/avisering/${r.runId}`} className="shrink-0 text-[12px] text-accent hover:underline">
                  Öppna körningen
                </Link>
              )}
            </div>
          ))}
          <div className="flex justify-end pt-1">
            <Button onClick={onClose}>Stäng</Button>
          </div>
        </div>
      </Dialog>
    );
  }

  return (
    <Dialog open={open} onClose={onClose} title="Ny aviseringskörning" wide>
      <form onSubmit={submit} className="space-y-5">
        <Section title="Period som aviseras">
          <div className="mb-3 flex flex-wrap gap-1 rounded-md bg-subtle p-1">
            {KINDS.map((k) => (
              <button
                key={k.key}
                type="button"
                onClick={() => {
                  setKind(k.key);
                  if (k.key !== 'month' && k.key !== 'custom') setStart(periodMonths(k.key, start, end)[0] ?? start);
                }}
                className={cx(
                  'h-7 flex-1 rounded px-2 text-[13px] font-medium',
                  kind === k.key ? 'bg-surface text-ink shadow-sm' : 'text-ink-3 hover:text-ink',
                )}
              >
                {k.label}
              </button>
            ))}
          </div>
          <div className="grid grid-cols-2 gap-4">
            <Field label={kind === 'custom' ? 'Från och med' : kind === 'month' ? 'Månad' : kind === 'quarter' ? 'Kvartal' : kind === 'half_year' ? 'Halvår' : 'År'} error={fe('periodMonth')}>
              <Select value={startValue} onChange={(e) => setStart(e.target.value)}>
                {startOptions.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </Select>
            </Field>
            {kind === 'custom' && (
              <Field label="Till och med" error={fe('periodEndMonth') ?? (tooLong ? 'Högst 24 månader i en körning' : undefined)}>
                <Select value={end} onChange={(e) => setEnd(e.target.value)}>
                  {startOptions
                    .filter((o) => o.value >= start)
                    .map((o) => (
                      <option key={o.value} value={o.value}>
                        {o.label}
                      </option>
                    ))}
                </Select>
              </Field>
            )}
          </div>
          <p className="mt-2 text-[12px] text-ink-3">
            {kind === 'month'
              ? 'Månadsavtal aviseras för vald månad och kvartalsavtal för kvartalet som månaden ingår i, som tidigare.'
              : months.length
                ? `${monthsText(months)} aviseras för alla avtal i urvalet (${fmtPeriod(`${months[0]}-01`, lastDay(Number(months[months.length - 1].slice(0, 4)), Number(months[months.length - 1].slice(5))))}). Månader som redan är aviserade hoppas över.`
                : 'Välj period.'}
          </p>
        </Section>

        {kind !== 'month' && (
          <Section title="Hur fakturorna skapas">
            <div className="grid grid-cols-2 gap-2">
              <Choice checked={mode === 'separate'} onChange={() => setMode('separate')} title="En avi per månad">
                {months.length} separata avier per hyresgäst, en för varje månad. Alla skapas och skickas i samma körning.
              </Choice>
              <Choice checked={mode === 'combined'} onChange={() => setMode('combined')} title="En samlad faktura">
                En faktura per hyresgäst för hela perioden, med en rad per månad så att det syns vad varje belopp avser.
              </Choice>
            </div>
          </Section>
        )}

        <Section title="Datum och villkor">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <Field label="Fakturadatum" error={fe('invoiceDate')}>
              <Input type="date" value={invoiceDate} onChange={(e) => setInvoiceDate(e.target.value)} />
            </Field>
            <Field label="Förfallodag">
              <Select value={dueMode} onChange={(e) => setDueMode(e.target.value as DueMode)}>
                <option value="contract">Enligt avtal</option>
                <option value="date">Fast datum</option>
                <option value="terms">Betalningsvillkor</option>
              </Select>
            </Field>
            {dueMode === 'date' && (
              <Field label="Förfallodatum" error={fe('dueDate')} hint={kind !== 'month' && mode === 'separate' ? 'Följande månadsavier förfaller en månad senare var' : undefined}>
                <Input type="date" value={dueDate} onChange={(e) => setDueDate(e.target.value)} />
              </Field>
            )}
            {dueMode === 'terms' && (
              <Field label="Dagar netto" error={fe('paymentTermsDays')} hint={kind !== 'month' && mode === 'separate' ? 'Följande månadsavier förfaller en månad senare var' : undefined}>
                <Input type="number" min={0} max={365} value={termsDays} onChange={(e) => setTermsDays(e.target.value)} />
              </Field>
            )}
          </div>
          {dueMode === 'contract' && (
            <p className="mt-2 text-[12px] text-ink-3">Hyra i förskott förfaller sista bankdagen före varje månad eller period. Avtal med egna betalningsvillkor följer dem.</p>
          )}
        </Section>

        <Section title="Urval">
          {companies.length > 1 && (
            <Picker
              title="Bolag"
              allLabel="Alla bolag"
              rows={companies.map((c) => ({ id: c.companyId, label: c.companyName }))}
              selected={companyIds.length === companies.length ? [] : companyIds}
              onChange={(ids) => setCompanyIds(ids.length ? ids : companies.map((c) => c.companyId))}
            />
          )}
          <Picker
            title="Fastigheter"
            allLabel="Alla fastigheter"
            rows={inCompanies(properties).map((p) => ({ id: p.id, label: p.name, sub: p.designation }))}
            selected={propertyIds}
            onChange={setPropertyIds}
            count={selectedCount(propertyIds, properties)}
          />
          <Picker
            title="Hyresgäster"
            allLabel="Alla hyresgäster"
            rows={inCompanies(customers).map((c) => ({ id: c.id, label: c.name, sub: String(c.customerNr) }))}
            selected={customerIds}
            onChange={setCustomerIds}
            search
            collapsed
            count={selectedCount(customerIds, customers)}
          />
          <Picker
            title="Objekt"
            allLabel="Alla objekt"
            rows={inCompanies(objects)
              .filter((o) => !propertyIds.length || propertyIds.includes(o.propertyId))
              .map((o) => ({ id: o.id, label: `${o.objectNr} · ${o.propertyName}`, sub: o.tenantName ?? 'Ledigt' }))}
            selected={objectIds}
            onChange={setObjectIds}
            search
            collapsed
            count={selectedCount(objectIds, objects)}
          />
        </Section>

        <Section title="Granskning och utskick">
          <div className="grid grid-cols-2 gap-2">
            <Choice checked={!autoSend} onChange={() => setAutoSend(false)} title="Granska och godkänn först">
              Avierna skapas som utkast. Inget skickas förrän du har granskat och godkänt körningen.
            </Choice>
            <Choice checked={autoSend} onChange={() => setAutoSend(true)} title="Skicka automatiskt">
              Godkänns och skickas direkt om kontrollerna inte hittar några fel eller varningar. Annars väntar körningen på granskning.
            </Choice>
          </div>
        </Section>

        <ErrorNote message={errorsOutside(error, ['dueDate', 'invoiceDate', 'paymentTermsDays', 'periodEndMonth', 'periodMonth'])} />
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose}>
            Avbryt
          </Button>
          <Button type="submit" disabled={busy || !months.length || tooLong || !companyIds.length || (dueMode === 'date' && !dueDate)}>
            {busy ? 'Skapar underlag…' : autoSend ? 'Skapa och skicka' : 'Skapa underlag'}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

function dedupe<T extends { id: string }>(rows: T[]): T[] {
  const seen = new Set<string>();
  return rows.filter((r) => (seen.has(r.id) ? false : (seen.add(r.id), true)));
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div>
      <div className="mb-2 text-[12px] font-semibold uppercase tracking-[0.04em] text-ink-3">{title}</div>
      <div className="space-y-3">{children}</div>
    </div>
  );
}

function Choice({ checked, onChange, title, children }: { checked: boolean; onChange: () => void; title: string; children: ReactNode }) {
  return (
    <label className={cx('flex cursor-pointer gap-2.5 rounded-md border px-3 py-2.5 text-[13px]', checked ? 'border-accent bg-accent-soft' : 'border-line hover:bg-subtle/60')}>
      <input type="radio" className="mt-0.5 size-4 accent-[var(--color-brand)]" checked={checked} onChange={onChange} />
      <span>
        <span className="block font-medium text-ink">{title}</span>
        <span className="mt-0.5 block text-[12px] text-ink-2">{children}</span>
      </span>
    </label>
  );
}

function Picker({
  title,
  allLabel,
  rows,
  selected,
  onChange,
  search,
  collapsed,
  count,
}: {
  title: string;
  allLabel: string;
  rows: { id: string; label: string; sub?: string }[];
  selected: string[];
  onChange: (ids: string[]) => void;
  search?: boolean;
  collapsed?: boolean;
  count?: number;
}) {
  const [open, setOpen] = useState(!collapsed);
  const [q, setQ] = useState('');
  const shown = q ? rows.filter((r) => `${r.label} ${r.sub ?? ''}`.toLowerCase().includes(q.toLowerCase())) : rows;
  const n = count ?? selected.length;
  return (
    <div>
      <button type="button" className="mb-1.5 flex w-full items-center gap-2 text-left text-[12px] font-medium text-ink-2" onClick={() => setOpen(!open)}>
        <span className="text-ink-3">{open ? '▾' : '▸'}</span>
        {title}
        <span className="font-normal text-ink-3">{n ? `${n} valda` : allLabel.toLowerCase()}</span>
      </button>
      {open && (
        <div className="rounded-md border border-line p-2">
          {search && rows.length > 8 && (
            <Input className="mb-2" placeholder="Sök" value={q} onChange={(e) => setQ(e.target.value)} />
          )}
          <div className="max-h-40 space-y-1 overflow-y-auto">
            <label className="flex items-center gap-2 text-[13px]">
              <input type="checkbox" className="size-4 accent-[var(--color-brand)]" checked={!selected.length} onChange={() => onChange([])} />
              {allLabel}
            </label>
            {shown.map((r) => (
              <label key={r.id} className="flex items-center gap-2 text-[13px]">
                <input
                  type="checkbox"
                  className="size-4 accent-[var(--color-brand)]"
                  checked={selected.includes(r.id)}
                  onChange={(e) => onChange(e.target.checked ? [...selected, r.id] : selected.filter((x) => x !== r.id))}
                />
                <span className="min-w-0 truncate">
                  {r.label} {r.sub && <span className="text-ink-3">{r.sub}</span>}
                </span>
              </label>
            ))}
            {!rows.length && <div className="px-1 text-[12px] text-ink-3">Inget att välja i valda bolag.</div>}
          </div>
        </div>
      )}
    </div>
  );
}
