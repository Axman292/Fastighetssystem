'use client';

import Link from 'next/link';
import { FormEvent, useEffect, useMemo, useState } from 'react';
import { Badge, Button, Dialog, ErrorNote, Field, Input, Select, Table, Td, cx } from './ui';
import { TextArea } from './work-order-form';
import { api, ApiError } from '@/lib/api';
import {
  CHECK_LABEL,
  CheckResult,
  ComplianceDetail,
  ComplianceItem,
  ComplianceOptions,
  RESULT_LABEL,
  STATUS_TONE,
  intervalLabel,
} from '@/lib/compliance';
import { todayIso } from '@/lib/format';

export function useComplianceOptions(version?: number) {
  const [opts, setOpts] = useState<ComplianceOptions | null>(null);
  useEffect(() => {
    api<ComplianceOptions>('/compliance/options').then(setOpts);
  }, [version]);
  return opts;
}

function addMonthsIso(iso: string, months: number): string {
  const [y, m, d] = iso.split('-').map(Number);
  const first = new Date(Date.UTC(y, m - 1 + months, 1));
  const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  first.setUTCDate(Math.min(d, last));
  return first.toISOString().slice(0, 10);
}

export function addDaysIso(iso: string, days: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export function StatusBadge({ item }: { item: Pick<ComplianceItem, 'status' | 'statusLabel' | 'openRemarks'> }) {
  return (
    <span className="inline-flex flex-wrap gap-1">
      <Badge tone={STATUS_TONE[item.status]}>{item.statusLabel}</Badge>
      {item.openRemarks > 0 && <Badge tone="warn">{item.openRemarks === 1 ? '1 anmärkning' : `${item.openRemarks} anmärkningar`}</Badge>}
    </span>
  );
}

// ---------------------------------------------------------------------
// Lista med krav (används på översikten och på fastigheten)
// ---------------------------------------------------------------------

export function ItemTable({ rows, showProperty = true, showCompany = false, empty }: { rows: ComplianceItem[]; showProperty?: boolean; showCompany?: boolean; empty?: string }) {
  return (
    <Table
      head={['Kontroll', ...(showCompany ? ['Bolag'] : []), ...(showProperty ? ['Fastighet'] : []), 'Intervall', 'Senast', 'Nästa', 'Status', 'Ansvarig']}
      empty={empty ?? 'Inga krav här.'}
    >
      {rows.map((r) => (
        <tr key={r.id}>
          <Td className="font-medium">
            <Link href={`/myndighetskrav/${r.id}`} className="hover:text-accent">
              {r.name}
            </Link>
            <div className="text-[12px] font-normal text-ink-3">
              {r.categoryLabel} · {r.kind === 'self' ? 'Egenkontroll' : 'Extern besiktning'}
            </div>
          </Td>
          {showCompany && <Td className="text-ink-2">{r.companyName}</Td>}
          {showProperty && (
            <Td className="text-ink-2">
              <Link href={`/fastigheter/${r.propertyId}?flik=myndighetskrav`} className="hover:text-accent">
                {r.propertyName}
              </Link>
              {r.buildingName && <div className="text-[12px] text-ink-3">{r.buildingName}</div>}
            </Td>
          )}
          <Td className="text-ink-2" sortValue={r.intervalMonths ?? 9999}>
            {intervalLabel(r.intervalMonths)}
          </Td>
          <Td className="tabular text-ink-2" sortValue={r.lastDone ?? ''}>
            {r.lastDone ?? '–'}
            {r.lastResult && r.lastResult !== 'approved' && <div className="text-[12px] text-warn">{RESULT_LABEL[r.lastResult].label}</div>}
          </Td>
          <Td className={cx('tabular', r.status === 'overdue' ? 'text-bad' : 'text-ink-2')} sortValue={r.nextDue ?? '0000'}>
            {r.nextDue ?? '–'}
          </Td>
          <Td sortValue={{ overdue: 0, due: 1, no_date: 2, ok: 3, done: 4, inactive: 5 }[r.status]}>
            <StatusBadge item={r} />
          </Td>
          <Td className="text-ink-2">{r.responsibleName ?? <span className="text-ink-3">–</span>}</Td>
        </tr>
      ))}
    </Table>
  );
}

// ---------------------------------------------------------------------
// Formulär för ett krav
// ---------------------------------------------------------------------

interface Values {
  templateKey: string;
  propertyId: string;
  buildingId: string;
  name: string;
  category: string;
  kind: string;
  intervalMonths: string;
  leadDays: string;
  lastDone: string;
  nextDue: string;
  responsibleUserId: string;
  supplierId: string;
  description: string;
  checklist: string;
  notes: string;
  active: boolean;
}

function initial(d?: ComplianceDetail | null, propertyId?: string): Values {
  return {
    templateKey: d?.templateKey ?? '',
    propertyId: d?.propertyId ?? propertyId ?? '',
    buildingId: d?.buildingId ?? '',
    name: d?.name ?? '',
    category: d?.category ?? 'other',
    kind: d?.kind ?? 'external',
    intervalMonths: d?.intervalMonths ? String(d.intervalMonths) : d ? '' : '12',
    leadDays: String(d?.leadDays ?? 60),
    lastDone: d?.lastDone ?? '',
    nextDue: d?.nextDue ?? '',
    responsibleUserId: d?.responsibleUserId ?? '',
    supplierId: d?.supplierId ?? '',
    description: d?.description ?? '',
    checklist: (d?.checklist ?? []).join('\n'),
    notes: d?.notes ?? '',
    active: d?.active ?? true,
  };
}

export function ItemForm({
  initial: item,
  propertyId,
  onSaved,
  onCancel,
}: {
  initial?: ComplianceDetail | null;
  propertyId?: string;
  onSaved: (id: string) => void;
  onCancel: () => void;
}) {
  const opts = useComplianceOptions();
  const [v, setV] = useState<Values>(() => initial(item, propertyId));
  const [error, setError] = useState<string | null>(null);
  const [fields, setFields] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const set = (patch: Partial<Values>) => setV((x) => ({ ...x, ...patch }));
  const buildings = (opts?.buildings ?? []).filter((b) => b.propertyId === v.propertyId);
  const interval = Number(v.intervalMonths) || null;
  const computed = !v.nextDue && v.lastDone && interval ? addMonthsIso(v.lastDone, interval) : null;

  const pickTemplate = (key: string) => {
    const t = opts?.templates.find((x) => x.key === key);
    if (!t) return set({ templateKey: '' });
    set({
      templateKey: key,
      name: t.name,
      category: t.category,
      kind: t.kind,
      intervalMonths: t.intervalMonths ? String(t.intervalMonths) : '',
      leadDays: String(t.leadDays),
      description: t.description,
      checklist: t.checklist.join('\n'),
    });
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setFields({});
    const body = {
      ...(item ? {} : { templateKey: v.templateKey || null }),
      propertyId: v.propertyId,
      buildingId: v.buildingId || null,
      name: v.name,
      category: v.category,
      kind: v.kind,
      intervalMonths: interval,
      leadDays: Number(v.leadDays) || 60,
      lastDone: v.lastDone || null,
      nextDue: v.nextDue || computed || null,
      responsibleUserId: v.responsibleUserId || null,
      supplierId: v.supplierId || null,
      description: v.description || null,
      checklist: v.checklist
        .split('\n')
        .map((s) => s.trim())
        .filter(Boolean),
      notes: v.notes || null,
      active: v.active,
    };
    try {
      const r = await api<ComplianceDetail>(item ? `/compliance/items/${item.id}` : '/compliance/items', {
        method: item ? 'PUT' : 'POST',
        body,
        companyId: item?.companyId,
      });
      onSaved(r.id);
    } catch (err) {
      const ae = err as ApiError;
      setError(ae.message);
      setFields(Object.fromEntries(ae.fields.map((f) => [f.path, f.message])));
    } finally {
      setBusy(false);
    }
  };

  if (!opts) return null;
  return (
    <form onSubmit={submit} className="space-y-4">
      {!item && (
        <Field label="Utgå från en mall" hint="Fyller i namn, intervall, beskrivning och checklista. Allt går att ändra.">
          <Select value={v.templateKey} onChange={(e) => pickTemplate(e.target.value)}>
            <option value="">Ingen mall, eget krav</option>
            {opts.templates.map((t) => (
              <option key={t.key} value={t.key}>
                {t.name} ({intervalLabel(t.intervalMonths).toLowerCase()})
              </option>
            ))}
          </Select>
        </Field>
      )}
      <div className="grid grid-cols-2 gap-3">
        <Field label="Fastighet" error={fields.propertyId}>
          <Select value={v.propertyId} onChange={(e) => set({ propertyId: e.target.value, buildingId: '' })} required>
            <option value="">Välj fastighet</option>
            {opts.properties.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name} ({p.designation})
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Byggnad" hint={buildings.length ? undefined : 'Fastigheten har inga byggnader registrerade'}>
          <Select value={v.buildingId} onChange={(e) => set({ buildingId: e.target.value })} disabled={!buildings.length}>
            <option value="">Hela fastigheten</option>
            {buildings.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name}
              </option>
            ))}
          </Select>
        </Field>
      </div>
      <Field label="Vad ska kontrolleras" error={fields.name}>
        <Input value={v.name} onChange={(e) => set({ name: e.target.value })} placeholder="OVK, obligatorisk ventilationskontroll" required />
      </Field>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Kategori">
          <Select value={v.category} onChange={(e) => set({ category: e.target.value })}>
            {opts.categories.map((c) => (
              <option key={c.value} value={c.value}>
                {c.label}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Typ">
          <Select value={v.kind} onChange={(e) => set({ kind: e.target.value })}>
            {opts.kinds.map((k) => (
              <option key={k.value} value={k.value}>
                {k.label}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Intervall (månader)" hint={interval ? intervalLabel(interval) : 'Tomt = görs en gång'} error={fields.intervalMonths}>
          <Input type="number" min={1} max={240} value={v.intervalMonths} onChange={(e) => set({ intervalMonths: e.target.value })} />
        </Field>
        <Field label="Påminn dagar innan" hint="När kontrollen dyker upp under Att göra">
          <Input type="number" min={1} max={730} value={v.leadDays} onChange={(e) => set({ leadDays: e.target.value })} />
        </Field>
        <Field label="Senast utförd" error={fields.lastDone}>
          <Input type="date" value={v.lastDone} onChange={(e) => set({ lastDone: e.target.value })} />
        </Field>
        <Field label="Nästa gång" hint={computed ? `Räknas fram: ${computed}` : undefined} error={fields.nextDue}>
          <Input type="date" value={v.nextDue} onChange={(e) => set({ nextDue: e.target.value })} />
        </Field>
        <Field label="Ansvarig">
          <Select value={v.responsibleUserId} onChange={(e) => set({ responsibleUserId: e.target.value })}>
            <option value="">Ingen</option>
            {opts.users.map((u) => (
              <option key={u.id} value={u.id}>
                {u.name}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Utförare (leverantör)">
          <Select value={v.supplierId} onChange={(e) => set({ supplierId: e.target.value })}>
            <option value="">Ingen vald</option>
            {opts.suppliers.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </Select>
        </Field>
      </div>
      <Field label="Checklista" hint="En punkt per rad. Bockas av när kontrollen registreras.">
        <TextArea rows={5} value={v.checklist} onChange={(e) => set({ checklist: e.target.value })} />
      </Field>
      <Field label="Beskrivning och lagkrav">
        <TextArea rows={3} value={v.description} onChange={(e) => set({ description: e.target.value })} />
      </Field>
      <Field label="Anteckningar">
        <TextArea rows={2} value={v.notes} onChange={(e) => set({ notes: e.target.value })} placeholder="Till exempel var nyckeln till fläktrummet finns" />
      </Field>
      {item && (
        <label className="flex items-center gap-2 text-[13px]">
          <input type="checkbox" checked={v.active} onChange={(e) => set({ active: e.target.checked })} />
          Aktivt krav (avbocka när det inte längre gäller, till exempel när hissen tagits bort)
        </label>
      )}
      <ErrorNote message={error} />
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" onClick={onCancel}>
          Avbryt
        </Button>
        <Button type="submit" disabled={busy}>
          {item ? 'Spara' : 'Lägg till krav'}
        </Button>
      </div>
    </form>
  );
}

// ---------------------------------------------------------------------
// Lägg till standardkontroller på flera fastigheter
// ---------------------------------------------------------------------

export function StandardDialog({ open, onClose, onDone, propertyId }: { open: boolean; onClose: () => void; onDone: () => void; propertyId?: string }) {
  const opts = useComplianceOptions(open ? 1 : 0);
  const [props, setProps] = useState<string[]>(propertyId ? [propertyId] : []);
  const [keys, setKeys] = useState<string[]>(['ovk', 'sba', 'elrevision', 'radon', 'energideklaration']);
  const [responsible, setResponsible] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (open) {
      setResult(null);
      setError(null);
      if (propertyId) setProps([propertyId]);
    }
  }, [open, propertyId]);

  const toggle = (list: string[], v: string) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);
  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ created: number; skipped: number }>('/compliance/standard', {
        method: 'POST',
        body: { propertyIds: props, templateKeys: keys, responsibleUserId: responsible || null },
      });
      setResult(
        `${r.created} ${r.created === 1 ? 'krav lades till' : 'krav lades till'}${r.skipped ? `, ${r.skipped} fanns redan och hoppades över` : ''}. ` +
          'Fyll i när kontrollerna senast gjordes, så räknas nästa datum fram.',
      );
      onDone();
    } catch (e) {
      setError((e as ApiError).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onClose={onClose} title="Lägg till standardkontroller" wide>
      {!opts ? null : result ? (
        <div className="space-y-4">
          <p className="text-[13.5px]">{result}</p>
          <div className="flex justify-end">
            <Button onClick={onClose}>Klar</Button>
          </div>
        </div>
      ) : (
        <div className="space-y-4">
          <p className="text-[13px] text-ink-2">
            Välj fastigheter och vilka kontroller de ska ha. Datum för senaste OVK och energideklaration hämtas från fliken Teknik och underhåll när de finns.
          </p>
          {!propertyId && (
            <div>
              <div className="mb-1.5 flex items-center justify-between text-[12.5px] font-medium text-ink-2">
                Fastigheter
                <button type="button" className="text-[12px] text-accent hover:underline" onClick={() => setProps(props.length === opts.properties.length ? [] : opts.properties.map((p) => p.id))}>
                  {props.length === opts.properties.length ? 'Ingen' : 'Alla'}
                </button>
              </div>
              <div className="grid max-h-40 grid-cols-2 gap-1 overflow-y-auto rounded-md border border-line p-2 text-[13px]">
                {opts.properties.map((p) => (
                  <label key={p.id} className="flex items-center gap-2">
                    <input type="checkbox" checked={props.includes(p.id)} onChange={() => setProps(toggle(props, p.id))} />
                    <span className="truncate">{p.name}</span>
                  </label>
                ))}
              </div>
            </div>
          )}
          <div>
            <div className="mb-1.5 text-[12.5px] font-medium text-ink-2">Kontroller</div>
            <div className="divide-y divide-line rounded-md border border-line">
              {opts.templates.map((t) => (
                <label key={t.key} className="flex items-start gap-2.5 px-3 py-2 text-[13px]">
                  <input type="checkbox" className="mt-0.5" checked={keys.includes(t.key)} onChange={() => setKeys(toggle(keys, t.key))} />
                  <span className="min-w-0 flex-1">
                    <span className="font-medium">{t.name}</span>
                    <span className="text-ink-3">
                      {' '}
                      · {intervalLabel(t.intervalMonths).toLowerCase()} · {t.kind === 'self' ? 'egenkontroll' : 'extern besiktning'}
                    </span>
                  </span>
                </label>
              ))}
            </div>
          </div>
          <Field label="Ansvarig för kontrollerna">
            <Select value={responsible} onChange={(e) => setResponsible(e.target.value)}>
              <option value="">Ingen just nu</option>
              {opts.users.map((u) => (
                <option key={u.id} value={u.id}>
                  {u.name}
                </option>
              ))}
            </Select>
          </Field>
          <ErrorNote message={error} />
          <div className="flex items-center justify-end gap-2">
            <span className="mr-auto text-[12.5px] text-ink-3">
              {props.length} {props.length === 1 ? 'fastighet' : 'fastigheter'} × {keys.length} {keys.length === 1 ? 'kontroll' : 'kontroller'}
            </span>
            <Button variant="ghost" onClick={onClose}>
              Avbryt
            </Button>
            <Button disabled={busy || !props.length || !keys.length} onClick={submit}>
              Lägg till
            </Button>
          </div>
        </div>
      )}
    </Dialog>
  );
}

// ---------------------------------------------------------------------
// Registrera utförd kontroll
// ---------------------------------------------------------------------

export function InspectionDialog({
  item,
  open,
  onClose,
  onSaved,
}: {
  item: ComplianceDetail;
  open: boolean;
  onClose: () => void;
  onSaved: (d: ComplianceDetail) => void;
}) {
  const opts = useComplianceOptions(open ? 1 : 0);
  const [date, setDate] = useState(todayIso());
  const [by, setBy] = useState('');
  const [supplierId, setSupplierId] = useState(item.supplierId ?? '');
  const [checks, setChecks] = useState<CheckResult[]>([]);
  const [result, setResult] = useState<'approved' | 'remarks' | 'failed'>('approved');
  const [resultTouched, setResultTouched] = useState(false);
  const [summary, setSummary] = useState('');
  const [remedyDue, setRemedyDue] = useState('');
  const [nextDue, setNextDue] = useState('');
  const [noNext, setNoNext] = useState(false);
  const [sign, setSign] = useState(true);
  const [files, setFiles] = useState<FileList | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    setDate(todayIso());
    setBy(item.supplierName ?? '');
    setSupplierId(item.supplierId ?? '');
    setChecks(item.checklist.map((text) => ({ text, status: 'ok', note: '' })));
    setResult('approved');
    setResultTouched(false);
    setSummary('');
    setRemedyDue('');
    setNextDue('');
    setNoNext(!item.intervalMonths);
    setSign(true);
    setFiles(null);
    setError(null);
  }, [open, item]);

  const remarks = checks.filter((c) => c.status === 'remark').length;
  useEffect(() => {
    if (!resultTouched) setResult(remarks ? 'remarks' : 'approved');
  }, [remarks, resultTouched]);

  const computedNext = useMemo(() => (item.intervalMonths && date ? addMonthsIso(date, item.intervalMonths) : ''), [item.intervalMonths, date]);
  const latest = !item.lastDone || date >= item.lastDone;

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await api<ComplianceDetail & { inspectionId: string }>(`/compliance/items/${item.id}/inspections`, {
        method: 'POST',
        companyId: item.companyId,
        body: {
          performedDate: date,
          performedBy: by || null,
          supplierId: supplierId || null,
          result,
          summary: summary || null,
          checklist: checks.map((c) => ({ ...c, note: c.note || null })),
          remedyDue: result === 'approved' ? null : remedyDue || null,
          ...(noNext ? { nextDue: null } : nextDue ? { nextDue } : {}),
          sign,
        },
      });
      let detail: ComplianceDetail = r;
      if (files?.length) {
        const fd = new FormData();
        for (const f of Array.from(files).slice(0, 10)) fd.append('files', f);
        fd.append('inspectionId', r.inspectionId);
        fd.append('description', 'Protokoll');
        const res = await fetch(`/api/compliance/items/${item.id}/documents`, { method: 'POST', body: fd, headers: { 'x-company-id': item.companyId }, credentials: 'same-origin' });
        const body = await res.json().catch(() => ({}));
        if (!res.ok) {
          onSaved(r);
          setError(`Kontrollen är registrerad, men protokollet kunde inte sparas: ${body.message ?? 'okänt fel'}`);
          return;
        }
        detail = body;
      }
      onSaved(detail);
      onClose();
    } catch (e) {
      setError((e as ApiError).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onClose={onClose} title={`Registrera kontroll: ${item.name}`} wide>
      <div className="space-y-4">
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <Field label="Utförd datum">
            <Input type="date" value={date} max={todayIso()} onChange={(e) => setDate(e.target.value)} />
          </Field>
          <Field label="Utförd av">
            <Input value={by} onChange={(e) => setBy(e.target.value)} placeholder="Namn eller firma" />
          </Field>
          <Field label="Leverantör">
            <Select value={supplierId} onChange={(e) => setSupplierId(e.target.value)}>
              <option value="">Ingen</option>
              {opts?.suppliers.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </Select>
          </Field>
        </div>

        {checks.length > 0 && (
          <div>
            <div className="mb-1.5 text-[12.5px] font-medium text-ink-2">Checklista</div>
            <div className="divide-y divide-line rounded-md border border-line">
              {checks.map((c, i) => (
                <div key={i} className="px-3 py-2">
                  <div className="flex items-center gap-3">
                    <span className="min-w-0 flex-1 text-[13px]">{c.text}</span>
                    <div className="flex shrink-0 overflow-hidden rounded-md border border-line-strong text-[12px]" role="radiogroup" aria-label={c.text}>
                      {(['ok', 'remark', 'na'] as const).map((s) => (
                        <button
                          key={s}
                          type="button"
                          role="radio"
                          aria-checked={c.status === s}
                          onClick={() => setChecks(checks.map((x, j) => (j === i ? { ...x, status: s } : x)))}
                          className={cx(
                            'h-7 px-2.5 font-medium transition-colors',
                            c.status === s
                              ? s === 'ok'
                                ? 'bg-good-soft text-good'
                                : s === 'remark'
                                  ? 'bg-warn-soft text-warn'
                                  : 'bg-subtle text-ink-2'
                              : 'bg-surface text-ink-3 hover:bg-subtle',
                          )}
                        >
                          {CHECK_LABEL[s].label}
                        </button>
                      ))}
                    </div>
                  </div>
                  {c.status === 'remark' && (
                    <Input
                      className="mt-1.5"
                      placeholder="Vad är fel?"
                      value={c.note ?? ''}
                      onChange={(e) => setChecks(checks.map((x, j) => (j === i ? { ...x, note: e.target.value } : x)))}
                    />
                  )}
                </div>
              ))}
            </div>
          </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <Field label="Resultat">
            <Select
              value={result}
              onChange={(e) => {
                setResult(e.target.value as typeof result);
                setResultTouched(true);
              }}
            >
              <option value="approved">Godkänd</option>
              <option value="remarks">Godkänd med anmärkningar</option>
              <option value="failed">Underkänd</option>
            </Select>
          </Field>
          {result !== 'approved' && (
            <Field label="Åtgärda senast" hint={remedyDue ? undefined : `Standard: ${date ? addDaysIso(date, 30) : '30 dagar'}`}>
              <Input type="date" value={remedyDue} onChange={(e) => setRemedyDue(e.target.value)} />
            </Field>
          )}
          <Field
            label="Nästa kontroll"
            hint={!latest ? 'En senare kontroll finns redan, så nästa datum ändras inte' : noNext ? 'Inget nytt datum' : nextDue ? undefined : computedNext ? `Räknas fram: ${computedNext}` : 'Ange datum'}
          >
            <Input type="date" value={nextDue} disabled={noNext || !latest} onChange={(e) => setNextDue(e.target.value)} />
          </Field>
        </div>
        {latest && (
          <label className="flex items-center gap-2 text-[13px] text-ink-2">
            <input type="checkbox" checked={noNext} onChange={(e) => setNoNext(e.target.checked)} />
            Ingen ny kontroll behövs (engångskrav)
          </label>
        )}
        <Field label="Sammanfattning">
          <TextArea rows={3} value={summary} onChange={(e) => setSummary(e.target.value)} placeholder="Till exempel: två lägenheter hade för lågt flöde i badrummet" />
        </Field>
        <Field label="Protokoll eller intyg" hint="PDF, bild, Word eller Excel, högst 20 MB per fil">
          <input type="file" multiple accept=".pdf,image/*,.doc,.docx,.xls,.xlsx,.txt" className="block w-full text-[13px] text-ink-2" onChange={(e) => setFiles(e.target.files)} />
        </Field>
        <label className="flex items-start gap-2 rounded-md bg-subtle px-3 py-2.5 text-[13px]">
          <input type="checkbox" className="mt-0.5" checked={sign} onChange={(e) => setSign(e.target.checked)} />
          <span>
            Signera: jag intygar att kontrollen är utförd enligt ovan.
            <span className="block text-[12px] text-ink-3">Ditt namn och tidpunkten sparas på kontrollen.</span>
          </span>
        </label>
        <ErrorNote message={error} />
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>
            Avbryt
          </Button>
          <Button disabled={busy || !date} onClick={submit}>
            Registrera kontroll
          </Button>
        </div>
      </div>
    </Dialog>
  );
}

/** Kort lista med krav för en fastighet, med knappar för att lägga till. */
export function PropertyCompliance({ propertyId, editable }: { propertyId: string; editable: boolean }) {
  const [rows, setRows] = useState<ComplianceItem[] | null>(null);
  const [adding, setAdding] = useState(false);
  const [standard, setStandard] = useState(false);
  const load = () => api<ComplianceItem[]>(`/compliance/items?propertyId=${propertyId}`).then(setRows);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => void load(), [propertyId]);
  if (!rows) return null;
  const late = rows.filter((r) => r.status === 'overdue').length;
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <p className="mr-auto text-[13px] text-ink-2">
          {rows.length
            ? `${rows.filter((r) => r.active).length} aktiva krav${late ? `, ${late} försenade` : ''}. Påminnelser kommer under Myndighetskrav och i e-postsammanfattningen.`
            : 'Inga myndighetskrav eller egenkontroller registrerade för fastigheten.'}
        </p>
        {editable && (
          <>
            <Button variant="secondary" onClick={() => setStandard(true)}>
              Lägg till standardkontroller
            </Button>
            <Button onClick={() => setAdding(true)}>Nytt krav</Button>
          </>
        )}
      </div>
      <ItemTable rows={rows} showProperty={false} empty="Lägg till standardkontrollerna (OVK, brandskydd, elrevision, radon, energideklaration) med en knapptryckning." />
      <Dialog open={adding} onClose={() => setAdding(false)} title="Nytt krav" wide>
        <ItemForm
          propertyId={propertyId}
          onCancel={() => setAdding(false)}
          onSaved={() => {
            setAdding(false);
            load();
          }}
        />
      </Dialog>
      <StandardDialog open={standard} propertyId={propertyId} onClose={() => setStandard(false)} onDone={load} />
    </div>
  );
}
