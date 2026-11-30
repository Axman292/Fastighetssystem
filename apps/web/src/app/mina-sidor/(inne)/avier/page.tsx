'use client';

import { useEffect, useState } from 'react';
import { PortalTitle, usePortal } from '@/components/portal-frame';
import { Empty, InvoiceCard, Section } from '@/components/portal-parts';
import { ErrorNote } from '@/components/ui';
import { portalApi, PortalInvoice } from '@/lib/portal';

export default function PortalInvoices() {
  const { me } = usePortal();
  const [list, setList] = useState<PortalInvoice[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    portalApi<PortalInvoice[]>('/portal/invoices').then(setList, (e) => setError(e.message));
  }, []);
  const open = list?.filter((i) => ['unpaid', 'overdue', 'partially_paid'].includes(i.state)).sort((a, b) => a.dueDate.localeCompare(b.dueDate)) ?? [];
  const done = list?.filter((i) => !open.includes(i)) ?? [];
  return (
    <>
      <PortalTitle title="Avier och betalningar" description="Betala med bankgiro och OCR-nummer. Det kan ta ett par bankdagar innan en betalning syns här." />
      <ErrorNote message={error} />
      {list && (
        <>
          <Section title="Att betala">
            {open.length ? <div className="space-y-3">{open.map((i) => <InvoiceCard key={i.id} inv={i} company={me.company} />)}</div> : <Empty>Du har inget att betala just nu.</Empty>}
          </Section>
          <Section title="Tidigare">
            {done.length ? <div className="space-y-3">{done.map((i) => <InvoiceCard key={i.id} inv={i} company={me.company} />)}</div> : <Empty>Inga tidigare avier.</Empty>}
          </Section>
        </>
      )}
    </>
  );
}
