'use client';

import Link from 'next/link';
import { FormEvent, ReactNode, useCallback, useEffect, useState } from 'react';
import { CompleteDialog } from '@/components/tasks';
import { Badge, Button, Card, Dialog, ErrorNote, Field, Input, PageHeader, Select, cx } from '@/components/ui';
import { TextArea } from '@/components/work-order-form';
import { ApiError, api } from '@/lib/api';
import { formatDate, todayIso } from '@/lib/format';
import { useSession } from '@/lib/session';
import { MyWork, MyWorkOrder, Task, relativeDay } from '@/lib/tasks';

/**
 * Mina uppgifter: det den inloggade ska göra, i alla bolag. Byggd för mobilen,
 * så att vaktmästaren kan bocka av ute på fastigheten.
 */
export default function MyTasksPage() {
  const { me } = useSession();
  const [d, setD] = useState<MyWork | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [completing, setCompleting] = useState<Task | null>(null);
  const [creating, setCreating] = useState(false);
  const [later, setLater] = useState(false);
  const [flash, setFlash] = useState<string | null>(null);

  const load = useCallback(() => {
    api<MyWork>('/my-work')
      .then(setD)
      .catch((e: ApiError) => setError(e.message));
  }, []);
  useEffect(load, [load]);

  const today = todayIso();
  const tasks = d?.tasks ?? [];
  const groups: { key: string; title: string; list: Task[]; tone?: 'bad' }[] = [
    { key: 'overdue', title: 'Försenat', list: tasks.filter((t) => t.status === 'overdue'), tone: 'bad' },
    { key: 'today', title: 'Idag', list: tasks.filter((t) => t.status === 'today') },
    { key: 'due', title: 'Snart', list: tasks.filter((t) => t.status === 'due') },
    { key: 'no_date', title: 'När du hinner', list: tasks.filter((t) => t.status === 'no_date') },
  ];
  const upcoming = tasks.filter((t) => t.status === 'upcoming');
  const nowCount = groups.reduce((n, g) => n + g.list.length, 0) + (d?.workOrders.length ?? 0);
  const multiCompany = new Set([...tasks.map((t) => t.companyId), ...(d?.workOrders ?? []).map((w) => w.companyId)]).size > 1;

  const undo = async (taskId: string, completionId: string) => {
    setError(null);
    try {
      await api(`/my-work/tasks/${taskId}/completions/${completionId}`, { method: 'DELETE' });
      load();
    } catch (e) {
      setError((e as ApiError).message);
    }
  };

  return (
    <>
      <PageHeader
        eyebrow="Mina uppgifter"
        title={`Hej ${me.user.name.split(' ')[0]}`}
        description={d ? (nowCount ? `Du har ${nowCount} ${nowCount === 1 ? 'sak' : 'saker'} att göra.` : 'Du har inget att göra just nu.') : undefined}
        actions={d && d.canCreateIn.length > 0 && <Button onClick={() => setCreating(true)}>Ny uppgift</Button>}
      />
      <ErrorNote message={error} />
      {flash && (
        <div role="status" className="mb-4 rounded-md bg-good-soft px-3 py-2.5 text-[13px] text-good ring-1 ring-inset ring-good/20">
          {flash}
        </div>
      )}

      {d && d.workOrders.length > 0 && (
        <Section title="Felanmälningar till dig" count={d.workOrders.length}>
          {d.workOrders.map((w) => (
            <WorkOrderRow key={w.id} w={w} today={today} showCompany={multiCompany} />
          ))}
        </Section>
      )}

      {groups
        .filter((g) => g.list.length)
        .map((g) => (
          <Section key={g.key} title={g.title} count={g.list.length} tone={g.tone}>
            {g.list.map((t) => (
              <TaskRow key={t.id} t={t} today={today} showCompany={multiCompany} onDone={() => setCompleting(t)} />
            ))}
          </Section>
        ))}

      {d && nowCount === 0 && (
        <Card className="mb-6 px-6 py-10 text-center">
          <div className="text-[15px] font-medium">Allt är gjort</div>
          <p className="mx-auto mt-1 max-w-sm text-[13px] text-ink-2">Uppgifterna dyker upp här när det är dags. Återkommande uppgifter kommer tillbaka av sig själva.</p>
        </Card>
      )}

      {upcoming.length > 0 && (
        <section className="mb-6">
          <button
            type="button"
            onClick={() => setLater((x) => !x)}
            aria-expanded={later}
            className="mb-2 flex min-h-10 items-center gap-2 text-[13px] font-semibold text-ink-2 hover:text-ink"
          >
            <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden className={cx('transition-transform', later ? 'rotate-0' : '-rotate-90')}>
              <path d="M3 4.5 6 7.5 9 4.5" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
            Längre fram <span className="font-normal text-ink-3">{upcoming.length}</span>
          </button>
          {later && (
            <Card className="divide-y divide-line">
              {upcoming.map((t) => (
                <TaskRow key={t.id} t={t} today={today} showCompany={multiCompany} onDone={() => setCompleting(t)} />
              ))}
            </Card>
          )}
        </section>
      )}

      {d && d.recentlyDone.length > 0 && (
        <section className="mb-6">
          <h2 className="mb-2 text-[13px] font-semibold text-ink-2">
            Gjort senaste två veckorna <span className="font-normal text-ink-3">{d.recentlyDone.length}</span>
          </h2>
          <Card className="divide-y divide-line">
            {d.recentlyDone.map((c) => (
              <div key={c.id} className="flex items-start gap-3 px-4 py-3">
                <span className="mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full bg-good-soft text-good" aria-hidden>
                  <svg width="12" height="12" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M4.5 10.5l3.5 3.5 7.5-8" />
                  </svg>
                </span>
                <div className="min-w-0 flex-1">
                  <div className="text-[13.5px]">{c.title}</div>
                  <div className="text-[12px] text-ink-3">
                    {formatDate(c.doneDate)}
                    {c.propertyName ? ` · ${c.propertyName}` : ''}
                    {c.nextDue ? ` · nästa gång ${formatDate(c.nextDue)}` : ''}
                  </div>
                </div>
                <button className="min-h-8 shrink-0 text-[12.5px] text-ink-3 hover:text-bad" onClick={() => undo(c.taskId, c.id)}>
                  Ångra
                </button>
              </div>
            ))}
          </Card>
        </section>
      )}

      <CompleteDialog
        task={completing}
        base="/my-work/tasks"
        onClose={() => setCompleting(null)}
        onDone={(r) => {
          setCompleting(null);
          setFlash(r.nextDue && r.intervalCount ? `${r.title} är gjord. Nästa gång: ${formatDate(r.nextDue)}.` : `${r.title} är gjord.`);
          load();
        }}
      />
      {d && (
        <NewOwnTask
          open={creating}
          companies={d.canCreateIn}
          onClose={() => setCreating(false)}
          onSaved={() => {
            setCreating(false);
            load();
          }}
        />
      )}
    </>
  );
}

function Section({ title, count, tone, children }: { title: string; count: number; tone?: 'bad'; children: ReactNode }) {
  return (
    <section className="mb-6">
      <h2 className={cx('mb-2 text-[13px] font-semibold', tone === 'bad' && 'text-bad')}>
        {title} <span className="font-normal text-ink-3">{count}</span>
      </h2>
      <Card className="divide-y divide-line">{children}</Card>
    </section>
  );
}

function TaskRow({ t, today, showCompany, onDone }: { t: Task; today: string; showCompany: boolean; onDone: () => void }) {
  const place = [t.propertyName, t.objectNr, t.location].filter(Boolean).join(' · ');
  return (
    <div className="flex items-center gap-3 px-4 py-3">
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className="text-[14.5px] font-medium leading-snug">{t.title}</span>
          {t.priority === 'high' && <Badge tone="warn">Viktig</Badge>}
        </div>
        {(place || showCompany) && (
          <div className="mt-0.5 text-[13px] text-ink-2">
            {place}
            {showCompany ? `${place ? ' · ' : ''}${t.companyName}` : ''}
          </div>
        )}
        <div className={cx('mt-0.5 text-[12.5px]', t.status === 'overdue' ? 'font-medium text-bad' : 'text-ink-3')}>
          {relativeDay(t.nextDue, today)}
          {t.nextDue ? ` (${formatDate(t.nextDue)})` : ''} · {t.intervalLabel}
          {t.checklist.length ? ` · ${t.checklist.length} punkter` : ''}
        </div>
        {t.description && <p className="mt-1 line-clamp-2 text-[12.5px] text-ink-3">{t.description}</p>}
      </div>
      <button
        type="button"
        onClick={onDone}
        className="flex h-11 shrink-0 items-center gap-1.5 rounded-lg bg-surface px-3.5 text-[13.5px] font-medium text-ink shadow-card ring-1 ring-inset ring-line-strong transition-colors hover:bg-good-soft hover:text-good focus-visible:outline-2 focus-visible:outline-accent"
        aria-label={`Markera ${t.title} som gjord`}
      >
        <svg width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
          <path d="M4.5 10.5l3.5 3.5 7.5-8" />
        </svg>
        Klar
      </button>
    </div>
  );
}

function WorkOrderRow({ w, today, showCompany }: { w: MyWorkOrder; today: string; showCompany: boolean }) {
  const place = [w.propertyName, w.objectNr, w.location].filter(Boolean).join(' · ');
  return (
    <Link href={`/mina-uppgifter/arende/${w.id}`} className="flex items-center gap-3 px-4 py-3 hover:bg-subtle/60">
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className="text-[14.5px] font-medium leading-snug">{w.title}</span>
          {(w.priority === 'urgent' || w.priority === 'high') && <Badge tone={w.priority === 'urgent' ? 'bad' : 'warn'}>{w.priorityLabel}</Badge>}
          <Badge tone={w.status === 'in_progress' ? 'accent' : 'neutral'}>{w.statusLabel}</Badge>
        </div>
        <div className="mt-0.5 text-[13px] text-ink-2">
          Ärende {w.orderNr} · {place}
          {showCompany ? ` · ${w.companyName}` : ''}
        </div>
        {w.dueDate && (
          <div className={cx('mt-0.5 text-[12.5px]', w.overdue ? 'font-medium text-bad' : 'text-ink-3')}>
            Klart senast {formatDate(w.dueDate)} ({relativeDay(w.dueDate, today).toLowerCase()})
          </div>
        )}
      </div>
      <svg width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden className="shrink-0 text-ink-3">
        <path d="M8 5l5 5-5 5" />
      </svg>
    </Link>
  );
}

/** Egen uppgift, till exempel något man såg på en runda. Läggs på en själv. */
function NewOwnTask({
  open,
  companies,
  onClose,
  onSaved,
}: {
  open: boolean;
  companies: MyWork['canCreateIn'];
  onClose: () => void;
  onSaved: () => void;
}) {
  const [props, setProps] = useState<{ id: string; name: string; companyId: string; companyName: string }[] | null>(null);
  const [title, setTitle] = useState('');
  const [propertyId, setPropertyId] = useState('');
  const [companyId, setCompanyId] = useState('');
  const [nextDue, setNextDue] = useState('');
  const [description, setDescription] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    setTitle('');
    setPropertyId('');
    setCompanyId(companies.length === 1 ? companies[0].companyId : '');
    setNextDue('');
    setDescription('');
    setError(null);
    api<{ properties: typeof props }>('/my-work/options').then((r) => setProps(r.properties));
  }, [open, companies]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api('/my-work/tasks', {
        method: 'POST',
        body: { title, propertyId: propertyId || null, companyId: propertyId ? null : companyId || null, nextDue: nextDue || null, description: description || null },
      });
      onSaved();
    } catch (err) {
      const ae = err as ApiError;
      setError(ae.fields.length ? ae.fields.map((f) => f.message).join('. ') : ae.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onClose={onClose} title="Ny uppgift">
      <form onSubmit={submit} className="space-y-4">
        <Field label="Vad ska göras">
          <Input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Byt lysrör i trapphus B" required autoFocus />
        </Field>
        <Field label="Fastighet">
          <Select value={propertyId} onChange={(e) => setPropertyId(e.target.value)}>
            <option value="">Ingen särskild</option>
            {props?.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
                {companies.length > 1 ? ` (${p.companyName})` : ''}
              </option>
            ))}
          </Select>
        </Field>
        {!propertyId && companies.length > 1 && (
          <Field label="Bolag">
            <Select value={companyId} onChange={(e) => setCompanyId(e.target.value)} required>
              <option value="">Välj bolag</option>
              {companies.map((c) => (
                <option key={c.companyId} value={c.companyId}>
                  {c.companyName}
                </option>
              ))}
            </Select>
          </Field>
        )}
        <Field label="Senast" hint="Tomt = när du hinner">
          <Input type="date" value={nextDue} onChange={(e) => setNextDue(e.target.value)} />
        </Field>
        <Field label="Anteckning">
          <TextArea rows={3} value={description} onChange={(e) => setDescription(e.target.value)} />
        </Field>
        <ErrorNote message={error} />
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            Avbryt
          </Button>
          <Button type="submit" disabled={busy}>
            {busy ? 'Sparar…' : 'Lägg till'}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
