'use client';

import { useEffect, useState } from 'react';
import { PortalTitle, usePortal } from '@/components/portal-frame';
import { Empty, Section } from '@/components/portal-parts';
import { PortalNotices } from '@/components/portal-notices';
import { Card, cx, ErrorNote } from '@/components/ui';
import { fmtDay, portalApi, PortalMessage, PortalNotice } from '@/lib/portal';

export default function PortalMessages() {
  const { refresh } = usePortal();
  const [list, setList] = useState<PortalMessage[] | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notices, setNotices] = useState<PortalNotice[]>([]);

  useEffect(() => {
    portalApi<PortalNotice[]>('/portal/notices').then(setNotices, () => setNotices([]));
    portalApi<PortalMessage[]>('/portal/messages').then((l) => {
      setList(l);
      const hash = window.location.hash.slice(1);
      if (hash && l.some((m) => m.id === hash)) toggle(hash, l);
    }, (e) => setError(e.message));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function toggle(id: string, l = list) {
    setOpen((cur) => (cur === id ? null : id));
    const m = l?.find((x) => x.id === id);
    if (m && !m.readAt) {
      await portalApi(`/portal/messages/${id}/read`, { method: 'POST' }).catch(() => undefined);
      setList((cur) => cur?.map((x) => (x.id === id ? { ...x, readAt: new Date().toISOString() } : x)) ?? null);
      refresh().catch(() => undefined);
    }
  }

  return (
    <>
      <PortalTitle title="Meddelanden" description="Information från din hyresvärd, till exempel om avstängt vatten eller arbeten i huset." />
      <ErrorNote message={error} />
      {notices.length > 0 && (
        <div className="mb-6">
          <Section title="Anslagstavlan">
            <PortalNotices notices={notices} />
          </Section>
        </div>
      )}
      {notices.length > 0 && <h2 className="mb-2.5 text-[14px] font-semibold">Dina meddelanden</h2>}
      {list &&
        (list.length ? (
          <Card className="divide-y divide-line">
            {list.map((m) => (
              <div key={m.id} id={m.id}>
                <button type="button" onClick={() => toggle(m.id)} aria-expanded={open === m.id} className="flex w-full items-start gap-2.5 px-4 py-3 text-left hover:bg-subtle/60">
                  <span className={cx('mt-1.5 size-2 shrink-0 rounded-full', m.readAt ? 'bg-transparent' : 'bg-accent')} aria-label={m.readAt ? undefined : 'Oläst'} />
                  <span className="min-w-0 flex-1">
                    <span className={cx('block text-[14px]', !m.readAt && 'font-semibold')}>{m.subject}</span>
                    <span className="block text-[12px] text-ink-3">{fmtDay(m.sentAt)}</span>
                  </span>
                </button>
                {open === m.id && <div className="whitespace-pre-wrap px-4 pb-4 pl-[34px] text-[14px] leading-relaxed text-ink-2">{m.body}</div>}
              </div>
            ))}
          </Card>
        ) : (
          <Empty>Inga meddelanden än.</Empty>
        ))}
    </>
  );
}
