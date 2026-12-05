'use client';

import { FormEvent, useEffect, useState } from 'react';
import { Badge, Button, Dialog, ErrorNote, Field, Input, Select } from './ui';
import { TextArea } from './work-order-form';
import { ApiError, api, errorsOutside } from '@/lib/api';
import { todayIso } from '@/lib/format';
import { Task, TaskDetail, TaskOptions, UNIT_OPTIONS, Unit, statusTone } from '@/lib/tasks';

export function useTaskOptions(version = 0) {
  const [opts, setOpts] = useState<TaskOptions | null>(null);
  useEffect(() => {
    api<TaskOptions>('/tasks/options').then(setOpts).catch(() => setOpts({ properties: [], objects: [], users: [] }));
  }, [version]);
  return opts;
}

export function TaskStatusBadge({ t }: { t: Pick<Task, 'status' | 'statusLabel'> }) {
  return <Badge tone={statusTone(t.status)}>{t.statusLabel}</Badge>;
}

interface Values {
  title: string;
  propertyId: string;
  objectId: string;
  location: string;
  assigneeUserId: string;
  priority: 'normal' | 'high';
  recurring: boolean;
  intervalCount: string;
  intervalUnit: Unit;
  scheduleFrom: 'done' | 'due';
  nextDue: string;
  leadDays: string;
  checklist: string;
  description: string;
  active: boolean;
}

function initial(t?: Task | null): Values {
  return {
    title: t?.title ?? '',
    propertyId: t?.propertyId ?? '',
    objectId: t?.objectId ?? '',
    location: t?.location ?? '',
    assigneeUserId: t?.assigneeUserId ?? '',
    priority: t?.priority ?? 'normal',
    recurring: !!t?.intervalCount,
    intervalCount: t?.intervalCount ? String(t.intervalCount) : '1',
    intervalUnit: t?.intervalUnit ?? 'month',
    scheduleFrom: t?.scheduleFrom ?? 'done',
    nextDue: t?.nextDue ?? (t ? '' : todayIso()),
    leadDays: String(t?.leadDays ?? 7),
    checklist: (t?.checklist ?? []).join('\n'),
    description: t?.description ?? '',
    active: t?.active ?? true,
  };
}

/** Ny eller ändrad uppgift (förvaltaren). */
export function TaskForm({ task, onSaved, onCancel }: { task?: TaskDetail | null; onSaved: (t: TaskDetail) => void; onCancel: () => void }) {
  const opts = useTaskOptions();
  const [v, setV] = useState<Values>(() => initial(task));
  const [error, setError] = useState<string | null>(null);
  const [fields, setFields] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const set = (patch: Partial<Values>) => setV((x) => ({ ...x, ...patch }));
  const objects = (opts?.objects ?? []).filter((o) => o.propertyId === v.propertyId);
  const count = Number(v.intervalCount) || 1;
  const unit = UNIT_OPTIONS.find((u) => u.value === v.intervalUnit)!;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setFields({});
    const body = {
      title: v.title,
      propertyId: v.propertyId || null,
      objectId: v.objectId || null,
      location: v.location || null,
      assigneeUserId: v.assigneeUserId || null,
      priority: v.priority,
      intervalCount: v.recurring ? count : null,
      intervalUnit: v.recurring ? v.intervalUnit : null,
      scheduleFrom: v.scheduleFrom,
      nextDue: v.nextDue || null,
      leadDays: Number(v.leadDays) >= 0 ? Number(v.leadDays) : 7,
      checklist: v.checklist
        .split('\n')
        .map((s) => s.trim())
        .filter(Boolean),
      description: v.description || null,
      active: v.active,
    };
    try {
      const r = await api<TaskDetail>(task ? `/tasks/${task.id}` : '/tasks', { method: task ? 'PUT' : 'POST', body, companyId: task?.companyId });
      onSaved(r);
    } catch (err) {
      const ae = err as ApiError;
      setError(errorsOutside(ae, ['title', 'intervalCount', 'nextDue']));
      setFields(Object.fromEntries(ae.fields.map((f) => [f.path, f.message])));
    } finally {
      setBusy(false);
    }
  };

  if (!opts) return null;
  return (
    <form onSubmit={submit} className="space-y-4">
      <Field label="Vad ska göras" error={fields.title}>
        <Input value={v.title} onChange={(e) => set({ title: e.target.value })} placeholder="Byt batterier i Salto-låsen" required autoFocus />
      </Field>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label="Fastighet">
          <Select value={v.propertyId} onChange={(e) => set({ propertyId: e.target.value, objectId: '' })}>
            <option value="">Ingen särskild fastighet</option>
            {opts.properties.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Objekt" hint={v.propertyId && !objects.length ? 'Fastigheten har inga objekt' : undefined}>
          <Select value={v.objectId} onChange={(e) => set({ objectId: e.target.value })} disabled={!objects.length}>
            <option value="">Hela fastigheten</option>
            {objects.map((o) => (
              <option key={o.id} value={o.id}>
                {o.objectNr}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Plats" hint="Var på fastigheten, om det behövs">
          <Input value={v.location} onChange={(e) => set({ location: e.target.value })} placeholder="Alla entréer och garaget" />
        </Field>
        <Field label="Utförs av" hint={opts.users.some((u) => u.roleKey === 'caretaker') ? undefined : 'Lägg till vaktmästaren under Användare med rollen Fastighetsskötare'}>
          <Select value={v.assigneeUserId} onChange={(e) => set({ assigneeUserId: e.target.value })}>
            <option value="">Ingen än</option>
            {opts.users.map((u) => (
              <option key={u.id} value={u.id}>
                {u.name} ({u.roleName.toLowerCase()})
              </option>
            ))}
          </Select>
        </Field>
      </div>

      <fieldset className="space-y-3 rounded-lg border border-line p-3 sm:p-4">
        <legend className="px-1 text-[12.5px] font-medium text-ink-2">Hur ofta</legend>
        <div className="flex flex-wrap gap-2">
          {[
            { k: false, label: 'En gång' },
            { k: true, label: 'Återkommande' },
          ].map((o) => (
            <button
              key={o.label}
              type="button"
              onClick={() => set({ recurring: o.k })}
              aria-pressed={v.recurring === o.k}
              className={`h-8 rounded-md px-3 text-[13px] font-medium ring-1 ring-inset transition-colors ${
                v.recurring === o.k ? 'bg-accent-soft text-accent ring-accent/40' : 'text-ink-2 ring-line-strong hover:bg-subtle'
              }`}
            >
              {o.label}
            </button>
          ))}
        </div>
        {v.recurring && (
          <div className="flex flex-wrap items-end gap-2">
            <span className="pb-1.5 text-[13px] text-ink-2">Var</span>
            <div className="w-20">
              <Input type="number" min={1} max={366} value={v.intervalCount} onChange={(e) => set({ intervalCount: e.target.value })} aria-label="Antal" />
            </div>
            <div className="w-32">
              <Select value={v.intervalUnit} onChange={(e) => set({ intervalUnit: e.target.value as Unit })} aria-label="Enhet">
                {UNIT_OPTIONS.map((u) => (
                  <option key={u.value} value={u.value}>
                    {count === 1 ? u.one : u.many}
                  </option>
                ))}
              </Select>
            </div>
            {fields.intervalCount && <span className="pb-1.5 text-[12px] text-bad">{fields.intervalCount}</span>}
          </div>
        )}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label={v.recurring ? 'Nästa gång' : 'Senast'} error={fields.nextDue} hint={v.recurring ? undefined : 'Tomt = så snart det går'}>
            <Input type="date" value={v.nextDue} onChange={(e) => set({ nextDue: e.target.value })} required={v.recurring} />
          </Field>
          <Field label="Visas i listan dagar innan" hint="När uppgiften dyker upp under Att göra">
            <Input type="number" min={0} max={365} value={v.leadDays} onChange={(e) => set({ leadDays: e.target.value })} />
          </Field>
        </div>
        {v.recurring && (
          <Field label="Nästa datum räknas från">
            <Select value={v.scheduleFrom} onChange={(e) => set({ scheduleFrom: e.target.value as 'done' | 'due' })}>
              <option value="done">Dagen den görs (byt batterier 10 månader efter senaste bytet)</option>
              <option value="due">Planerat datum (fasta dagar, till exempel varje måndag)</option>
            </Select>
          </Field>
        )}
      </fieldset>

      <Field label="Checklista" hint="En punkt per rad, till exempel varje dörr. Bockas av när uppgiften görs.">
        <TextArea rows={4} value={v.checklist} onChange={(e) => set({ checklist: e.target.value })} placeholder={'Port 1\nPort 2\nGaraget'} />
      </Field>
      <Field label="Beskrivning">
        <TextArea rows={3} value={v.description} onChange={(e) => set({ description: e.target.value })} placeholder="Batterityp, var nyckeln finns, vem som ska kontaktas" />
      </Field>
      <div className="flex flex-wrap gap-x-5 gap-y-2">
        <label className="flex items-center gap-2 text-[13px]">
          <input type="checkbox" checked={v.priority === 'high'} onChange={(e) => set({ priority: e.target.checked ? 'high' : 'normal' })} />
          Viktig
        </label>
        {task && (
          <label className="flex items-center gap-2 text-[13px]">
            <input type="checkbox" checked={v.active} onChange={(e) => set({ active: e.target.checked })} />
            Aktiv (avbocka för att pausa)
          </label>
        )}
      </div>
      {v.recurring && (
        <p className="text-[12.5px] text-ink-3">
          {count === 1 ? `Varje ${unit.one}` : `Var ${count}:${count % 10 <= 2 && count % 10 > 0 && count % 100 !== 11 && count % 100 !== 12 ? 'a' : 'e'} ${unit.one}`}
          {v.nextDue ? `, första gången ${v.nextDue}` : ''}.
        </p>
      )}
      <ErrorNote message={error} />
      <div className="flex justify-end gap-2">
        <Button type="button" variant="secondary" onClick={onCancel}>
          Avbryt
        </Button>
        <Button type="submit" disabled={busy}>
          {busy ? 'Sparar…' : task ? 'Spara' : 'Lägg upp uppgiften'}
        </Button>
      </div>
    </form>
  );
}

/**
 * Bocka av: datum, checklista och anteckning. Används både av förvaltaren och
 * av fastighetsskötaren (base = '/tasks' eller '/my-work/tasks').
 */
export function CompleteDialog({
  task,
  base,
  onClose,
  onDone,
}: {
  task: Task | null;
  base: '/tasks' | '/my-work/tasks';
  onClose: () => void;
  onDone: (t: TaskDetail) => void;
}) {
  const [date, setDate] = useState(todayIso());
  const [note, setNote] = useState('');
  const [checks, setChecks] = useState<boolean[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setDate(todayIso());
    setNote('');
    setChecks((task?.checklist ?? []).map(() => true));
    setError(null);
  }, [task]);

  if (!task) return null;
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const r = await api<TaskDetail>(`${base}/${task.id}/complete`, {
        method: 'POST',
        body: { doneDate: date, note: note || null, checklist: task.checklist.map((text, i) => ({ text, done: !!checks[i] })) },
        companyId: base === '/tasks' ? task.companyId : undefined,
      });
      onDone(r);
    } catch (err) {
      setError((err as ApiError).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open onClose={onClose} title="Markera som gjord">
      <form onSubmit={submit} className="space-y-4">
        <div>
          <div className="text-[14px] font-medium">{task.title}</div>
          <div className="text-[12.5px] text-ink-3">
            {[task.propertyName, task.location].filter(Boolean).join(' · ') || task.companyName}
          </div>
        </div>
        {task.checklist.length > 0 && (
          <fieldset className="space-y-1">
            <legend className="mb-1 text-[12.5px] font-medium text-ink-2">Checklista</legend>
            {task.checklist.map((text, i) => (
              <label key={i} className="flex min-h-10 items-center gap-3 rounded-md px-2 text-[14px] hover:bg-subtle">
                <input
                  type="checkbox"
                  className="size-5 accent-[var(--color-accent)]"
                  checked={!!checks[i]}
                  onChange={(e) => setChecks((c) => c.map((x, j) => (j === i ? e.target.checked : x)))}
                />
                {text}
              </label>
            ))}
          </fieldset>
        )}
        <Field label="Gjord den">
          <Input type="date" value={date} max={todayIso()} onChange={(e) => setDate(e.target.value)} required />
        </Field>
        <Field label="Anteckning" hint="Frivilligt, till exempel vad som behövs nästa gång">
          <TextArea rows={3} value={note} onChange={(e) => setNote(e.target.value)} />
        </Field>
        {task.intervalCount ? (
          <p className="text-[12.5px] text-ink-3">{task.intervalLabel}. Nästa datum räknas fram när du sparar.</p>
        ) : null}
        <ErrorNote message={error} />
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            Avbryt
          </Button>
          <Button type="submit" disabled={busy}>
            {busy ? 'Sparar…' : 'Klart'}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
