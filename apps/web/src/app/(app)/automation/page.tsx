'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { Badge, Button, Card, Dialog, EmptyState, ErrorNote, Field, Input, PageHeader, Select, Stat, Table, Tabs, Td, formatDateTime } from '@/components/ui';
import { api, ApiError } from '@/lib/api';
import { fmtOre, fmtPct } from '@/lib/format';
import {
  DAYS,
  MorningRound,
  Overview,
  Run,
  RUN_STATUS,
  scheduleLabel,
  Setting,
  Suggestion,
  SUGGESTION_STATUS,
  Template,
  TRIGGER,
  Usage,
} from '@/lib/intelligence';
import { useSession } from '@/lib/session';
import { useUrlTab } from '@/lib/url-tab';

type Tab = 'morgonrunda' | 'automationer' | 'forslag' | 'korningar' | 'nytta';

const TONE = { neutral: 'neutral', warn: 'warn', bad: 'bad' } as const;

export default function AutomationPage() {
  const { me, active, can, version } = useSession();
  const [overview, setOverview] = useState<Overview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>('morgonrunda');
  useUrlTab<Tab>(setTab, ['morgonrunda', 'automationer', 'forslag', 'korningar', 'nytta']);
  const [pauseOpen, setPauseOpen] = useState(false);
  const [openCount, setOpenCount] = useState(0);

  const load = useCallback(() => {
    setError(null);
    api<Overview>('/intelligence').then(setOverview).catch((e: ApiError) => setError(e.message));
    api<Suggestion[]>('/intelligence/suggestions?status=proposed').then((s) => setOpenCount(s.length)).catch(() => undefined);
  }, []);
  useEffect(load, [load, version]);

  if (error) return <ErrorNote message={error} />;
  if (!overview) return null;
  const { control } = overview;
  const enabled = overview.settings.filter((s) => s.autonomy > 0).length;
  const canManageActive = !!active && can('automation.manage');

  const resume = async () => {
    try {
      await api('/intelligence/resume', { method: 'POST' });
      load();
    } catch (e) {
      setError((e as ApiError).message);
    }
  };

  return (
    <>
      <PageHeader
        title="Automation Center"
        description="Automationer och AI-förslag i TerraMetry. Allt är avstängt tills du slår på det per bolag. Ekonomiska åtgärder kräver alltid ett godkännande."
        actions={
          control.paused ? (
            me.user.isGroupAdmin && <Button onClick={resume}>Starta igen</Button>
          ) : (
            overview.canManage && (
              <Button variant="danger" onClick={() => setPauseOpen(true)}>
                Pausa all agentisk aktivitet
              </Button>
            )
          )
        }
      />

      {control.paused && (
        <div className="mb-5 rounded-md bg-warn-soft px-3 py-2.5 text-[13px] text-warn ring-1 ring-inset ring-warn/20" role="status">
          All agentisk aktivitet är pausad sedan {control.pausedAt ? formatDateTime(control.pausedAt) : 'tidigare'}
          {control.pauseReason ? `: ${control.pauseReason}` : ''}. Inga automationer körs, inga AI-anrop görs och inga förslag kan godkännas.
          {!me.user.isGroupAdmin && ' Koncernadministratören kan starta igen.'}
        </div>
      )}

      <div className="mb-6 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Påslagna automationer" value={enabled} sub={active ? active.companyName : 'alla bolag'} />
        <Stat label="Att godkänna" value={openCount} sub="förslag" />
        <Stat
          label="AI-kostnad denna månad"
          value={fmtOre(overview.monthCostOre, true)}
          sub={`av ${fmtOre(control.monthlyBudgetOre)} i tak`}
        />
        <Stat
          label="AI-leverantör"
          value={overview.provider.name === 'none' ? 'Ingen' : overview.provider.name === 'fake' ? 'Test' : overview.provider.name}
          sub={overview.provider.name === 'none' ? 'inga AI-anrop görs' : overview.provider.external && !control.realDataApproved ? 'väntar på EU-godkännande' : undefined}
        />
      </div>

      <Tabs<Tab>
        value={tab}
        onChange={setTab}
        tabs={[
          { key: 'morgonrunda', label: 'Morgonrunda' },
          { key: 'automationer', label: 'Automationer', count: enabled },
          { key: 'forslag', label: 'Förslag', count: openCount },
          { key: 'korningar', label: 'Körningshistorik' },
          { key: 'nytta', label: 'Kostnad och nytta' },
        ]}
      />

      {tab === 'morgonrunda' && <MorningRoundView overview={overview} />}
      {tab === 'automationer' && <Automations overview={overview} canManage={canManageActive} onChanged={load} />}
      {tab === 'forslag' && <Suggestions onChanged={load} />}
      {tab === 'korningar' && <Runs templates={overview.templates} />}
      {tab === 'nytta' && <UsageView templates={overview.templates} />}

      <PauseDialog open={pauseOpen} onClose={() => setPauseOpen(false)} onDone={load} />
    </>
  );
}

function PauseDialog({ open, onClose, onDone }: { open: boolean; onClose: () => void; onDone: () => void }) {
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const submit = async () => {
    try {
      await api('/intelligence/pause', { method: 'POST', body: { reason: reason || null } });
      onClose();
      onDone();
    } catch (e) {
      setError((e as ApiError).message);
    }
  };
  return (
    <Dialog open={open} onClose={onClose} title="Pausa all agentisk aktivitet">
      <p className="mb-4 text-[13px] text-ink-2">
        Alla automationer och AI-anrop stoppas i hela koncernen, köade körningar avbryts och inga förslag kan godkännas. Bara koncernadministratören kan starta igen.
      </p>
      <Field label="Orsak (valfritt)">
        <Input id="pause-reason" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} />
      </Field>
      <ErrorNote message={error} />
      <div className="mt-5 flex justify-end gap-2">
        <Button variant="secondary" onClick={onClose}>
          Avbryt
        </Button>
        <Button variant="danger" onClick={submit}>
          Pausa allt
        </Button>
      </div>
    </Dialog>
  );
}

function MorningRoundView({ overview }: { overview: Overview }) {
  const [data, setData] = useState<{ live: MorningRound[]; stored: Run[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { me } = useSession();
  useEffect(() => {
    api<{ live: MorningRound[]; stored: Run[] }>('/intelligence/morning-round').then(setData).catch((e: ApiError) => setError(e.message));
  }, []);
  if (error) return <ErrorNote message={error} />;
  if (!data) return null;
  const nameOf = (id: string) => me.companies.find((c) => c.companyId === id)?.companyName ?? '';
  const setting = overview.settings.find((s) => s.automationKey === 'morning_round' && s.autonomy > 0);
  return (
    <div className="space-y-8">
      <p className="text-[13px] text-ink-2">
        Läget just nu, räknat ur samma listor som länkarna går till. {setting ? `Morgonrundan körs automatiskt ${scheduleLabel(setting).toLowerCase()}.` : 'Slå på Morgonrunda under Automationer för att få den sparad varje morgon.'}
      </p>
      {data.live.map((r) => {
        const stored = data.stored.find((s) => s.companyId === r.companyId);
        return (
          <section key={r.companyId}>
            {data.live.length > 1 && <h2 className="mb-3 text-[15px] font-semibold">{nameOf(r.companyId)}</h2>}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
              {r.sections.map((s) => (
                <Card key={s.key} className="flex min-w-0 flex-col px-4 py-3.5">
                  <div className="flex items-start justify-between gap-2">
                    <Link href={s.href} className="min-w-0 text-[13px] font-medium text-ink hover:text-accent">
                      {s.label}
                    </Link>
                    {s.count > 0 ? <Badge tone={TONE[s.tone]}>{s.count}</Badge> : <Badge>0</Badge>}
                  </div>
                  {s.amountOre ? <div className="mt-1 text-[12px] tabular text-ink-3">{fmtOre(s.amountOre, true)}</div> : null}
                  {s.items.length > 0 && (
                    <ul className="mt-2.5 space-y-1.5 text-[12.5px]">
                      {s.items.map((i, n) => (
                        <li key={n} className="min-w-0">
                          {i.href ? (
                            <Link href={i.href} className="block truncate text-ink-2 hover:text-accent">
                              {i.label}
                            </Link>
                          ) : (
                            <span className="block truncate text-ink-2">{i.label}</span>
                          )}
                          {i.detail && <span className="block truncate text-ink-3">{i.detail}</span>}
                        </li>
                      ))}
                    </ul>
                  )}
                </Card>
              ))}
            </div>
            {stored && <p className="mt-2 text-[12px] text-ink-3">Senast sparad morgonrunda: {formatDateTime(stored.createdAt)}. {stored.summary}</p>}
          </section>
        );
      })}
    </div>
  );
}

function Automations({ overview, canManage, onChanged }: { overview: Overview; canManage: boolean; onChanged: () => void }) {
  const { active } = useSession();
  const [editing, setEditing] = useState<Template | null>(null);
  const [running, setRunning] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const settingFor = (key: string) => overview.settings.find((s) => s.automationKey === key && s.companyId === active?.companyId);
  const lastRun = (key: string) => overview.lastRuns.find((r) => r.automationKey === key && (!active || r.companyId === active.companyId));
  const templates = overview.templates.filter((t) => !t.key.startsWith('test_'));

  const runNow = async (t: Template) => {
    setRunning(t.key);
    setError(null);
    try {
      const r = await api<Run>(`/intelligence/automations/${t.key}/run`, { method: 'POST' });
      setMessage(`${t.name}: ${RUN_STATUS[r.status].label.toLowerCase()}. ${r.summary ?? ''}`);
      onChanged();
    } catch (e) {
      setError((e as ApiError).message);
    } finally {
      setRunning(null);
    }
  };

  return (
    <>
      {!active && <p className="mb-4 text-[13px] text-ink-2">Välj ett bolag i menyn för att slå på och ändra automationer. Inställningarna gäller ett bolag i taget.</p>}
      {message && <div className="mb-4 rounded-md bg-good-soft px-3 py-2 text-[13px] text-good">{message}</div>}
      <ErrorNote message={error} />
      <Table head={['Automation', 'Typ', 'Nivå', 'Schema', 'Senaste körning', '']} sortable={false}>
        {templates.map((t) => {
          const s = settingFor(t.key);
          const on = !!s && s.autonomy > 0;
          const last = lastRun(t.key);
          return (
            <tr key={t.key}>
              <Td className="max-w-[360px] whitespace-normal py-2.5">
                <div className="font-medium">{t.name}</div>
                <div className="text-[12px] leading-snug text-ink-3">{t.description}</div>
              </Td>
              <Td>{t.kind === 'ai' ? <Badge tone="accent">AI</Badge> : <Badge>Regel</Badge>}</Td>
              <Td>{t.planned ? <Badge>Kommer</Badge> : on ? <Badge tone="good">{overview.autonomyLabels[s!.autonomy]}</Badge> : <Badge>Avstängd</Badge>}</Td>
              <Td className="text-ink-2">{on ? scheduleLabel(s!) : '–'}</Td>
              <Td className="text-ink-2">
                {last ? (
                  <span title={last.error ?? last.summary ?? ''}>
                    <Badge tone={RUN_STATUS[last.status].tone}>{RUN_STATUS[last.status].label}</Badge> <span className="text-[12px]">{formatDateTime(last.createdAt)}</span>
                  </span>
                ) : (
                  '–'
                )}
              </Td>
              <Td className="text-right">
                {canManage && !t.planned && (
                  <div className="flex justify-end gap-1.5">
                    {on && (
                      <Button size="sm" variant="secondary" disabled={running === t.key} onClick={() => runNow(t)}>
                        Kör nu
                      </Button>
                    )}
                    <Button size="sm" variant="secondary" onClick={() => setEditing(t)}>
                      {on ? 'Ändra' : 'Slå på'}
                    </Button>
                  </div>
                )}
              </Td>
            </tr>
          );
        })}
      </Table>
      {editing && (
        <SettingDialog
          template={editing}
          setting={settingFor(editing.key) ?? null}
          labels={overview.autonomyLabels}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            onChanged();
          }}
        />
      )}
    </>
  );
}

function SettingDialog({
  template,
  setting,
  labels,
  onClose,
  onSaved,
}: {
  template: Template;
  setting: Setting | null;
  labels: Record<string, string>;
  onClose: () => void;
  onSaved: () => void;
}) {
  const on = !!setting && setting.autonomy > 0;
  const [autonomy, setAutonomy] = useState(on ? setting!.autonomy : template.defaultAutonomy);
  const [time, setTime] = useState(on ? setting!.scheduleTime ?? '' : template.defaultSchedule?.time ?? '');
  const [days, setDays] = useState<number[]>(on ? setting!.scheduleDays : template.defaultSchedule?.days ?? [1, 2, 3, 4, 5]);
  const [responsible, setResponsible] = useState(setting?.responsibleUserId ?? '');
  const [requireApproval, setRequireApproval] = useState(setting?.requireApproval ?? true);
  const [people, setPeople] = useState<{ id: string; name: string }[]>([]);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api<{ id: string; name: string }[]>('/intelligence/people').then(setPeople).catch(() => undefined);
  }, []);

  const save = async (level = autonomy) => {
    try {
      await api(`/intelligence/settings/${template.key}`, {
        method: 'PUT',
        body: { autonomy: level, scheduleTime: time || null, scheduleDays: days, responsibleUserId: responsible || null, requireApproval },
      });
      onSaved();
    } catch (e) {
      setError((e as ApiError).message);
    }
  };

  const levels = Object.entries(labels)
    .map(([k, v]) => [Number(k), v] as const)
    .filter(([k]) => k >= 1 && k <= template.maxAutonomy);

  return (
    <Dialog open onClose={onClose} title={template.name} wide>
      <p className="mb-4 text-[13px] text-ink-2">{template.description}</p>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Nivå" hint={template.maxAutonomy < 5 ? `Högsta möjliga nivå för den här automationen är ${labels[template.maxAutonomy].toLowerCase()}.` : undefined}>
          <Select id="autonomy" value={autonomy} onChange={(e) => setAutonomy(Number(e.target.value))}>
            {levels.map(([k, v]) => (
              <option key={k} value={k}>
                {k}. {v}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Ansvarig">
          <Select id="responsible" value={responsible} onChange={(e) => setResponsible(e.target.value)}>
            <option value="">Ingen vald</option>
            {people.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Klockslag" hint="Tomt = körs bara vid händelse eller med Kör nu.">
          <Input id="schedule-time" type="time" value={time} onChange={(e) => setTime(e.target.value)} />
        </Field>
        <Field label="Dagar">
          <div className="flex flex-wrap gap-1.5 pt-1">
            {[1, 2, 3, 4, 5, 6, 7].map((d) => (
              <label key={d} className="inline-flex items-center gap-1 text-[13px]">
                <input
                  id={`day-${d}`}
                  type="checkbox"
                  checked={days.includes(d)}
                  onChange={(e) => setDays(e.target.checked ? [...days, d] : days.filter((x) => x !== d))}
                />
                {DAYS[d]}
              </label>
            ))}
          </div>
        </Field>
      </div>
      {template.maxAutonomy >= 5 && (
        <label className="mt-4 flex items-center gap-2 text-[13px]">
          <input id="require-approval" type="checkbox" checked={requireApproval} onChange={(e) => setRequireApproval(e.target.checked)} />
          Kräv godkännande även för interna uppgifter
        </label>
      )}
      <div className="mt-4 rounded-md bg-subtle px-3 py-2.5 text-[12.5px] text-ink-2">
        Åtgärder: {template.actions.map((a) => a.label.toLowerCase()).join(', ')}. Betalningar, bokföring, avtal, hyror, bankuppgifter, inkasso och utskick kräver alltid ett godkännande, oavsett nivå.
      </div>
      <ErrorNote message={error} />
      <div className="mt-5 flex flex-wrap justify-between gap-2">
        {on ? (
          <Button variant="danger" onClick={() => save(0)}>
            Stäng av
          </Button>
        ) : (
          <span />
        )}
        <div className="flex gap-2">
          <Button variant="secondary" onClick={onClose}>
            Avbryt
          </Button>
          <Button onClick={() => save()}>{on ? 'Spara' : 'Slå på'}</Button>
        </div>
      </div>
    </Dialog>
  );
}

function Suggestions({ onChanged }: { onChanged: () => void }) {
  const [rows, setRows] = useState<Suggestion[] | null>(null);
  const [showAll, setShowAll] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { version } = useSession();
  const load = useCallback(() => {
    api<Suggestion[]>(`/intelligence/suggestions${showAll ? '' : '?status=proposed'}`).then(setRows).catch((e: ApiError) => setError(e.message));
  }, [showAll]);
  useEffect(load, [load, version]);

  const decide = async (s: Suggestion, decision: 'approve' | 'reject') => {
    setError(null);
    try {
      const res = await api<{ status: string; outcome: { reason?: string } | null }>(`/intelligence/suggestions/${s.id}/decide`, { method: 'POST', body: { decision } });
      if (res.status === 'stale') setError(`Förslaget genomfördes inte: ${res.outcome?.reason ?? 'underlaget har ändrats'}`);
      load();
      onChanged();
    } catch (e) {
      setError((e as ApiError).message);
      load();
    }
  };

  if (!rows) return <ErrorNote message={error} />;
  return (
    <>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <p className="text-[13px] text-ink-2">Förslag från automationer och AI. Underlaget kontrolleras på nytt när du godkänner.</p>
        <label className="flex items-center gap-2 text-[13px]">
          <input id="show-all" type="checkbox" checked={showAll} onChange={(e) => setShowAll(e.target.checked)} />
          Visa även hanterade (AI-logg)
        </label>
      </div>
      <ErrorNote message={error} />
      {rows.length === 0 ? (
        <EmptyState>Inga förslag att godkänna.</EmptyState>
      ) : (
        <div className="space-y-3">
          {rows.map((s) => (
            <Card key={s.id} className="px-4 py-3.5">
              <div className="flex flex-wrap items-center gap-2">
                {s.source === 'ai' ? <Badge tone="accent">AI</Badge> : <Badge>Regel</Badge>}
                <span className="font-medium">{s.title}</span>
                <span className="text-[12px] text-ink-3">
                  {s.companyName} · {formatDateTime(s.createdAt)}
                </span>
                <span className="ml-auto">
                  <Badge tone={SUGGESTION_STATUS[s.status].tone}>{SUGGESTION_STATUS[s.status].label}</Badge>
                </span>
              </div>
              {s.evidence.length > 0 && (
                <ul className="mt-2 flex flex-wrap gap-1.5">
                  {s.evidence.map((e, i) => (
                    <li key={i} className="rounded-full bg-subtle px-2 py-0.5 text-[12px] text-ink-2" title={e.detail}>
                      {e.label}
                    </li>
                  ))}
                </ul>
              )}
              {s.status === 'proposed' ? (
                <div className="mt-3 flex gap-2">
                  <Button size="sm" onClick={() => decide(s, 'approve')}>
                    Godkänn
                  </Button>
                  <Button size="sm" variant="secondary" onClick={() => decide(s, 'reject')}>
                    Avvisa
                  </Button>
                </div>
              ) : (
                <p className="mt-2 text-[12px] text-ink-3">
                  {s.decidedByName ? `${s.decidedByName}, ${s.decidedAt ? formatDateTime(s.decidedAt) : ''}` : ''}
                  {s.outcome?.reason ? ` · ${s.outcome.reason}` : ''}
                  {s.decisionNote ? ` · ${s.decisionNote}` : ''}
                  {s.costOre ? ` · AI-kostnad ${fmtOre(s.costOre, true)}` : ''}
                </p>
              )}
            </Card>
          ))}
        </div>
      )}
    </>
  );
}

function Runs({ templates }: { templates: Template[] }) {
  const [rows, setRows] = useState<Run[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { version } = useSession();
  useEffect(() => {
    api<Run[]>('/intelligence/runs').then(setRows).catch((e: ApiError) => setError(e.message));
  }, [version]);
  const name = (k: string) => templates.find((t) => t.key === k)?.name ?? k;
  if (!rows) return <ErrorNote message={error} />;
  return (
    <Table head={['Tid', 'Automation', 'Bolag', 'Start', 'Status', 'Resultat']} empty={<EmptyState>Inga körningar än.</EmptyState>} pageSize={50}>
      {rows.map((r) => (
        <tr key={r.id}>
          <Td sortValue={r.createdAt}>{formatDateTime(r.createdAt)}</Td>
          <Td>{name(r.automationKey)}</Td>
          <Td className="text-ink-2">{r.companyName}</Td>
          <Td className="text-ink-2">{TRIGGER[r.trigger]}</Td>
          <Td>
            <Badge tone={RUN_STATUS[r.status].tone}>{RUN_STATUS[r.status].label}</Badge>
            {r.attempts > 1 && <span className="ml-1.5 text-[12px] text-ink-3">{r.attempts} försök</span>}
          </Td>
          <Td className="max-w-[420px] whitespace-normal text-[12.5px] text-ink-2">
            {r.summary}
            {r.error && <span className="block text-bad">{r.error}</span>}
          </Td>
        </tr>
      ))}
    </Table>
  );
}

function UsageView({ templates }: { templates: Template[] }) {
  const [rows, setRows] = useState<Usage[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { me, version } = useSession();
  useEffect(() => {
    api<Usage[]>('/intelligence/usage').then(setRows).catch((e: ApiError) => setError(e.message));
  }, [version]);
  const name = (k: string) => templates.find((t) => t.key === k)?.name ?? k;
  const company = (id: string) => me.companies.find((c) => c.companyId === id)?.companyName ?? '';
  if (!rows) return <ErrorNote message={error} />;
  return (
    <>
      <p className="mb-4 text-[13px] text-ink-2">
        Denna månad. Träffsäkerhet är andelen förslag som godkändes utan ändring av dem som hanterats, alltså uppmätt och inte AI:ns egen bedömning. Tidsbesparingen är en uppskattning.
      </p>
      <Table
        head={['Funktion', 'Bolag', 'Körningar', 'AI-anrop', <span key="k" className="text-right">Kostnad</span>, 'Godkända', 'Ändrade', 'Avvisade', 'Träffsäkerhet', 'Sparad tid', 'Kvar att hantera']}
        empty={<EmptyState>Inget mätt den här månaden än.</EmptyState>}
        scrollX
      >
        {rows.map((r) => (
          <tr key={`${r.companyId}-${r.feature}`}>
            <Td>{name(r.feature)}</Td>
            <Td className="text-ink-2">{company(r.companyId)}</Td>
            <Td className="tabular">{r.runs ?? 0}</Td>
            <Td className="tabular">
              {r.calls ?? 0}
              {r.blocked ? <span className="ml-1 text-[12px] text-warn">({r.blocked} stoppade av taket)</span> : null}
            </Td>
            <Td className="text-right tabular">{fmtOre(r.costOre ?? 0, true)}</Td>
            <Td className="tabular">{r.approved ?? 0}</Td>
            <Td className="tabular">{r.modified ?? 0}</Td>
            <Td className="tabular">{r.rejected ?? 0}</Td>
            <Td className="tabular">{r.accuracy === null ? '–' : fmtPct(r.accuracy)}</Td>
            <Td className="tabular">{Math.round(r.minutesSaved)} min</Td>
            <Td className="tabular">{r.remainingManual}</Td>
          </tr>
        ))}
      </Table>
    </>
  );
}
