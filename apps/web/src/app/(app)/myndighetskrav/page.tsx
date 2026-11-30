'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { ItemForm, ItemTable, StandardDialog, addDaysIso, useComplianceOptions } from '@/components/compliance';
import { Badge, Button, Card, Dialog, ErrorNote, Field, Input, PageHeader, Select, Stat, Tabs, cx } from '@/components/ui';
import { ApiError, api } from '@/lib/api';
import { CATEGORY_DOT, ComplianceAlert, ComplianceItem, ComplianceSummary, alertTone } from '@/lib/compliance';
import { MONTH_LABEL, todayIso } from '@/lib/format';
import { useSession } from '@/lib/session';
import { useUrlTab } from '@/lib/url-tab';

type Tab = 'todo' | 'all' | 'calendar' | 'settings';
const TABS = ['todo', 'all', 'calendar', 'settings'] as const;

export default function CompliancePage() {
  const router = useRouter();
  const { active, can, version } = useSession();
  const [tab, setTab] = useState<Tab>('todo');
  useUrlTab(setTab, TABS);
  const [alerts, setAlerts] = useState<ComplianceAlert[] | null>(null);
  const [sum, setSum] = useState<ComplianceSummary | null>(null);
  const [creating, setCreating] = useState(false);
  const [standard, setStandard] = useState(false);
  const [reload, setReload] = useState(0);

  const load = useCallback(() => {
    api<ComplianceAlert[]>('/compliance/alerts').then(setAlerts);
    api<ComplianceSummary>('/compliance/summary').then(setSum);
  }, []);
  useEffect(load, [load, version, reload]);

  const canWrite = !!active && can('compliance.manage');
  const today = todayIso();
  const in30 = addDaysIso(today, 30);
  const groups: [string, ComplianceAlert[]][] = [
    ['Försenat', (alerts ?? []).filter((a) => a.overdue)],
    ['Närmaste 30 dagarna', (alerts ?? []).filter((a) => !a.overdue && a.kind !== 'no_date' && a.date <= in30)],
    ['Längre fram', (alerts ?? []).filter((a) => !a.overdue && a.kind !== 'no_date' && a.date > in30)],
    ['Datum saknas', (alerts ?? []).filter((a) => a.kind === 'no_date')],
  ];

  return (
    <>
      <PageHeader
        title="Myndighetskrav och egenkontroll"
        description={`OVK, brandskydd, hissar, cisterner, elrevision, radon, energideklaration och egna kontroller per fastighet${active ? ` i ${active.companyName}` : ' i hela koncernen'}.`}
        actions={
          <>
            <a href="/api/compliance/calendar.ics">
              <Button variant="secondary">Ladda ner till kalendern</Button>
            </a>
            {canWrite && (
              <>
                <Button variant="secondary" onClick={() => setStandard(true)}>
                  Lägg till standardkontroller
                </Button>
                <Button onClick={() => setCreating(true)}>Nytt krav</Button>
              </>
            )}
          </>
        }
      />
      <div className="mb-6 grid grid-cols-2 lg:grid-cols-4 gap-3">
        <Stat label="Försenade" value={sum?.overdue ?? '–'} sub="kontroller efter sitt datum" />
        <Stat label="Inom 30 dagar" value={sum?.within30 ?? '–'} sub={sum ? `${sum.due} inom påminnelsetiden` : undefined} />
        <Stat label="Anmärkningar att åtgärda" value={sum?.remarks ?? '–'} sub="från utförda besiktningar" />
        <Stat
          label="Registrerade krav"
          value={sum?.total ?? '–'}
          sub={sum ? (sum.propertiesWithout ? `${sum.propertiesWithout} av ${sum.properties} fastigheter saknar krav` : `${sum.doneLastYear} kontroller senaste året`) : undefined}
        />
      </div>

      <Tabs
        tabs={[
          { key: 'todo', label: 'Att göra', count: alerts?.length },
          { key: 'all', label: 'Alla krav', count: sum?.total },
          { key: 'calendar', label: 'Kalender' },
          { key: 'settings', label: 'Inställningar' },
        ]}
        value={tab}
        onChange={setTab}
      />

      {tab === 'todo' &&
        (alerts && alerts.length === 0 ? (
          <Card className="px-6 py-12 text-center">
            <div className="text-[14px] font-medium">{sum?.total ? 'Inget att hantera just nu' : 'Inga krav registrerade än'}</div>
            <p className="mx-auto mt-1 max-w-md text-[13px] text-ink-2">
              {sum?.total
                ? 'Kontrollerna dyker upp här i god tid före sitt datum, och anmärkningar ligger kvar tills de är åtgärdade.'
                : 'Börja med Lägg till standardkontroller, så får fastigheterna OVK, brandskydd, elrevision, radon och energideklaration på en gång.'}
            </p>
          </Card>
        ) : (
          groups
            .filter(([, list]) => list.length)
            .map(([title, list]) => (
              <section key={title} className="mb-6">
                <h2 className="mb-2 text-[13px] font-semibold">
                  {title} <span className="font-normal text-ink-3">{list.length}</span>
                </h2>
                <Card className="divide-y divide-line">
                  {list.map((a) => (
                    <AlertRow key={a.key} a={a} showCompany={!active} />
                  ))}
                </Card>
              </section>
            ))
        ))}

      {tab === 'all' && <AllItems reload={reload} showCompany={!active} />}
      {tab === 'calendar' && <CalendarView />}
      {tab === 'settings' && <SettingsView />}

      <Dialog open={creating} onClose={() => setCreating(false)} title="Nytt krav" wide>
        <ItemForm onCancel={() => setCreating(false)} onSaved={(id) => router.push(`/myndighetskrav/${id}`)} />
      </Dialog>
      <StandardDialog open={standard} onClose={() => setStandard(false)} onDone={() => setReload((n) => n + 1)} />
    </>
  );
}

function AlertRow({ a, showCompany }: { a: ComplianceAlert; showCompany: boolean }) {
  return (
    <Link href={`/myndighetskrav/${a.itemId}`} className="flex items-start gap-4 px-5 py-3 hover:bg-subtle/60">
      <div className="w-[76px] shrink-0 pt-0.5 text-[12.5px] tabular text-ink-3 sm:w-[88px]">{a.kind === 'no_date' ? '–' : a.date}</div>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-[13.5px] font-medium">{a.itemName}</span>
          <Badge tone={alertTone(a)}>{a.label}</Badge>
        </div>
        <div className="mt-0.5 text-[12.5px] text-ink-2">
          {a.propertyName}
          {a.buildingName ? `, ${a.buildingName}` : ''}
          {showCompany ? ` · ${a.companyName}` : ''} · {a.message}
        </div>
        <div className="mt-0.5 text-[12px] text-ink-3 sm:hidden">
          {a.responsibleName ?? 'Ingen ansvarig'}
          {a.supplierName && ` · ${a.supplierName}`}
        </div>
      </div>
      <div className="hidden max-w-[35%] shrink-0 text-right text-[12px] text-ink-3 sm:block">
        {a.responsibleName ?? 'Ingen ansvarig'}
        {a.supplierName && <div>{a.supplierName}</div>}
      </div>
    </Link>
  );
}

function AllItems({ reload, showCompany }: { reload: number; showCompany: boolean }) {
  const { version } = useSession();
  const opts = useComplianceOptions(version);
  const [rows, setRows] = useState<ComplianceItem[] | null>(null);
  const [q, setQ] = useState('');
  const [propertyId, setPropertyId] = useState('');
  const [category, setCategory] = useState('');
  const [status, setStatus] = useState('all');

  useEffect(() => {
    const p = new URLSearchParams({ status });
    if (q.trim()) p.set('q', q.trim());
    if (propertyId) p.set('propertyId', propertyId);
    if (category) p.set('category', category);
    const t = setTimeout(() => api<ComplianceItem[]>(`/compliance/items?${p}`).then(setRows), q ? 200 : 0);
    return () => clearTimeout(t);
  }, [q, propertyId, category, status, version, reload]);

  return (
    <>
      <div className="mb-4 flex flex-wrap gap-2">
        <Input className="max-w-xs" placeholder="Sök på kontroll eller fastighet" value={q} onChange={(e) => setQ(e.target.value)} />
        <Select className="max-w-[220px]" value={propertyId} onChange={(e) => setPropertyId(e.target.value)}>
          <option value="">Alla fastigheter</option>
          {opts?.properties.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </Select>
        <Select className="max-w-[200px]" value={category} onChange={(e) => setCategory(e.target.value)}>
          <option value="">Alla kategorier</option>
          {opts?.categories.map((c) => (
            <option key={c.value} value={c.value}>
              {c.label}
            </option>
          ))}
        </Select>
        <Select className="max-w-[200px]" value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="all">Alla statusar</option>
          <option value="attention">Behöver åtgärd</option>
          <option value="overdue">Försenade</option>
          <option value="due">Dags snart</option>
          <option value="remarks">Med anmärkningar</option>
          <option value="no_date">Datum saknas</option>
          <option value="ok">I ordning</option>
          <option value="inactive">Inaktiva</option>
        </Select>
      </div>
      {rows && <ItemTable rows={rows} showCompany={showCompany} empty="Inga krav matchar filtret." />}
    </>
  );
}

function CalendarView() {
  const { version } = useSession();
  const [month, setMonth] = useState(todayIso().slice(0, 7));
  const [events, setEvents] = useState<ComplianceAlert[] | null>(null);
  const [selected, setSelected] = useState<string | null>(null);

  const [y, m] = month.split('-').map(Number);
  const daysInMonth = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const first = `${month}-01`;
  const last = `${month}-${String(daysInMonth).padStart(2, '0')}`;

  useEffect(() => {
    api<ComplianceAlert[]>(`/compliance/calendar?from=${first}&to=${last}`).then(setEvents);
  }, [first, last, version]);

  const byDay = useMemo(() => {
    const map = new Map<string, ComplianceAlert[]>();
    for (const e of events ?? []) map.set(e.date, [...(map.get(e.date) ?? []), e]);
    return map;
  }, [events]);

  const shift = (n: number) => {
    setMonth(new Date(Date.UTC(y, m - 1 + n, 1)).toISOString().slice(0, 7));
    setSelected(null);
  };
  const offset = (new Date(Date.UTC(y, m - 1, 1)).getUTCDay() + 6) % 7;
  const cells: (string | null)[] = [...Array(offset).fill(null), ...Array.from({ length: daysInMonth }, (_, i) => `${month}-${String(i + 1).padStart(2, '0')}`)];
  while (cells.length % 7) cells.push(null);
  const today = todayIso();
  const list = selected ? (byDay.get(selected) ?? []) : (events ?? []);

  return (
    <div className="grid grid-cols-1 lg:grid-cols-[3fr_2fr] gap-6">
      <div>
        <div className="mb-3 flex items-center gap-2">
          <Button size="sm" variant="secondary" onClick={() => shift(-1)} aria-label="Föregående månad">
            ‹
          </Button>
          <Button size="sm" variant="secondary" onClick={() => shift(1)} aria-label="Nästa månad">
            ›
          </Button>
          <div className="ml-1 text-[14px] font-semibold capitalize">
            {MONTH_LABEL[m - 1]} {y}
          </div>
          <Button size="sm" variant="ghost" className="ml-auto" onClick={() => (setMonth(today.slice(0, 7)), setSelected(null))}>
            I dag
          </Button>
        </div>
        <Card className="overflow-hidden">
          <div className="grid grid-cols-7 border-b border-line text-center text-[11.5px] font-medium text-ink-3">
            {['Mån', 'Tis', 'Ons', 'Tor', 'Fre', 'Lör', 'Sön'].map((d) => (
              <div key={d} className="py-1.5">
                {d}
              </div>
            ))}
          </div>
          <div className="grid grid-cols-7">
            {cells.map((d, i) => {
              const ev = d ? (byDay.get(d) ?? []) : [];
              return (
                <button
                  key={i}
                  disabled={!d}
                  onClick={() => d && setSelected(selected === d ? null : d)}
                  className={cx('h-20 border-b border-r border-line p-1.5 text-left align-top', !d && 'bg-subtle/40', d && 'hover:bg-subtle/60', selected === d && 'bg-accent-soft')}
                >
                  {d && (
                    <>
                      <div className={cx('text-[12px] tabular', d === today ? 'font-semibold text-accent' : 'text-ink-2')}>{Number(d.slice(8))}</div>
                      <div className="mt-1 space-y-0.5">
                        {ev.slice(0, 3).map((e) => (
                          <div key={e.key} className="flex items-center gap-1 truncate text-[11px] text-ink-2">
                            <span className={cx('h-1.5 w-1.5 shrink-0 rounded-full', CATEGORY_DOT[e.category] ?? 'bg-ink-3', e.projected && 'opacity-40')} />
                            <span className="truncate">{e.itemName.split(',')[0]}</span>
                          </div>
                        ))}
                        {ev.length > 3 && <div className="text-[11px] text-ink-3">+{ev.length - 3} till</div>}
                      </div>
                    </>
                  )}
                </button>
              );
            })}
          </div>
        </Card>
      </div>
      <div>
        <h2 className="mb-2 text-[13px] font-semibold">
          {selected ?? `Hela ${MONTH_LABEL[m - 1]}`} <span className="font-normal text-ink-3">{list.length}</span>
        </h2>
        <Card className="divide-y divide-line">
          {list.length === 0 && <div className="px-4 py-8 text-center text-[13px] text-ink-3">Inga kontroller.</div>}
          {list.map((e) => (
            <Link key={e.key} href={`/myndighetskrav/${e.itemId}`} className="block px-4 py-2.5 hover:bg-subtle/60">
              <div className="flex items-center gap-2">
                <span className="text-[12px] tabular text-ink-3">{e.date}</span>
                <Badge tone={e.projected ? 'neutral' : alertTone(e)}>{e.label}</Badge>
              </div>
              <div className="mt-0.5 text-[13px] font-medium">{e.itemName}</div>
              <div className="text-[12px] text-ink-2">
                {e.propertyName}
                {e.responsibleName ? ` · ${e.responsibleName}` : ''}
              </div>
            </Link>
          ))}
        </Card>
        <p className="mt-2 text-[12px] text-ink-3">Ljusa prickar är beräknade framtida tillfällen utifrån intervallet.</p>
      </div>
    </div>
  );
}

interface Settings {
  defaultLeadDays: number;
  digestEnabled: boolean;
  digestFrequency: 'daily' | 'weekly';
  digestWeekday: number;
  lastDigestAt: string | null;
  lastDigestNote: string | null;
  users: { id: string; name: string; email: string; selected: boolean }[];
}
const WEEKDAYS = ['måndag', 'tisdag', 'onsdag', 'torsdag', 'fredag', 'lördag', 'söndag'];

function SettingsView() {
  const { active, can, version } = useSession();
  const [s, setS] = useState<Settings | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!active) return;
    setError(null);
    api<Settings>('/compliance/settings').then(setS).catch((e: ApiError) => setError(e.message));
  }, [active, version]);

  if (!active) return <Card className="px-6 py-12 text-center text-[13px] text-ink-2">Välj ett bolag i bolagsväljaren för att ändra inställningarna. De gäller per bolag.</Card>;
  if (error && !s) return <ErrorNote message={error} />;
  if (!s) return null;
  const write = can('compliance.manage');
  const set = (patch: Partial<Settings>) => setS({ ...s, ...patch });

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    setNote(null);
    try {
      await fn();
    } catch (e) {
      setError((e as ApiError).message);
    } finally {
      setBusy(false);
    }
  };
  const save = () =>
    run(async () => {
      setS(
        await api<Settings>('/compliance/settings', {
          method: 'PUT',
          body: {
            defaultLeadDays: s.defaultLeadDays,
            digestEnabled: s.digestEnabled,
            digestFrequency: s.digestFrequency,
            digestWeekday: s.digestWeekday,
            recipientIds: s.users.filter((u) => u.selected).map((u) => u.id),
          },
        }),
      );
      setNote('Sparat.');
    });
  const sendNow = (toMe: boolean) =>
    run(async () => {
      const r = await api<{ note: string; items: number }>('/compliance/digest/send', { method: 'POST', body: { toMe } });
      setNote(toMe ? (r.items ? 'Sammanfattningen är skickad till dig.' : 'Inget att skicka.') : r.note);
    });

  return (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
      <section>
        <h2 className="mb-1 text-[13px] font-semibold">Påminnelser</h2>
        <p className="mb-3 text-[12.5px] text-ink-2">
          Varje krav har en egen framförhållning (OVK och energideklaration påminner till exempel tidigare). Här väljer du vad nya egna krav får som standard.
        </p>
        <Card className="px-4 py-4">
          <Field label="Påminn så här många dagar innan, som standard">
            <div className="flex items-center gap-2 text-[13px] text-ink-2">
              <Input
                type="number"
                min={1}
                max={730}
                className="w-24 text-right"
                disabled={!write}
                value={String(s.defaultLeadDays)}
                onChange={(e) => set({ defaultLeadDays: Math.max(1, Math.min(730, Number(e.target.value) || 1)) })}
              />
              dagar
            </div>
          </Field>
        </Card>
      </section>
      <section>
        <h2 className="mb-1 text-[13px] font-semibold">Sammanfattning per e-post</h2>
        <p className="mb-3 text-[12.5px] text-ink-2">
          Valda användare får ett mejl med kontroller som närmar sig, försenade kontroller och anmärkningar som inte åtgärdats. Inget skickas när allt är i ordning.
        </p>
        <Card className="space-y-4 px-4 py-4 text-[13px]">
          <label className="flex items-center gap-2">
            <input type="checkbox" disabled={!write} checked={s.digestEnabled} onChange={(e) => set({ digestEnabled: e.target.checked })} />
            Skicka sammanfattning automatiskt
          </label>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Hur ofta">
              <Select disabled={!write} value={s.digestFrequency} onChange={(e) => set({ digestFrequency: e.target.value as Settings['digestFrequency'] })}>
                <option value="weekly">En gång i veckan</option>
                <option value="daily">Varje dag</option>
              </Select>
            </Field>
            {s.digestFrequency === 'weekly' && (
              <Field label="Veckodag">
                <Select disabled={!write} value={String(s.digestWeekday)} onChange={(e) => set({ digestWeekday: Number(e.target.value) })}>
                  {WEEKDAYS.map((d, i) => (
                    <option key={d} value={String(i + 1)}>
                      {d}
                    </option>
                  ))}
                </Select>
              </Field>
            )}
          </div>
          <div>
            <div className="mb-1.5 text-[12.5px] font-medium">Mottagare</div>
            <div className="space-y-1.5">
              {s.users.map((u) => (
                <label key={u.id} className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    disabled={!write}
                    checked={u.selected}
                    onChange={(e) => set({ users: s.users.map((x) => (x.id === u.id ? { ...x, selected: e.target.checked } : x)) })}
                  />
                  {u.name} <span className="text-ink-3">{u.email}</span>
                </label>
              ))}
            </div>
          </div>
          <div className="text-[12px] text-ink-3">
            Skickas efter kl. 07. {s.lastDigestAt ? `Senast ${new Date(s.lastDigestAt).toLocaleString('sv-SE')}: ${s.lastDigestNote ?? ''}` : 'Har inte skickats än.'}
          </div>
        </Card>
        {write && (
          <div className="mt-4 flex flex-wrap items-center gap-2">
            <Button disabled={busy} onClick={save}>
              Spara
            </Button>
            <Button variant="secondary" disabled={busy} onClick={() => sendNow(true)}>
              Skicka till mig nu
            </Button>
            <Button variant="ghost" disabled={busy} onClick={() => sendNow(false)}>
              Skicka till mottagarna nu
            </Button>
            {note && <span className="text-[13px] text-good">{note}</span>}
          </div>
        )}
        <div className="mt-2">
          <ErrorNote message={error} />
        </div>
      </section>
    </div>
  );
}
