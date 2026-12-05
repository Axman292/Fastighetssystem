'use client';

import Link from 'next/link';
import { FormEvent, use, useCallback, useEffect, useRef, useState } from 'react';
import { Badge, Button, Card, ErrorNote, PageHeader, formatDateTime } from '@/components/ui';
import { TextArea } from '@/components/work-order-form';
import { ApiError, api } from '@/lib/api';
import { formatDate } from '@/lib/format';

interface MyOrder {
  id: string;
  companyName: string;
  orderNr: number;
  title: string;
  description: string | null;
  location: string | null;
  priority: string;
  priorityLabel: string;
  status: string;
  statusLabel: string;
  propertyName: string;
  addressLine: string | null;
  postalCode: string | null;
  city: string | null;
  objectNr: string | null;
  apartmentNr: string | null;
  floor: number | null;
  reporterName: string | null;
  reporterPhone: string | null;
  masterKeyOk: boolean;
  accessNote: string | null;
  dueDate: string | null;
  scheduledDate: string | null;
  overdue: boolean;
  createdAt: string;
  events: { id: string; kind: string; body: string | null; author: string | null; createdAt: string }[];
  photos: { id: string; fileName: string }[];
}

/** En felanmälan som tilldelats den inloggade: var, vad, tillträde och knappar för att påbörja och klarmarkera. */
export default function MyWorkOrderPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const [w, setW] = useState<MyOrder | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [comment, setComment] = useState('');
  const [busy, setBusy] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const load = useCallback(() => {
    api<MyOrder>(`/my-work/work-orders/${id}`).then(setW).catch((e: ApiError) => setError(e.message));
  }, [id]);
  useEffect(load, [load]);

  if (!w) return error ? <ErrorNote message={error} /> : null;

  const call = async (path: string, body: unknown) => {
    setBusy(true);
    setError(null);
    try {
      setW(await api<MyOrder>(`/my-work/work-orders/${id}${path}`, { method: 'POST', body }));
      return true;
    } catch (e) {
      setError((e as ApiError).message);
      return false;
    } finally {
      setBusy(false);
    }
  };

  const sendComment = async (e: FormEvent) => {
    e.preventDefault();
    if (await call('/comments', { body: comment })) setComment('');
  };

  async function upload(files: FileList | null) {
    if (!files?.length) return;
    const fd = new FormData();
    for (const f of Array.from(files).slice(0, 5)) fd.append('photos', f);
    setError(null);
    const res = await fetch(`/api/my-work/work-orders/${id}/photos`, { method: 'POST', body: fd, credentials: 'same-origin' });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) setError(body.message ?? 'Kunde inte spara bilderna');
    else setW(body);
    if (fileRef.current) fileRef.current.value = '';
  }

  const open = ['new', 'assigned', 'in_progress', 'waiting'].includes(w.status);
  const address = [w.addressLine, [w.postalCode, w.city].filter(Boolean).join(' ')].filter(Boolean).join(', ');

  return (
    <>
      <PageHeader
        eyebrow={<Link href="/mina-uppgifter">Mina uppgifter</Link>}
        title={w.title}
        description={`Ärende ${w.orderNr} · ${w.companyName}`}
      />
      <div className="mb-4 flex flex-wrap gap-2">
        <Badge tone={w.status === 'done' ? 'good' : w.status === 'in_progress' ? 'accent' : 'neutral'}>{w.statusLabel}</Badge>
        {w.priority !== 'normal' && w.priority !== 'low' && <Badge tone={w.priority === 'urgent' ? 'bad' : 'warn'}>{w.priorityLabel}</Badge>}
        {w.dueDate && <Badge tone={w.overdue ? 'bad' : 'neutral'}>Klart senast {formatDate(w.dueDate)}</Badge>}
      </div>
      <ErrorNote message={error} />

      {open && (
        <div className="my-4 grid grid-cols-2 gap-2 sm:flex">
          {w.status !== 'in_progress' && (
            <Button variant="secondary" className="h-11 sm:h-8" disabled={busy} onClick={() => call('/status', { status: 'in_progress' })}>
              Jag har börjat
            </Button>
          )}
          {w.status !== 'waiting' && (
            <Button variant="secondary" className="h-11 sm:h-8" disabled={busy} onClick={() => call('/status', { status: 'waiting' })}>
              Väntar på något
            </Button>
          )}
          <Button className="col-span-2 h-11 sm:h-8" disabled={busy} onClick={() => call('/status', { status: 'done', message: comment || null }).then((ok) => ok && setComment(''))}>
            Klart, felet är åtgärdat
          </Button>
        </div>
      )}

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <Card className="px-5 py-4">
          <h2 className="mb-2 text-[13px] font-semibold">Var</h2>
          <div className="text-[14px]">{w.propertyName}</div>
          {address && <div className="text-[13px] text-ink-2">{address}</div>}
          {(w.objectNr || w.location) && (
            <div className="mt-1 text-[13px] text-ink-2">
              {[w.objectNr && `Objekt ${w.objectNr}`, w.apartmentNr && `lgh ${w.apartmentNr}`, w.floor !== null && `våning ${w.floor}`, w.location].filter(Boolean).join(' · ')}
            </div>
          )}
          <h2 className="mb-1 mt-4 text-[13px] font-semibold">Tillträde</h2>
          <div className="text-[13px]">{w.masterKeyOk ? 'Ok att gå in med huvudnyckel' : 'Inte ok med huvudnyckel, kontakta anmälaren först'}</div>
          {w.accessNote && <div className="mt-1 whitespace-pre-wrap text-[13px] text-ink-2">{w.accessNote}</div>}
          {(w.reporterName || w.reporterPhone) && (
            <>
              <h2 className="mb-1 mt-4 text-[13px] font-semibold">Anmälare</h2>
              <div className="text-[13px]">
                {w.reporterName}
                {w.reporterPhone && (
                  <>
                    {w.reporterName ? ' · ' : ''}
                    <a href={`tel:${w.reporterPhone.replace(/[^\d+]/g, '')}`} className="text-accent hover:underline">
                      {w.reporterPhone}
                    </a>
                  </>
                )}
              </div>
            </>
          )}
        </Card>
        <Card className="px-5 py-4">
          <h2 className="mb-2 text-[13px] font-semibold">Vad</h2>
          <p className="whitespace-pre-wrap text-[13.5px]">{w.description ?? 'Ingen beskrivning.'}</p>
          {w.photos.length > 0 && (
            <div className="mt-3 grid grid-cols-3 gap-2">
              {w.photos.map((p) => (
                <a key={p.id} href={`/api/my-work/work-orders/${w.id}/photos/${p.id}`} target="_blank" rel="noreferrer" className="block overflow-hidden rounded-md ring-1 ring-line">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={`/api/my-work/work-orders/${w.id}/photos/${p.id}`} alt={p.fileName} className="aspect-square w-full object-cover" />
                </a>
              ))}
            </div>
          )}
          <input ref={fileRef} type="file" accept="image/*" multiple className="hidden" onChange={(e) => upload(e.target.files)} />
          <Button variant="secondary" className="mt-3" onClick={() => fileRef.current?.click()}>
            Lägg till bild
          </Button>
        </Card>
      </div>

      <Card className="mt-4">
        <h2 className="border-b border-line px-5 py-3 text-[13px] font-semibold">Anteckningar och händelser</h2>
        <form onSubmit={sendComment} className="space-y-2 border-b border-line px-5 py-4">
          <TextArea rows={3} value={comment} onChange={(e) => setComment(e.target.value)} placeholder="Vad du gjorde, vad som behövs, till exempel reservdelar" aria-label="Anteckning" />
          <div className="flex justify-end">
            <Button type="submit" variant="secondary" disabled={busy || !comment.trim()}>
              Spara anteckning
            </Button>
          </div>
        </form>
        <ul className="divide-y divide-line">
          {[...w.events].reverse().map((e) => (
            <li key={e.id} className="px-5 py-3">
              {e.body && <p className="whitespace-pre-wrap text-[13px]">{e.body}</p>}
              <div className="mt-0.5 text-[12px] text-ink-3">
                {e.author ?? 'Systemet'} · {formatDateTime(e.createdAt)}
              </div>
            </li>
          ))}
        </ul>
      </Card>
    </>
  );
}
