'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { use, useCallback, useEffect, useState } from 'react';
import { CompleteDialog, TaskForm, TaskStatusBadge } from '@/components/tasks';
import { Button, Card, ErrorNote, PageHeader, formatDateTime } from '@/components/ui';
import { ApiError, api } from '@/lib/api';
import { formatDate } from '@/lib/format';
import { useSession } from '@/lib/session';
import { TaskDetail } from '@/lib/tasks';

export default function TaskPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const router = useRouter();
  const { can } = useSession();
  const [t, setT] = useState<TaskDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [completing, setCompleting] = useState(false);

  const load = useCallback(() => {
    api<TaskDetail>(`/tasks/${id}`).then(setT).catch((e: ApiError) => setError(e.message));
  }, [id]);
  useEffect(load, [load]);

  if (!t) return error ? <ErrorNote message={error} /> : null;
  const write = can('task.manage', t.companyId);

  if (editing) {
    return (
      <>
        <PageHeader title={`Ändra ${t.title}`} />
        <Card className="max-w-2xl px-4 py-5 sm:px-6">
          <TaskForm
            task={t}
            onCancel={() => setEditing(false)}
            onSaved={(r) => {
              setT(r);
              setEditing(false);
            }}
          />
        </Card>
      </>
    );
  }

  const undo = async (completionId: string) => {
    setError(null);
    try {
      setT(await api<TaskDetail>(`/tasks/${t.id}/completions/${completionId}`, { method: 'DELETE', companyId: t.companyId }));
    } catch (e) {
      setError((e as ApiError).message);
    }
  };

  const remove = async () => {
    if (!window.confirm(`Ta bort uppgiften ${t.title} och hela dess historik?`)) return;
    try {
      await api(`/tasks/${t.id}`, { method: 'DELETE', companyId: t.companyId });
      router.push('/uppgifter?tab=all');
    } catch (e) {
      setError((e as ApiError).message);
    }
  };

  const facts: [string, React.ReactNode][] = [
    ['Status', <TaskStatusBadge key="s" t={t} />],
    ['Hur ofta', t.intervalLabel + (t.intervalCount ? (t.scheduleFrom === 'due' ? ', fasta dagar' : ', räknat från senaste gången') : '')],
    [t.intervalCount ? 'Nästa gång' : 'Senast', t.nextDue ? formatDate(t.nextDue) : t.done ? 'Gjord' : 'Så snart det går'],
    ['Senast gjord', t.lastDone ? formatDate(t.lastDone) : 'Aldrig'],
    ['Utförs av', t.assigneeName ?? 'Ingen än'],
    ['Fastighet', t.propertyId ? <Link key="p" href={`/fastigheter/${t.propertyId}`} className="text-accent hover:underline">{t.propertyName}</Link> : 'Ingen särskild'],
    ['Objekt', t.objectNr ?? '–'],
    ['Plats', t.location ?? '–'],
    ['Visas i listan', `${t.leadDays} dagar innan`],
    ['Bolag', t.companyName],
  ];

  return (
    <>
      <PageHeader
        eyebrow={<Link href="/uppgifter">Uppgifter</Link>}
        title={t.title}
        description={t.description ?? undefined}
        actions={
          write && (
            <>
              <Button variant="danger" onClick={remove}>
                Ta bort
              </Button>
              <Button variant="secondary" onClick={() => setEditing(true)}>
                Ändra
              </Button>
              {!t.done && t.active && <Button onClick={() => setCompleting(true)}>Markera som gjord</Button>}
            </>
          )
        }
      />
      <ErrorNote message={error} />
      <div className="mt-4 grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_340px]">
        <div className="space-y-4">
          {t.checklist.length > 0 && (
            <Card className="px-5 py-4">
              <h2 className="mb-2 text-[13px] font-semibold">Checklista</h2>
              <ul className="list-disc space-y-1 pl-5 text-[13.5px]">
                {t.checklist.map((c, i) => (
                  <li key={i}>{c}</li>
                ))}
              </ul>
            </Card>
          )}
          <Card>
            <h2 className="border-b border-line px-5 py-3 text-[13px] font-semibold">
              Historik <span className="font-normal text-ink-3">{t.completions.length}</span>
            </h2>
            {t.completions.length === 0 ? (
              <p className="px-5 py-6 text-[13px] text-ink-3">Inte gjord än.</p>
            ) : (
              <ul className="divide-y divide-line">
                {t.completions.map((c, i) => (
                  <li key={c.id} className="px-5 py-3">
                    <div className="flex flex-wrap items-baseline justify-between gap-2">
                      <div className="text-[13.5px] font-medium">
                        {formatDate(c.doneDate)} <span className="font-normal text-ink-2">av {c.doneByName ?? 'okänd'}</span>
                      </div>
                      {i === 0 && write && (
                        <button className="text-[12.5px] text-ink-3 hover:text-bad" onClick={() => undo(c.id)}>
                          Ångra
                        </button>
                      )}
                    </div>
                    {c.note && <p className="mt-1 whitespace-pre-wrap text-[13px] text-ink-2">{c.note}</p>}
                    {c.checklist.length > 0 && (
                      <div className="mt-1 text-[12.5px] text-ink-3">
                        {c.checklist.filter((x) => x.done).length} av {c.checklist.length} punkter
                        {c.checklist.some((x) => !x.done) && `. Inte gjort: ${c.checklist.filter((x) => !x.done).map((x) => x.text).join(', ')}`}
                      </div>
                    )}
                    <div className="mt-0.5 text-[12px] text-ink-3">
                      {c.dueDate && `Planerad ${c.dueDate}. `}
                      {c.nextDue ? `Nästa gång ${c.nextDue}.` : ''} Registrerad {formatDateTime(c.createdAt)}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>
        <Card className="h-fit px-5 py-4">
          <dl className="space-y-2.5 text-[13px]">
            {facts.map(([k, v]) => (
              <div key={k} className="flex justify-between gap-4">
                <dt className="text-ink-3">{k}</dt>
                <dd className="min-w-0 text-right [overflow-wrap:anywhere]">{v}</dd>
              </div>
            ))}
          </dl>
        </Card>
      </div>
      <CompleteDialog
        task={completing ? t : null}
        base="/tasks"
        onClose={() => setCompleting(false)}
        onDone={(r) => {
          setT(r);
          setCompleting(false);
        }}
      />
    </>
  );
}
