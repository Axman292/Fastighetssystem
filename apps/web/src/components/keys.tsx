'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { SectionHeader } from '@/components/edit-form';
import { Badge, Button, Dialog, ErrorNote, Field, Input, Select, Table, Td, cx } from '@/components/ui';
import { api, ApiError } from '@/lib/api';
import { todayIso } from '@/lib/format';
import { KEY_KIND_LABEL, KeyItem, KeyKind, KeyReceipt, KeyReceiptDetail, RECIPIENT_KIND_LABEL, RecipientKind, receiptState } from '@/lib/keys';
import { useSession } from '@/lib/session';

type Fields = Record<string, string>;
const fieldErrors = (e: unknown): Fields => (e instanceof ApiError ? Object.fromEntries(e.fields.map((f) => [f.path, f.message])) : {});

// ---------------------------------------------------------------------
// Tabell med kvittenser
// ---------------------------------------------------------------------

export function ReceiptTable({
  rows,
  onOpen,
  showRecipient = true,
  showPlace = true,
  empty = 'Inga kvittenser.',
}: {
  rows: KeyReceipt[];
  onOpen: (id: string) => void;
  showRecipient?: boolean;
  showPlace?: boolean;
  empty?: string;
}) {
  const today = todayIso();
  const head = ['Nr', ...(showRecipient ? ['Mottagare'] : []), ...(showPlace ? ['Fastighet och objekt'] : []), 'Nycklar', 'Utlämnad', <span key="u" className="text-right">Kvar ute</span>, 'Status', ''];
  return (
    <Table head={head} empty={empty}>
      {rows.map((r) => {
        const s = receiptState(r, today);
        return (
          <tr key={r.id} className="cursor-pointer" onClick={() => onOpen(r.id)}>
            <Td className="tabular font-medium">{r.receiptNr}</Td>
            {showRecipient && (
              <Td>
                <div className="font-medium">{r.recipientName}</div>
                <div className="text-[12px] text-ink-3">{RECIPIENT_KIND_LABEL[r.recipientKind]}</div>
              </Td>
            )}
            {showPlace && (
              <Td className="text-ink-2">
                {r.propertyName}
                {r.objectNr && <span className="text-ink-3"> · {r.objectNr}</span>}
              </Td>
            )}
            <Td className="text-ink-2">{r.summary}</Td>
            <Td className="tabular text-ink-2">{r.handedOutOn}</Td>
            <Td className="tabular text-right font-medium">{r.outCount}</Td>
            <Td>
              <Badge tone={s.tone}>{s.label}</Badge>
              {s.hint && <div className="mt-0.5 text-[12px] text-ink-3">{s.hint}</div>}
              {!r.voidedAt && !r.signed && r.outCount > 0 && <div className="mt-0.5 text-[12px] text-warn">Ej underskriven</div>}
            </Td>
            <Td className="text-right">
              <a
                className="text-[12.5px] text-accent hover:underline"
                href={`/api/keys/receipts/${r.id}/kvittens.pdf`}
                target="_blank"
                rel="noreferrer"
                onClick={(e) => e.stopPropagation()}
              >
                Kvittens
              </a>
            </Td>
          </tr>
        );
      })}
    </Table>
  );
}

// ---------------------------------------------------------------------
// Ny kvittens (lämna ut nycklar)
// ---------------------------------------------------------------------

interface Option {
  id: string;
  name: string;
}

export interface ReceiptPreset {
  companyId?: string;
  propertyId?: string;
  objectId?: string;
  customerId?: string;
  recipientKind?: RecipientKind;
}

export function NewReceiptDialog({ preset, onClose, onSaved }: { preset: ReceiptPreset; onClose: () => void; onSaved: (r: KeyReceiptDetail) => void }) {
  const opts = { companyId: preset.companyId };
  const [saved, setSaved] = useState<KeyReceiptDetail | null>(null);
  const [properties, setProperties] = useState<Option[]>([]);
  const [objects, setObjects] = useState<{ id: string; objectNr: string; tenantName: string | null }[]>([]);
  const [customers, setCustomers] = useState<(Option & { customerNr: number })[]>([]);
  const [suppliers, setSuppliers] = useState<(Option & { active: boolean })[]>([]);
  const [items, setItems] = useState<KeyItem[]>([]);
  const [form, setForm] = useState({
    recipientKind: preset.recipientKind ?? ('tenant' as RecipientKind),
    customerId: preset.customerId ?? '',
    supplierId: '',
    recipientName: '',
    recipientPhone: '',
    propertyId: preset.propertyId ?? '',
    objectId: preset.objectId ?? '',
    handedOutOn: todayIso(),
    dueBackOn: '',
    signed: false,
    note: '',
  });
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [error, setError] = useState<string | null>(null);
  const [fields, setFields] = useState<Fields>({});
  const [busy, setBusy] = useState(false);
  const [showAll, setShowAll] = useState(false);

  useEffect(() => {
    api<Option[]>('/properties').then(setProperties);
    api<(Option & { customerNr: number })[]>('/customers').then(setCustomers);
    api<(Option & { active: boolean })[]>('/suppliers').then((r) => setSuppliers(r.filter((s) => s.active)));
  }, []);

  useEffect(() => {
    if (!form.propertyId) {
      setObjects([]);
      setItems([]);
      return;
    }
    api<{ id: string; objectNr: string; tenantName: string | null }[]>(`/objects?propertyId=${form.propertyId}`).then(setObjects);
    api<KeyItem[]>(`/keys/items?propertyId=${form.propertyId}`).then((r) => setItems(r.filter((k) => k.active)));
  }, [form.propertyId]);

  // Föreslå objektets hyresgäst som mottagare
  useEffect(() => {
    if (!form.objectId || preset.customerId) return;
    api<{ customerId: string | null }>(`/keys/objects/${form.objectId}/tenant`).then((t) => {
      if (t.customerId) setForm((f) => (f.customerId ? f : { ...f, customerId: t.customerId! }));
    });
  }, [form.objectId, preset.customerId]);

  // Om en hyresgäst är vald men ingen fastighet: välj fastigheten för hyresgästens objekt
  useEffect(() => {
    if (!preset.customerId || form.propertyId) return;
    api<{ contracts: { id: string; status: string }[] }>(`/customers/${preset.customerId}`).then(async (c) => {
      const live = c.contracts.find((k) => ['active', 'terminated', 'draft'].includes(k.status));
      if (!live) return;
      const k = await api<{ objects?: { objectId: string; propertyId: string }[] }>(`/contracts/${live.id}`);
      const o = k.objects?.[0];
      if (!o) return;
      setForm((f) => (f.propertyId ? f : { ...f, propertyId: o.propertyId, objectId: o.objectId }));
    }).catch(() => undefined);
  }, [preset.customerId, form.propertyId]);

  const shown = items.filter((k) => showAll || !form.objectId || !k.objectId || k.objectId === form.objectId);
  const chosen = Object.entries(counts).filter(([, n]) => n > 0);

  async function save() {
    setError(null);
    setFields({});
    setBusy(true);
    try {
      const r = await api<KeyReceiptDetail>('/keys/receipts', {
        method: 'POST',
        body: {
          ...form,
          objectId: form.objectId || null,
          customerId: form.recipientKind === 'tenant' ? form.customerId || null : null,
          supplierId: form.recipientKind === 'contractor' ? form.supplierId || null : null,
          dueBackOn: form.dueBackOn || null,
          lines: chosen.map(([keyId, count]) => ({ keyId, count })),
        },
        ...opts,
      });
      if (r.warnings?.length) setSaved(r);
      else onSaved(r);
    } catch (e) {
      setFields(fieldErrors(e));
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const set = (patch: Partial<typeof form>) => setForm((f) => ({ ...f, ...patch }));

  if (saved) {
    return (
      <Dialog open onClose={() => onSaved(saved)} title={`Kvittens ${saved.receiptNr} skapad`}>
        <div className="space-y-4 text-[13px]">
          <p>Kvittensen är sparad, men kontrollera detta:</p>
          <ul className="list-disc space-y-1 pl-5 text-warn">
            {saved.warnings!.map((w) => (
              <li key={w}>{w}</li>
            ))}
          </ul>
          <div className="flex justify-end">
            <Button onClick={() => onSaved(saved)}>OK</Button>
          </div>
        </div>
      </Dialog>
    );
  }

  return (
    <Dialog open onClose={onClose} title="Lämna ut nycklar" wide>
      <div className="space-y-4">
        <ErrorNote message={error} />
        <div className="grid grid-cols-2 gap-3">
          <Field label="Fastighet" error={fields.propertyId}>
            <Select value={form.propertyId} onChange={(e) => (setCounts({}), set({ propertyId: e.target.value, objectId: '' }))}>
              <option value="">Välj fastighet</option>
              {properties.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Objekt" hint="Tomt för nycklar till gemensamma utrymmen">
            <Select value={form.objectId} disabled={!form.propertyId} onChange={(e) => set({ objectId: e.target.value })}>
              <option value="">Inget särskilt objekt</option>
              {objects.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.objectNr}
                  {o.tenantName ? ` – ${o.tenantName}` : ''}
                </option>
              ))}
            </Select>
          </Field>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <Field label="Mottagare">
            <Select value={form.recipientKind} onChange={(e) => set({ recipientKind: e.target.value as RecipientKind })}>
              {(Object.keys(RECIPIENT_KIND_LABEL) as RecipientKind[]).map((k) => (
                <option key={k} value={k}>
                  {RECIPIENT_KIND_LABEL[k]}
                </option>
              ))}
            </Select>
          </Field>
          {form.recipientKind === 'tenant' && (
            <Field label="Hyresgäst" error={fields.customerId}>
              <Select value={form.customerId} onChange={(e) => set({ customerId: e.target.value })}>
                <option value="">Välj hyresgäst</option>
                {customers.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name} ({c.customerNr})
                  </option>
                ))}
              </Select>
            </Field>
          )}
          {form.recipientKind === 'contractor' && (
            <Field label="Hantverkare" error={fields.supplierId} hint="Från leverantörsregistret">
              <Select value={form.supplierId} onChange={(e) => set({ supplierId: e.target.value })}>
                <option value="">Välj hantverkare</option>
                {suppliers.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </Select>
            </Field>
          )}
          {form.recipientKind === 'other' && (
            <Field label="Namn" error={fields.recipientName}>
              <Input value={form.recipientName} placeholder="T.ex. fastighetsskötare" onChange={(e) => set({ recipientName: e.target.value })} />
            </Field>
          )}
        </div>

        <div>
          <div className="mb-1.5 flex flex-wrap items-end justify-between gap-y-2">
            <span className="text-[12.5px] font-medium text-ink-2">Nycklar</span>
            {form.objectId && items.some((k) => k.objectId && k.objectId !== form.objectId) && (
              <label className="flex items-center gap-1.5 text-[12px] text-ink-3">
                <input type="checkbox" className="size-3.5 accent-[var(--color-brand)]" checked={showAll} onChange={(e) => setShowAll(e.target.checked)} />
                Visa nycklar till andra objekt
              </label>
            )}
          </div>
          {!form.propertyId ? (
            <p className="rounded-md bg-subtle px-3 py-2.5 text-[13px] text-ink-3">Välj fastighet först.</p>
          ) : shown.length === 0 ? (
            <p className="rounded-md bg-subtle px-3 py-2.5 text-[13px] text-ink-3">
              Inga nycklar registrerade här än. Lägg till dem under Nycklar → Nyckelregister.
            </p>
          ) : (
            <div className="divide-y divide-line rounded-md ring-1 ring-line">
              {shown.map((k) => (
                <div key={k.id} className="flex items-center gap-3 px-3 py-2 text-[13px]">
                  <div className="min-w-0 flex-1">
                    <span className="font-medium">{k.keyNr}</span>
                    <span className="text-ink-3">
                      {' '}
                      · {KEY_KIND_LABEL[k.kind]}
                      {k.objectNr ? ` · ${k.objectNr}` : ' · gemensam'}
                    </span>
                    {k.description && <div className="truncate text-[12px] text-ink-3">{k.description}</div>}
                  </div>
                  <span className={cx('shrink-0 text-[12px] tabular', k.availableCount ? 'text-ink-3' : 'text-bad')}>{k.availableCount} lediga</span>
                  <div className="w-20 shrink-0">
                    <Input
                      type="number"
                      min={0}
                      max={k.availableCount}
                      className="text-right"
                      aria-label={`Antal ${k.keyNr}`}
                      value={counts[k.id] ?? ''}
                      placeholder="0"
                      onChange={(e) => setCounts({ ...counts, [k.id]: Math.max(0, Number(e.target.value) || 0) })}
                    />
                  </div>
                </div>
              ))}
            </div>
          )}
          {fields.lines && <p className="mt-1 text-[12px] text-bad">{fields.lines}</p>}
        </div>

        <div className="grid grid-cols-2 gap-3">
          <Field label="Utlämnad" error={fields.handedOutOn}>
            <Input type="date" value={form.handedOutOn} onChange={(e) => set({ handedOutOn: e.target.value })} />
          </Field>
          <Field label="Tillbaka senast" error={fields.dueBackOn} hint={form.recipientKind === 'tenant' ? 'Tomt = vid avflyttning' : 'Valfritt'}>
            <Input type="date" value={form.dueBackOn} onChange={(e) => set({ dueBackOn: e.target.value })} />
          </Field>
        </div>
        <Field label="Anteckning">
          <Input value={form.note} onChange={(e) => set({ note: e.target.value })} />
        </Field>
        <label className="flex items-center gap-2 text-[13px]">
          <input type="checkbox" className="size-4 accent-[var(--color-brand)]" checked={form.signed} onChange={(e) => set({ signed: e.target.checked })} />
          Mottagaren har redan skrivit under kvittensen
        </label>
        <div className="flex items-center justify-end gap-2">
          <span className="mr-auto text-[12.5px] text-ink-3">Efter att du sparat kan du skriva ut kvittensen för underskrift.</span>
          <Button variant="secondary" onClick={onClose}>
            Avbryt
          </Button>
          <Button disabled={busy || !chosen.length || !form.propertyId} onClick={save}>
            Lämna ut {chosen.length ? `(${chosen.reduce((s, [, n]) => s + n, 0)} st)` : ''}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}

// ---------------------------------------------------------------------
// En kvittens: detaljer, återlämning, borttappade
// ---------------------------------------------------------------------

export function ReceiptDialog({ id, onClose, onChange }: { id: string; onClose: () => void; onChange: () => void }) {
  const { can } = useSession();
  const [r, setR] = useState<KeyReceiptDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [returning, setReturning] = useState(false);
  const [voiding, setVoiding] = useState(false);
  const [voidReason, setVoidReason] = useState('');
  const [back, setBack] = useState<Record<string, { returned: number; lost: number }>>({});
  const [date, setDate] = useState(todayIso());
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    api<KeyReceiptDetail>(`/keys/receipts/${id}`).then(setR).catch((e) => setError(e.message));
  }, [id]);
  useEffect(load, [load]);

  if (!r) {
    return (
      <Dialog open onClose={onClose} title="Nyckelkvittens">
        {error ? <ErrorNote message={error} /> : <p className="text-[13px] text-ink-3">Laddar…</p>}
      </Dialog>
    );
  }
  const editable = can('key.manage', r.companyId) && !r.voidedAt;
  const opts = { companyId: r.companyId };
  const s = receiptState(r, todayIso());

  async function run(fn: () => Promise<unknown>) {
    setError(null);
    setBusy(true);
    try {
      await fn();
      load();
      onChange();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  function startReturn() {
    if (!r) return;
    setBack(Object.fromEntries(r.lines.filter((l) => l.outCount > 0).map((l) => [l.id, { returned: l.outCount, lost: 0 }])));
    setDate(todayIso());
    setNote('');
    setReturning(true);
  }

  return (
    <Dialog open onClose={onClose} title={`Nyckelkvittens ${r.receiptNr}`} wide>
      <div className="space-y-4 text-[13px]">
        <ErrorNote message={error} />
        <div className="grid grid-cols-2 gap-x-6 gap-y-2.5">
          <Info label={RECIPIENT_KIND_LABEL[r.recipientKind]}>
            {r.customerId ? (
              <Link href={`/kunder/${r.customerId}`} className="text-accent hover:underline">
                {r.recipientName}
              </Link>
            ) : r.supplierId ? (
              <Link href={`/leverantorer/${r.supplierId}`} className="text-accent hover:underline">
                {r.recipientName}
              </Link>
            ) : (
              r.recipientName
            )}
            {r.recipientPhone && <span className="text-ink-3"> · {r.recipientPhone}</span>}
          </Info>
          <Info label="Status">
            <Badge tone={s.tone}>{s.label}</Badge>
            {s.hint && <span className="ml-2 text-ink-3">{s.hint}</span>}
          </Info>
          <Info label="Fastighet och objekt">
            {r.propertyName}
            {r.objectId && (
              <>
                {' · '}
                <Link href={`/objekt/${r.objectId}`} className="text-accent hover:underline">
                  {r.objectNr}
                </Link>
              </>
            )}
          </Info>
          <Info label="Avtal">
            {r.contractId ? (
              <Link href={`/avtal/${r.contractId}`} className="text-accent hover:underline">
                {r.contractNr}
              </Link>
            ) : (
              '–'
            )}
          </Info>
          <Info label="Utlämnad">{r.handedOutOn}</Info>
          <Info label="Tillbaka senast">{r.dueBackOn ?? (r.moveOutOn ? `Vid avflyttning ${r.moveOutOn}` : 'Vid avflyttning eller på begäran')}</Info>
          {r.note && <Info label="Anteckning">{r.note}</Info>}
        </div>

        <Table
          head={['Nyckel', <span key="a" className="text-right">Utlämnat</span>, <span key="b" className="text-right">Tillbaka</span>, <span key="c" className="text-right">Borttappat</span>, <span key="d" className="text-right">Kvar ute</span>]}
          sortable={false}
        >
          {r.lines.map((l) => (
            <tr key={l.id}>
              <Td>
                <div className="whitespace-nowrap font-medium">{l.keyNr}</div>
                <div className="text-[12px] text-ink-3">
                  {[KEY_KIND_LABEL[l.kind], l.keySystem, l.description ?? (l.objectNr ? `Objekt ${l.objectNr}` : null)].filter(Boolean).join(' · ')}
                </div>
              </Td>
              <Td className="tabular text-right">{l.count}</Td>
              <Td className="tabular text-right">{l.returned || ''}</Td>
              <Td className={cx('tabular text-right', l.lost > 0 && 'text-bad')}>{l.lost || ''}</Td>
              <Td className="tabular text-right font-medium">{l.outCount}</Td>
            </tr>
          ))}
        </Table>

        {r.returns.length > 0 && (
          <div>
            <div className="mb-1.5 text-[12.5px] font-medium text-ink-2">Historik</div>
            <ul className="space-y-1 text-ink-2">
              {r.returns.map((x) => (
                <li key={x.id}>
                  <span className="tabular">{x.occurredOn}</span> · {x.keyNr}: {x.count} st{' '}
                  {x.kind === 'lost' ? <span className="text-bad">borttappad{x.count > 1 ? 'e' : ''}</span> : `återlämnad${x.count > 1 ? 'e' : ''}`}
                  {x.note && <span className="text-ink-3"> ({x.note})</span>}
                  {x.createdByName && <span className="text-ink-3"> · {x.createdByName}</span>}
                </li>
              ))}
            </ul>
          </div>
        )}

        {returning && (
          <div className="space-y-3 rounded-md bg-subtle p-4">
            <div className="font-medium">Ta emot nycklar</div>
            {r.lines
              .filter((l) => l.outCount > 0)
              .map((l) => (
                <div key={l.id} className="grid grid-cols-[1fr_90px_90px] items-end gap-3">
                  <div>
                    <span className="font-medium">{l.keyNr}</span>
                    <span className="text-ink-3"> · {l.outCount} ute</span>
                  </div>
                  <Field label="Tillbaka">
                    <Input
                      type="number"
                      min={0}
                      max={l.outCount}
                      className="text-right"
                      value={back[l.id]?.returned ?? 0}
                      onChange={(e) => setBack({ ...back, [l.id]: { ...back[l.id], returned: Math.max(0, Number(e.target.value) || 0) } })}
                    />
                  </Field>
                  <Field label="Borttappade">
                    <Input
                      type="number"
                      min={0}
                      max={l.outCount}
                      className="text-right"
                      value={back[l.id]?.lost ?? 0}
                      onChange={(e) => setBack({ ...back, [l.id]: { ...back[l.id], lost: Math.max(0, Number(e.target.value) || 0) } })}
                    />
                  </Field>
                </div>
              ))}
            <div className="grid grid-cols-[160px_1fr] gap-3">
              <Field label="Datum">
                <Input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
              </Field>
              <Field label="Anteckning">
                <Input value={note} placeholder="T.ex. avflyttningsbesiktning" onChange={(e) => setNote(e.target.value)} />
              </Field>
            </div>
            {Object.values(back).some((b) => b.lost > 0) && (
              <p className="text-[12.5px] text-warn">
                Borttappade exemplar räknas bort från nyckelregistret. Fundera på om låset eller cylindern behöver bytas.
              </p>
            )}
            <div className="flex justify-end gap-2">
              <Button variant="secondary" onClick={() => setReturning(false)}>
                Avbryt
              </Button>
              <Button
                disabled={busy}
                onClick={() =>
                  run(async () => {
                    await api(`/keys/receipts/${r.id}/return`, {
                      method: 'POST',
                      body: { date, note: note || null, lines: Object.entries(back).map(([lineId, v]) => ({ lineId, ...v })) },
                      ...opts,
                    });
                    setReturning(false);
                  })
                }
              >
                Registrera
              </Button>
            </div>
          </div>
        )}

        {r.voidedAt && (
          <div className="rounded-md bg-subtle px-3 py-2 text-ink-2">
            Makulerad {r.voidedAt.slice(0, 10)}
            {r.voidedByName ? ` av ${r.voidedByName}` : ''}: {r.voidReason}. Nycklarna räknas inte som utlämnade.
          </div>
        )}
        {voiding && (
          <div className="flex flex-wrap items-end gap-2 rounded-md border border-line p-3">
            <label className="min-w-[240px] flex-1">
              <span className="mb-1 block text-[12px] text-ink-3">Varför makuleras kvittensen?</span>
              <input
                className="h-9 w-full rounded-md border border-line-strong bg-surface px-2.5 text-[13px]"
                value={voidReason}
                onChange={(e) => setVoidReason(e.target.value)}
                placeholder="Till exempel: fel hyresgäst"
              />
            </label>
            <Button variant="ghost" onClick={() => setVoiding(false)}>
              Avbryt
            </Button>
            <Button
              variant="danger"
              disabled={busy || voidReason.trim().length < 3}
              onClick={() =>
                run(async () => {
                  await api(`/keys/receipts/${r.id}/void`, { method: 'POST', body: { reason: voidReason.trim() }, ...opts });
                  setVoiding(false);
                })
              }
            >
              Makulera
            </Button>
          </div>
        )}

        <div className="flex flex-wrap items-center gap-2 border-t border-line pt-4">
          <a href={`/api/keys/receipts/${r.id}/kvittens.pdf`} target="_blank" rel="noreferrer">
            <Button variant="secondary">Skriv ut kvittens</Button>
          </a>
          {r.returns.length > 0 && (
            <a href={`/api/keys/receipts/${r.id}/kvittens.pdf?typ=aterlamning`} target="_blank" rel="noreferrer">
              <Button variant="secondary">Kvitto på återlämning</Button>
            </a>
          )}
          {editable && (
            <label className="ml-1 flex items-center gap-2">
              <input
                type="checkbox"
                className="size-4 accent-[var(--color-brand)]"
                checked={r.signed}
                disabled={busy || r.signed}
                title={r.signed ? 'En underskriven kvittens kan inte ändras tillbaka. Makulera den om den blivit fel.' : undefined}
                onChange={(e) => run(() => api(`/keys/receipts/${r.id}`, { method: 'PATCH', body: { signed: e.target.checked }, ...opts }))}
              />
              Underskriven kvittens finns
            </label>
          )}
          <span className="flex-1" />
          {editable && r.signed && !voiding && (
            <Button variant="ghost" className="text-bad" disabled={busy} onClick={() => setVoiding(true)}>
              Makulera
            </Button>
          )}
          {editable && !r.signed && r.returns.length === 0 && (
            <Button
              variant="ghost"
              className="text-bad"
              disabled={busy}
              onClick={() => {
                if (!window.confirm('Ta bort kvittensen? Gör det bara om den skapades av misstag.')) return;
                run(async () => {
                  await api(`/keys/receipts/${r.id}`, { method: 'DELETE', ...opts });
                  onClose();
                });
              }}
            >
              Ta bort
            </Button>
          )}
          {editable && r.outCount > 0 && !returning && <Button onClick={startReturn}>Ta emot nycklar</Button>}
        </div>
      </div>
    </Dialog>
  );
}

function Info({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <div className="text-[12px] text-ink-3">{label}</div>
      <div className="mt-0.5">{children}</div>
    </div>
  );
}

// ---------------------------------------------------------------------
// Ny eller ändrad nyckel i registret
// ---------------------------------------------------------------------

export function KeyItemDialog({
  item,
  preset,
  onClose,
  onSaved,
}: {
  item: KeyItem | null;
  preset?: { companyId?: string; propertyId?: string; objectId?: string };
  onClose: () => void;
  onSaved: () => void;
}) {
  const companyId = item?.companyId ?? preset?.companyId;
  const [properties, setProperties] = useState<Option[]>([]);
  const [objects, setObjects] = useState<{ id: string; objectNr: string }[]>([]);
  const [form, setForm] = useState({
    propertyId: item?.propertyId ?? preset?.propertyId ?? '',
    objectId: item?.objectId ?? preset?.objectId ?? '',
    keyNr: item?.keyNr ?? '',
    kind: item?.kind ?? ('key' as KeyKind),
    keySystem: item?.keySystem ?? '',
    description: item?.description ?? '',
    totalCount: String(item?.totalCount ?? 1),
    notes: item?.notes ?? '',
  });
  const [error, setError] = useState<string | null>(null);
  const [fields, setFields] = useState<Fields>({});
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api<Option[]>('/properties').then(setProperties);
  }, []);
  useEffect(() => {
    if (form.propertyId) api<{ id: string; objectNr: string }[]>(`/objects?propertyId=${form.propertyId}`).then(setObjects);
    else setObjects([]);
  }, [form.propertyId]);

  const set = (patch: Partial<typeof form>) => setForm((f) => ({ ...f, ...patch }));

  async function save() {
    setError(null);
    setFields({});
    setBusy(true);
    const body = {
      ...form,
      objectId: form.objectId || null,
      totalCount: Number(form.totalCount),
      keySystem: form.keySystem || null,
      description: form.description || null,
      notes: form.notes || null,
    };
    try {
      if (item) {
        const { propertyId: _p, ...rest } = body;
        void _p;
        await api(`/keys/items/${item.id}`, { method: 'PATCH', body: rest, companyId });
      } else {
        await api('/keys/items', { method: 'POST', body, companyId });
      }
      onSaved();
    } catch (e) {
      setFields(fieldErrors(e));
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open onClose={onClose} title={item ? `Ändra ${item.keyNr}` : 'Ny nyckel'}>
      <div className="space-y-3">
        <ErrorNote message={error} />
        <Field label="Fastighet" error={fields.propertyId}>
          <Select value={form.propertyId} disabled={!!item} onChange={(e) => set({ propertyId: e.target.value, objectId: '' })}>
            <option value="">Välj fastighet</option>
            {properties.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Objekt" hint="Tomt för port, tvättstuga, förråd och andra gemensamma utrymmen">
          <Select value={form.objectId} disabled={!form.propertyId} onChange={(e) => set({ objectId: e.target.value })}>
            <option value="">Gemensam nyckel</option>
            {objects.map((o) => (
              <option key={o.id} value={o.id}>
                {o.objectNr}
              </option>
            ))}
          </Select>
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Märkning" error={fields.keyNr} hint="Det som står på nyckeln eller taggen">
            <Input value={form.keyNr} onChange={(e) => set({ keyNr: e.target.value })} />
          </Field>
          <Field label="Typ">
            <Select value={form.kind} onChange={(e) => set({ kind: e.target.value as KeyKind })}>
              {(Object.keys(KEY_KIND_LABEL) as KeyKind[]).map((k) => (
                <option key={k} value={k}>
                  {KEY_KIND_LABEL[k]}
                </option>
              ))}
            </Select>
          </Field>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Nyckelsystem" hint="Valfritt, t.ex. ASSA d12 system 4711">
            <Input value={form.keySystem} onChange={(e) => set({ keySystem: e.target.value })} />
          </Field>
          <Field label="Antal exemplar" error={fields.totalCount} hint={item ? `${item.outCount} är utlämnade` : 'Alla exemplar ni har, även de som lämnas ut'}>
            <Input type="number" min={0} value={form.totalCount} onChange={(e) => set({ totalCount: e.target.value })} />
          </Field>
        </div>
        <Field label="Går till">
          <Input value={form.description} placeholder="T.ex. lägenhetsdörr, förråd och tvättstuga" onChange={(e) => set({ description: e.target.value })} />
        </Field>
        <Field label="Anteckning">
          <Input value={form.notes} onChange={(e) => set({ notes: e.target.value })} />
        </Field>
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>
            Avbryt
          </Button>
          <Button disabled={busy || !form.propertyId || !form.keyNr} onClick={save}>
            Spara
          </Button>
        </div>
      </div>
    </Dialog>
  );
}

// ---------------------------------------------------------------------
// Avsnitt på hyresgäst- och objektsidan
// ---------------------------------------------------------------------

export function KeysSection({
  companyId,
  customerId,
  objectId,
  propertyId,
}: {
  companyId: string;
  customerId?: string;
  objectId?: string;
  propertyId?: string;
}) {
  const { can } = useSession();
  // Nyckelregistret visas bara för roller med key.read eller key.manage i bolaget
  const canRead = can('key.read', companyId) || can('key.manage', companyId);
  const [rows, setRows] = useState<KeyReceipt[] | null>(null);
  const [items, setItems] = useState<KeyItem[] | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [addingItem, setAddingItem] = useState(false);

  const load = useCallback(() => {
    const q = customerId ? `customerId=${customerId}` : `objectId=${objectId}`;
    if (!canRead) return;
    api<KeyReceipt[]>(`/keys/receipts?status=all&${q}`).then(setRows).catch(() => setRows([]));
    if (objectId) api<KeyItem[]>(`/keys/items?objectId=${objectId}`).then(setItems).catch(() => setItems([]));
  }, [customerId, objectId, canRead]);
  useEffect(load, [load]);

  const editable = can('key.manage', companyId);
  if (!canRead) return null;
  const out = (rows ?? []).reduce((s, r) => s + r.outCount, 0);
  const sorted = [...(rows ?? [])].sort((a, b) => Number(b.outCount > 0) - Number(a.outCount > 0));

  return (
    <section className="mb-10">
      <SectionHeader
        title="Nycklar"
        description={rows ? (out ? `${out} nycklar är utlämnade.` : 'Inga nycklar är utlämnade.') : undefined}
        actions={
          editable && (
            <>
              {objectId && (
                <Button size="sm" variant="secondary" onClick={() => setAddingItem(true)}>
                  Ny nyckel
                </Button>
              )}
              <Button size="sm" variant="secondary" onClick={() => setAdding(true)}>
                Lämna ut nycklar
              </Button>
            </>
          )
        }
      />
      {objectId && items && items.length > 0 && (
        <div className="mb-3 flex flex-wrap gap-2 text-[12.5px]">
          {items.map((k) => (
            <span key={k.id} className="rounded-md bg-surface px-2.5 py-1 text-ink-2 shadow-card">
              <span className="font-medium text-ink">{k.keyNr}</span> · {KEY_KIND_LABEL[k.kind]} · {k.totalCount} st, {k.availableCount} lediga
              {k.lostCount > 0 && <span className="text-bad"> · {k.lostCount} borttappad{k.lostCount > 1 ? 'e' : ''}</span>}
            </span>
          ))}
        </div>
      )}
      <ReceiptTable
        rows={sorted}
        onOpen={setOpen}
        showRecipient={!customerId}
        showPlace={!objectId}
        empty={customerId ? 'Hyresgästen har inga nyckelkvittenser.' : 'Inga nycklar har lämnats ut för objektet.'}
      />
      {open && <ReceiptDialog id={open} onClose={() => setOpen(null)} onChange={load} />}
      {adding && (
        <NewReceiptDialog
          preset={{ companyId, customerId, objectId, propertyId, recipientKind: 'tenant' }}
          onClose={() => setAdding(false)}
          onSaved={(r) => {
            setAdding(false);
            load();
            setOpen(r.id);
          }}
        />
      )}
      {addingItem && (
        <KeyItemDialog
          item={null}
          preset={{ companyId, propertyId, objectId }}
          onClose={() => setAddingItem(false)}
          onSaved={() => {
            setAddingItem(false);
            load();
          }}
        />
      )}
    </section>
  );
}
