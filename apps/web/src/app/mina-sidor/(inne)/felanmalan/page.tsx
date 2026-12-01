'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { LinkButton, PortalTitle, usePortal } from '@/components/portal-frame';
import { Empty, Section } from '@/components/portal-parts';
import { Badge, Card, ErrorNote } from '@/components/ui';
import { CASE_TONE, fmtDay, portalApi, PortalCase } from '@/lib/portal';

export default function PortalCases() {
  const { me } = usePortal();
  const [list, setList] = useState<PortalCase[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    portalApi<PortalCase[]>('/portal/cases').then(setList, (e) => setError(e.message));
  }, []);
  const open = list?.filter((c) => !['done', 'closed', 'cancelled'].includes(c.status)) ?? [];
  const done = list?.filter((c) => !open.includes(c)) ?? [];
  const row = (c: PortalCase) => (
    <Link key={c.id} href={`/mina-sidor/felanmalan/${c.id}`} className="block px-4 py-3 hover:bg-subtle/60">
      <div className="truncate text-[14px] font-medium">{c.title}</div>
      <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1">
        <Badge tone={CASE_TONE(c.status)}>{c.statusLabel}</Badge>
        <span className="text-[12px] text-ink-3">
          Ärende {c.orderNr} · {c.categoryLabel} · {fmtDay(c.createdAt)}
        </span>
      </div>
    </Link>
  );
  return (
    <>
      <PortalTitle
        title="Felanmälan"
        description="Anmäl fel i din lägenhet eller lokal och följ ärendet här."
        actions={me.settings.allowFaultReports ? <LinkButton href="/mina-sidor/felanmalan/ny">Gör en felanmälan</LinkButton> : undefined}
      />
      {!me.settings.allowFaultReports && (
        <Card className="mb-4 p-4 text-[13.5px] text-ink-2">Felanmälan görs just nu inte här. Kontakta {me.company.name}{me.company.phone ? ` på ${me.company.phone}` : ''}.</Card>
      )}
      <ErrorNote message={error} />
      {list && (
        <>
          <Section title="Pågående">{open.length ? <Card className="divide-y divide-line">{open.map(row)}</Card> : <Empty>Inga pågående ärenden.</Empty>}</Section>
          {done.length > 0 && (
            <Section title="Avslutade">
              <Card className="divide-y divide-line">{done.map(row)}</Card>
            </Section>
          )}
        </>
      )}
    </>
  );
}
