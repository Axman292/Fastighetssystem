'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { CompleteDialog, TaskForm, TaskStatusBadge, useTaskOptions } from '@/components/tasks';
import { Button, Card, Dialog, Input, PageHeader, Select, Stat, Tabs, cx } from '@/components/ui';
import { api } from '@/lib/api';
import { todayIso } from '@/lib/format';
import { useSession } from '@/lib/session';
import { Task, TaskSummary, relativeDay } from '@/lib/tasks';
import { useUrlTab } from '@/lib/url-tab';

type Tab = 'todo' | 'upcoming' | 'all';
const TABS = ['todo', 'upcoming', 'all'] as const;

/** Uppgifter i förvaltningen: vad som ska göras, av vem och hur ofta. */
export default function TasksPage() {
  const router = useRouter();
  const { active, can, version } = useSession();
  const [tab, setTab] = useState<Tab>('todo');
  useUrlTab(setTab, TABS);
  const opts = useTaskOptions(version);
  const [rows, setRows] = useState<Task[] | null>(null);
  const [sum, setSum] = useState<TaskSummary | null>(null);
  const [q, setQ] = useState('');
  const [assignee, setAssignee] = useState('');
  const [propertyId, setPropertyId] = useState('');
  const [creating, setCreating] = useState(false);
  const [completing, setCompleting] = useState<Task | null>(null);
  const [reload, setReload] = useState(0);

  useEffect(() => {
    api<TaskSummary>('/tasks/summary').then(setSum);
  }, [version, reload]);

  useEffect(() => {
    const p = new URLSearchParams({ status: tab });
    if (q.trim()) p.set('q', q.trim());
    if (assignee) p.set('assigneeUserId', assignee);
    if (propertyId) p.set('propertyId', propertyId);
    const t = setTimeout(() => api<Task[]>(`/tasks?${p}`).then(setRows), q ? 200 : 0);
    return () => clearTimeout(t);
  }, [tab, q, assignee, propertyId, version, reload]);

  const canWrite = !!active && can('task.manage');
  const today = todayIso();

  return (
    <>
      <PageHeader
        title="Uppgifter"
        description={`Att göra-listor för vaktmästare och förvaltare: engångsjobb och återkommande underhåll${active ? ` i ${active.companyName}` : ' i hela koncernen'}. Den som har en uppgift ser den under Mina uppgifter.`}
        actions={canWrite && <Button onClick={() => setCreating(true)}>Ny uppgift</Button>}
      />
      <div className="mb-6 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Försenade" value={sum?.overdue ?? '–'} sub="efter sitt datum" />
        <Stat label="Att göra nu" value={sum?.todo ?? '–'} sub="försenade, snart eller utan datum" />
        <Stat label="Återkommande" value={sum?.recurring ?? '–'} sub={sum ? `${sum.upcoming} längre fram` : undefined} />
        <Stat label="Gjorda senaste 30 dagarna" value={sum?.doneLast30 ?? '–'} sub={sum?.unassigned ? `${sum.unassigned} saknar utförare` : 'alla har en utförare'} />
      </div>

      <Tabs
        tabs={[
          { key: 'todo', label: 'Att göra', count: sum?.todo },
          { key: 'upcoming', label: 'Längre fram', count: sum?.upcoming },
          { key: 'all', label: 'Alla uppgifter' },
        ]}
        value={tab}
        onChange={setTab}
      />

      <div className="mb-4 flex flex-wrap gap-2">
        <Input className="max-w-xs" placeholder="Sök på uppgift, plats eller fastighet" value={q} onChange={(e) => setQ(e.target.value)} />
        {opts && opts.users.length > 0 && (
          <Select className="max-w-[220px]" value={assignee} onChange={(e) => setAssignee(e.target.value)} aria-label="Utförs av">
            <option value="">Alla personer</option>
            <option value="none">Ingen utförare</option>
            {opts.users.map((u) => (
              <option key={u.id} value={u.id}>
                {u.name}
              </option>
            ))}
          </Select>
        )}
        <Select className="max-w-[220px]" value={propertyId} onChange={(e) => setPropertyId(e.target.value)} aria-label="Fastighet">
          <option value="">Alla fastigheter</option>
          {opts?.properties.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </Select>
      </div>

      {rows && rows.length === 0 ? (
        <Card className="px-6 py-12 text-center">
          <div className="text-[14px] font-medium">{tab === 'todo' ? 'Inget att göra just nu' : 'Inga uppgifter'}</div>
          <p className="mx-auto mt-1 max-w-md text-[13px] text-ink-2">
            {tab === 'todo'
              ? 'Uppgifterna dyker upp här när det närmar sig deras datum.'
              : 'Lägg upp en uppgift, till exempel Byt batterier i Salto-låsen var 10:e månad, och välj vem som ska göra den.'}
          </p>
        </Card>
      ) : (
        <Card className="divide-y divide-line">
          {rows?.map((t) => (
            <div key={t.id} className="flex items-start gap-3 px-4 py-3 hover:bg-subtle/60 sm:gap-4 sm:px-5">
              <div className="w-[84px] shrink-0 pt-0.5 text-[12.5px] tabular text-ink-3 sm:w-[96px]">
                <div className={cx(t.status === 'overdue' && 'font-medium text-bad')}>{t.done ? 'Klar' : relativeDay(t.nextDue, today)}</div>
                {t.nextDue && <div className="text-[11.5px]">{t.nextDue}</div>}
              </div>
              <Link href={`/uppgifter/${t.id}`} className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-[13.5px] font-medium">{t.title}</span>
                  <TaskStatusBadge t={t} />
                  {t.priority === 'high' && <span className="text-[11.5px] font-medium text-warn">Viktig</span>}
                </div>
                <div className="mt-0.5 text-[12.5px] text-ink-2">
                  {[t.propertyName, t.objectNr, t.location].filter(Boolean).join(' · ') || 'Ingen särskild fastighet'}
                  {!active ? ` · ${t.companyName}` : ''}
                </div>
                <div className="mt-0.5 text-[12px] text-ink-3">
                  {t.intervalLabel} · {t.assigneeName ?? 'Ingen utförare'}
                </div>
              </Link>
              {can('task.manage', t.companyId) && !t.done && t.active && (
                <Button variant="secondary" size="sm" onClick={() => setCompleting(t)} className="shrink-0">
                  Gjord
                </Button>
              )}
            </div>
          ))}
        </Card>
      )}

      <Dialog open={creating} onClose={() => setCreating(false)} title="Ny uppgift" wide>
        <TaskForm onCancel={() => setCreating(false)} onSaved={(t) => router.push(`/uppgifter/${t.id}`)} />
      </Dialog>
      <CompleteDialog
        task={completing}
        base="/tasks"
        onClose={() => setCompleting(null)}
        onDone={() => {
          setCompleting(null);
          setReload((n) => n + 1);
        }}
      />
    </>
  );
}
