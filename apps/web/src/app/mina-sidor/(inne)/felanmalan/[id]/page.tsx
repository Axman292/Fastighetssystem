'use client';

import Link from 'next/link';
import { use, useEffect, useState } from 'react';
import { PortalTitle } from '@/components/portal-frame';
import { Badge, Button, Card, cx, ErrorNote, formatDateTime } from '@/components/ui';
import { TextArea } from '@/components/work-order-form';
import { ApiError } from '@/lib/api';
import { CASE_TONE, fmtDay, portalApi, PortalCaseDetail } from '@/lib/portal';

const STEPS = [
  { key: 'received', label: 'Mottagen', statuses: ['new', 'assigned', 'in_progress', 'waiting', 'done', 'closed'] },
  { key: 'work', label: 'Under arbete', statuses: ['assigned', 'in_progress', 'waiting', 'done', 'closed'] },
  { key: 'done', label: 'Åtgärdad', statuses: ['done', 'closed'] },
];

export default function PortalCasePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const [v, setV] = useState<PortalCaseDetail | null>(null);
  const [msg, setMsg] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [fresh, setFresh] = useState(false);

  useEffect(() => {
    setFresh(new URLSearchParams(window.location.search).has('ny'));
    portalApi<PortalCaseDetail>(`/portal/cases/${id}`).then(setV, (e) => setError(e.message));
  }, [id]);

  async function send() {
    setBusy(true);
    setError(null);
    try {
      setV(await portalApi<PortalCaseDetail>(`/portal/cases/${id}/messages`, { method: 'POST', body: { body: msg } }));
      setMsg('');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Kunde inte skicka');
    }
    setBusy(false);
  }

  if (!v) return <ErrorNote message={error} />;
  const cancelled = v.status === 'cancelled';
  return (
    <>
      <Link href="/mina-sidor/felanmalan" className="mb-3 inline-block text-[13px] text-accent hover:underline">
        ← Alla ärenden
      </Link>
      <PortalTitle title={v.title} description={`Ärende ${v.orderNr} · ${v.category} · ${v.objectNr ? `${v.objectNr}, ` : ''}${v.propertyName}`} />
      {fresh && (
        <div className="mb-4 rounded-md bg-good-soft px-3.5 py-3 text-[13.5px] text-good" role="status">
          Tack! Vi har tagit emot din felanmälan. Du får besked här och med e-post när något händer.
        </div>
      )}
      <Card className="p-4 sm:p-5">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[12px] text-ink-3">Status</span>
          <Badge tone={CASE_TONE(v.status)}>{v.statusLabel}</Badge>
        </div>
        {!cancelled && (
          <ol className="mt-4 grid grid-cols-3 gap-2">
            {STEPS.map((s) => {
              const reached = s.statuses.includes(v.status);
              return (
                <li key={s.key}>
                  <div className={cx('h-1.5 rounded-full', reached ? 'bg-accent' : 'bg-subtle')} />
                  <div className={cx('mt-1.5 text-[12px]', reached ? 'text-ink' : 'text-ink-3')}>{s.label}</div>
                </li>
              );
            })}
          </ol>
        )}
        {v.scheduledDate && <p className="mt-3 text-[13px] text-ink-2">Planerat: {fmtDay(v.scheduledDate)}</p>}
      </Card>

      <h2 className="mb-2.5 mt-7 text-[14px] font-semibold">Händelser och meddelanden</h2>
      <Card className="divide-y divide-line">
        {v.events.map((e) => (
          <div key={e.id} className={cx('px-4 py-3', e.kind === 'you' && 'bg-accent-soft/40')}>
            <div className="text-[12px] text-ink-3">
              {formatDateTime(e.createdAt)} · {e.kind === 'you' ? 'Du' : e.kind === 'message' ? 'Hyresvärden' : 'Status'}
            </div>
            <div className="mt-0.5 whitespace-pre-wrap text-[14px]">{e.body}</div>
          </div>
        ))}
      </Card>

      {v.canWrite ? (
        <Card className="mt-4 space-y-3 p-4 sm:p-5">
          <label className="block text-[12.5px] font-medium text-ink-2" htmlFor="meddelande">
            Skriv till oss om ärendet
          </label>
          <TextArea id="meddelande" rows={3} value={msg} onChange={(e) => setMsg(e.target.value)} maxLength={2000} className="text-[14px]" />
          <ErrorNote message={error} />
          <Button onClick={send} disabled={busy || !msg.trim()} className="h-10 w-full sm:w-auto">
            {busy ? 'Skickar…' : 'Skicka meddelande'}
          </Button>
        </Card>
      ) : (
        <p className="mt-4 text-[13px] text-ink-3">Ärendet är avslutat. Gör en ny felanmälan om felet finns kvar.</p>
      )}
    </>
  );
}
