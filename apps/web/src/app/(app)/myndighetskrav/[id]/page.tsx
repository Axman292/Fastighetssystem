'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { use, useCallback, useEffect, useRef, useState } from 'react';
import { InspectionDialog, ItemForm, StatusBadge } from '@/components/compliance';
import { Badge, Button, Card, Dialog, ErrorNote, Field, Input, PageHeader, cx, formatDateTime } from '@/components/ui';
import { api, ApiError } from '@/lib/api';
import { CHECK_LABEL, ComplianceDetail, Inspection, RESULT_LABEL, fmtBytes, intervalLabel } from '@/lib/compliance';
import { todayIso } from '@/lib/format';
import { useSession } from '@/lib/session';

export default function ComplianceItemPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const router = useRouter();
  const { can } = useSession();
  const [d, setD] = useState<ComplianceDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [registering, setRegistering] = useState(false);
  const [remedy, setRemedy] = useState<Inspection | null>(null);
  const [voiding, setVoiding] = useState<Inspection | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const load = useCallback(() => {
    api<ComplianceDetail>(`/compliance/items/${id}`).then(setD).catch((e: ApiError) => setError(e.message));
  }, [id]);
  useEffect(load, [load]);

  if (!d) return error ? <ErrorNote message={error} /> : null;
  const write = can('compliance.manage', d.companyId);
  const co = d.companyId;

  const call = async (path: string, method: string, body?: unknown) => {
    setError(null);
    try {
      const r = await api<ComplianceDetail>(path, { method, body, companyId: co });
      if (r) setD(r);
      return true;
    } catch (e) {
      setError((e as ApiError).message);
      return false;
    }
  };

  async function upload(files: FileList | null) {
    if (!files?.length) return;
    const fd = new FormData();
    for (const f of Array.from(files).slice(0, 10)) fd.append('files', f);
    setError(null);
    const res = await fetch(`/api/compliance/items/${id}/documents`, { method: 'POST', body: fd, headers: { 'x-company-id': co }, credentials: 'same-origin' });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) setError(body.message ?? 'Kunde inte spara filerna');
    else setD(body);
    if (fileRef.current) fileRef.current.value = '';
  }

  if (editing) {
    return (
      <>
        <PageHeader title={`Ändra ${d.name}`} description={d.propertyName} />
        <Card className="max-w-3xl p-5">
          <ItemForm
            initial={d}
            onCancel={() => setEditing(false)}
            onSaved={() => {
              setEditing(false);
              load();
            }}
          />
        </Card>
      </>
    );
  }

  const itemDocs = d.documents.filter((x) => !x.inspectionId);
  const docsFor = (inspectionId: string) => d.documents.filter((x) => x.inspectionId === inspectionId);

  return (
    <>
      <div className="mb-2 text-[12.5px] text-ink-3">
        <Link href="/myndighetskrav" className="hover:text-ink">
          Myndighetskrav
        </Link>{' '}
        /{' '}
        <Link href={`/fastigheter/${d.propertyId}?flik=myndighetskrav`} className="hover:text-ink">
          {d.propertyName}
        </Link>
      </div>
      <PageHeader
        title={d.name}
        description={`${d.propertyName}${d.buildingName ? `, ${d.buildingName}` : ''} · ${d.categoryLabel} · ${d.kindLabel} · ${d.companyName}`}
        actions={
          write ? (
            <>
              <Button variant="secondary" onClick={() => setEditing(true)}>
                Ändra
              </Button>
              {d.inspections.length === 0 && (
                <Button
                  variant="danger"
                  onClick={async () => {
                    if (await call(`/compliance/items/${id}`, 'DELETE')) router.push('/myndighetskrav');
                  }}
                >
                  Ta bort
                </Button>
              )}
              {d.active && <Button onClick={() => setRegistering(true)}>Registrera utförd kontroll</Button>}
            </>
          ) : undefined
        }
      />
      <div className="mb-4">
        <StatusBadge item={d} />
      </div>
      <ErrorNote message={error} />

      <div className="mt-4 grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_320px] gap-5">
        <div className="space-y-5">
          <Card className="p-5">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-y-2">
              <div className="text-[13px] font-semibold">Utförda kontroller</div>
              <span className="text-[12px] text-ink-3">{d.inspections.length || 'Inga än'}</span>
            </div>
            {d.inspections.length === 0 ? (
              <p className="text-[13px] text-ink-3">
                Inga kontroller registrerade. När kontrollen är gjord trycker du på Registrera utförd kontroll, bockar av checklistan och laddar upp protokollet. Då flyttas nästa
                datum fram automatiskt.
              </p>
            ) : (
              <ol className="space-y-4">
                {d.inspections.map((x) => (
                  <li key={x.id} className={cx('rounded-md border border-line p-4', x.voidedAt && 'opacity-70')}>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className={cx('text-[13.5px] font-semibold tabular', x.voidedAt && 'line-through')}>{x.performedDate}</span>
                      <Badge tone={RESULT_LABEL[x.result].tone}>{RESULT_LABEL[x.result].label}</Badge>
                      {x.voidedAt && <Badge tone="bad">Makulerad</Badge>}
                      {!x.voidedAt &&
                        x.result !== 'approved' &&
                        (x.remediedAt ? (
                          <Badge tone="good">Åtgärdat {x.remediedAt}</Badge>
                        ) : (
                          <Badge tone={x.remedyDue && x.remedyDue < todayIso() ? 'bad' : 'warn'}>Åtgärda senast {x.remedyDue}</Badge>
                        ))}
                      <span className="ml-auto text-[12px] text-ink-3">{[x.performedBy, x.supplierName && x.supplierName !== x.performedBy ? x.supplierName : null].filter(Boolean).join(' · ')}</span>
                    </div>
                    {x.voidedAt && (
                      <p className="mt-2 text-[12.5px] text-ink-2">
                        Makulerad {formatDateTime(x.voidedAt)}
                        {x.voidedByName ? ` av ${x.voidedByName}` : ''}: {x.voidReason}. Kontrollen räknas inte längre när nästa datum beräknas.
                      </p>
                    )}
                    {x.summary && <p className="mt-2 whitespace-pre-wrap text-[13px]">{x.summary}</p>}
                    {x.checklist.length > 0 && (
                      <ul className="mt-3 space-y-1">
                        {x.checklist.map((c, i) => (
                          <li key={i} className="flex items-start gap-2 text-[12.5px]">
                            <span className={cx('mt-1.5 size-1.5 shrink-0 rounded-full', c.status === 'ok' ? 'bg-good' : c.status === 'remark' ? 'bg-warn' : 'bg-ink-3')} aria-hidden />
                            <span className="min-w-0 flex-1">
                              {c.text}
                              {c.note && <span className="text-ink-2">: {c.note}</span>}
                            </span>
                            <span className={cx('shrink-0', c.status === 'remark' ? 'text-warn' : 'text-ink-3')}>{CHECK_LABEL[c.status].label}</span>
                          </li>
                        ))}
                      </ul>
                    )}
                    {x.remediedNote && <p className="mt-2 text-[12.5px] text-ink-2">Åtgärd: {x.remediedNote}</p>}
                    {docsFor(x.id).length > 0 && (
                      <div className="mt-3 flex flex-wrap gap-2">
                        {docsFor(x.id).map((doc) => (
                          <a
                            key={doc.id}
                            href={`/api/compliance/items/${id}/documents/${doc.id}`}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1.5 rounded-md bg-subtle px-2 py-1 text-[12px] text-ink-2 hover:text-accent"
                          >
                            <FileIcon /> {doc.fileName}
                          </a>
                        ))}
                      </div>
                    )}
                    <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-line pt-2.5 text-[12px] text-ink-3">
                      {x.signedAt ? (
                        <span>
                          Signerad av {x.signedByName} {formatDateTime(x.signedAt)}
                        </span>
                      ) : (
                        <span>Registrerad av {x.createdByName ?? 'okänd'}, inte signerad</span>
                      )}
                      {write && !x.voidedAt && (
                        <span className="ml-auto flex gap-1">
                          {x.result !== 'approved' && !x.remediedAt && (
                            <Button size="sm" variant="secondary" onClick={() => setRemedy(x)}>
                              Markera åtgärdat
                            </Button>
                          )}
                          {x.remediedAt && (
                            <Button size="sm" variant="ghost" onClick={() => call(`/compliance/inspections/${x.id}/remedied`, 'POST', { remediedAt: null })}>
                              Ångra åtgärdat
                            </Button>
                          )}
                          {x.signedAt ? (
                            <Button size="sm" variant="ghost" onClick={() => setVoiding(x)}>
                              Makulera
                            </Button>
                          ) : (
                            <Button size="sm" variant="ghost" onClick={() => call(`/compliance/inspections/${x.id}`, 'DELETE')}>
                              Ta bort
                            </Button>
                          )}
                        </span>
                      )}
                    </div>
                  </li>
                ))}
              </ol>
            )}
          </Card>

          {d.checklist.length > 0 && (
            <Card className="p-5">
              <div className="mb-2 text-[13px] font-semibold">Checklista</div>
              <ul className="space-y-1.5">
                {d.checklist.map((c, i) => (
                  <li key={i} className="flex items-start gap-2 text-[13px]">
                    <span className="mt-0.5 flex size-4 shrink-0 items-center justify-center rounded border border-line-strong" aria-hidden />
                    {c}
                  </li>
                ))}
              </ul>
            </Card>
          )}

          {(d.description || d.notes) && (
            <Card className="p-5">
              {d.description && (
                <>
                  <div className="text-[12px] font-medium text-ink-3">Beskrivning och lagkrav</div>
                  <p className="mt-1.5 whitespace-pre-wrap text-[13px] leading-relaxed">{d.description}</p>
                </>
              )}
              {d.notes && (
                <>
                  <div className={cx('text-[12px] font-medium text-ink-3', d.description && 'mt-4')}>Anteckningar</div>
                  <p className="mt-1.5 whitespace-pre-wrap text-[13px]">{d.notes}</p>
                </>
              )}
            </Card>
          )}
        </div>

        <div className="space-y-4">
          <Card className="p-4">
            <Info label="Nästa kontroll">
              <span className={cx('text-[15px] font-semibold tabular', d.status === 'overdue' && 'text-bad')}>{d.nextDue ?? 'Inget datum'}</span>
              <div className="text-[12px] text-ink-3">
                {intervalLabel(d.intervalMonths)} · påminnelse {d.leadDays} dagar innan
              </div>
            </Info>
            <Info label="Senast utförd">{d.lastDone ?? <span className="text-ink-3">Inte registrerat</span>}</Info>
            <Info label="Ansvarig">{d.responsibleName ?? <span className="text-ink-3">Ingen</span>}</Info>
            <Info label="Utförare">
              {d.supplierId ? (
                <Link href={`/leverantorer/${d.supplierId}`} className="text-accent hover:underline">
                  {d.supplierName}
                </Link>
              ) : (
                <span className="text-ink-3">Ingen vald</span>
              )}
            </Info>
          </Card>

          <Card className="p-4">
            <div className="mb-2 flex flex-wrap items-center justify-between gap-y-2">
              <div className="text-[12px] font-medium text-ink-3">Dokument {d.documents.length ? `(${d.documents.length})` : ''}</div>
              {write && (
                <>
                  <input ref={fileRef} type="file" multiple accept=".pdf,image/*,.doc,.docx,.xls,.xlsx,.txt" className="hidden" onChange={(e) => upload(e.target.files)} />
                  <Button size="sm" variant="ghost" onClick={() => fileRef.current?.click()}>
                    Ladda upp
                  </Button>
                </>
              )}
            </div>
            {d.documents.length === 0 ? (
              <p className="text-[12.5px] text-ink-3">Protokoll, intyg och mätrapporter samlas här.</p>
            ) : (
              <ul className="space-y-1.5">
                {[...itemDocs, ...d.documents.filter((x) => x.inspectionId)].map((doc) => {
                  const insp = doc.inspectionId ? d.inspections.find((x) => x.id === doc.inspectionId) : null;
                  return (
                    <li key={doc.id} className="group flex items-start gap-2 text-[12.5px]">
                      <FileIcon />
                      <div className="min-w-0 flex-1">
                        <a href={`/api/compliance/items/${id}/documents/${doc.id}`} target="_blank" rel="noreferrer" className="block truncate text-ink hover:text-accent">
                          {doc.fileName}
                        </a>
                        <div className="text-[11.5px] text-ink-3">
                          {insp ? `Kontroll ${insp.performedDate}` : (doc.description ?? 'Allmänt')} · {fmtBytes(doc.sizeBytes)}
                        </div>
                      </div>
                      {write && !insp?.signedAt && (
                        <button
                          type="button"
                          title="Ta bort"
                          className="text-ink-3 opacity-0 hover:text-bad group-hover:opacity-100"
                          onClick={() => call(`/compliance/items/${id}/documents/${doc.id}`, 'DELETE')}
                        >
                          ×
                        </button>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </Card>
        </div>
      </div>

      <InspectionDialog item={d} open={registering} onClose={() => setRegistering(false)} onSaved={setD} />
      <VoidDialog
        inspection={voiding}
        onClose={() => setVoiding(null)}
        onSave={async (reason) => {
          if (voiding && (await call(`/compliance/inspections/${voiding.id}/void`, 'POST', { reason }))) setVoiding(null);
        }}
      />
      <RemedyDialog
        inspection={remedy}
        onClose={() => setRemedy(null)}
        onSave={async (remediedAt, note) => {
          if (remedy && (await call(`/compliance/inspections/${remedy.id}/remedied`, 'POST', { remediedAt, note: note || null }))) setRemedy(null);
        }}
      />
    </>
  );
}

function VoidDialog({ inspection, onClose, onSave }: { inspection: Inspection | null; onClose: () => void; onSave: (reason: string) => void }) {
  const [reason, setReason] = useState('');
  useEffect(() => setReason(''), [inspection]);
  return (
    <Dialog open={!!inspection} onClose={onClose} title="Makulera kontroll">
      <div className="space-y-4">
        <p className="text-[13px] text-ink-2">
          En signerad kontroll kan inte tas bort. Makulerad ligger den kvar i historiken med protokoll, men räknas inte när nästa kontrolldatum beräknas.
        </p>
        <Field label="Varför makuleras kontrollen?">
          <Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Till exempel: registrerad på fel anläggning" />
        </Field>
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>
            Avbryt
          </Button>
          <Button variant="danger" disabled={reason.trim().length < 3} onClick={() => onSave(reason.trim())}>
            Makulera
          </Button>
        </div>
      </div>
    </Dialog>
  );
}

function RemedyDialog({ inspection, onClose, onSave }: { inspection: Inspection | null; onClose: () => void; onSave: (date: string, note: string) => void }) {
  const [date, setDate] = useState(todayIso());
  const [note, setNote] = useState('');
  useEffect(() => {
    setDate(todayIso());
    setNote('');
  }, [inspection]);
  return (
    <Dialog open={!!inspection} onClose={onClose} title="Anmärkningar åtgärdade">
      <div className="space-y-4">
        <Field label="Åtgärdat datum">
          <Input type="date" value={date} max={todayIso()} onChange={(e) => setDate(e.target.value)} />
        </Field>
        <Field label="Vad gjordes">
          <Input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Till exempel: filter bytta, flöden injusterade" />
        </Field>
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>
            Avbryt
          </Button>
          <Button onClick={() => onSave(date, note)}>Spara</Button>
        </div>
      </div>
    </Dialog>
  );
}

function Info({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="mb-3 last:mb-0">
      <div className="text-[12px] text-ink-3">{label}</div>
      <div className="mt-0.5 text-[13px]">{children}</div>
    </div>
  );
}

function FileIcon() {
  return (
    <svg width="13" height="13" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden className="mt-0.5 shrink-0 text-ink-3">
      <path d="M6 3h6l3 3v11H6zM12 3v3h3" />
    </svg>
  );
}
