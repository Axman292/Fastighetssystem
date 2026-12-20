'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { LinkButton, PortalTitle, usePortal } from '@/components/portal-frame';
import { Empty, InvoiceCard, Section } from '@/components/portal-parts';
import { PortalNotices } from '@/components/portal-notices';
import { Badge, Card, ErrorNote } from '@/components/ui';
import { fmtOre, OBJECT_TYPE_LABEL } from '@/lib/format';
import { CASE_TONE, fmtDay, portalApi, PortalOverview } from '@/lib/portal';

/** Hyresgästens startsida: vad som ska betalas, avtalet, pågående ärenden och nya meddelanden. */
export default function PortalHome() {
  const { me } = usePortal();
  const [o, setO] = useState<PortalOverview | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    portalApi<PortalOverview>('/portal/overview').then(setO, (e) => setError(e.message));
  }, []);

  const first = me.customer.name.split(' ')[0];
  return (
    <>
      <PortalTitle title={`Hej ${first}!`} description={me.settings.welcomeText ?? `Här ser du dina avier, ditt avtal och dina ärenden hos ${me.company.name}.`} />
      <ErrorNote message={error} />
      {o && (
        <>
          <div className="grid grid-cols-2 gap-3">
            <Card className="px-4 py-3.5">
              <div className="text-[12px] text-ink-3">Att betala</div>
              <div className="mt-1 text-[20px] font-semibold tabular tracking-[-0.02em]">{fmtOre(o.toPayOre)}</div>
              <div className="mt-0.5 text-[12px] text-ink-3">{o.overdueCount ? <span className="text-bad">{o.overdueCount} förfallen</span> : o.toPayOre ? 'Inget förfallet' : 'Allt är betalt'}</div>
            </Card>
            <Card className="px-4 py-3.5">
              <div className="text-[12px] text-ink-3">Pågående ärenden</div>
              <div className="mt-1 text-[20px] font-semibold tabular tracking-[-0.02em]">{o.openCases.length}</div>
              <div className="mt-0.5 text-[12px] text-ink-3">{me.unreadMessages ? `${me.unreadMessages} olästa meddelanden` : 'Inga olästa meddelanden'}</div>
            </Card>
          </div>

          {o.notices.length > 0 && (
            <Section title="Anslagstavlan" action={<Link href="/mina-sidor/meddelanden" className="text-[13px] text-accent hover:underline">Alla anslag och meddelanden</Link>}>
              <PortalNotices notices={o.notices.slice(0, 3)} compact />
            </Section>
          )}

          <Section title="Nästa avi" action={<Link href="/mina-sidor/avier" className="text-[13px] text-accent hover:underline">Alla avier</Link>}>
            {o.nextInvoice ? <InvoiceCard inv={o.nextInvoice} company={me.company} highlight /> : <Empty>Du har inget att betala just nu.</Empty>}
          </Section>

          <Section
            title="Felanmälan"
            action={me.settings.allowFaultReports ? <LinkButton href="/mina-sidor/felanmalan/ny" className="h-8 text-[13px]">Gör en felanmälan</LinkButton> : undefined}
          >
            {o.openCases.length ? (
              <Card className="divide-y divide-line">
                {o.openCases.map((c) => (
                  <Link key={c.id} href={`/mina-sidor/felanmalan/${c.id}`} className="block px-4 py-3 hover:bg-subtle/60">
                    <div className="truncate text-[14px] font-medium">{c.title}</div>
                    <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1">
                      <Badge tone={CASE_TONE(c.status)}>{c.statusLabel}</Badge>
                      <span className="text-[12px] text-ink-3">Ärende {c.orderNr} · {fmtDay(c.createdAt)}</span>
                    </div>
                  </Link>
                ))}
              </Card>
            ) : (
              <Empty>Inga pågående ärenden.</Empty>
            )}
          </Section>

          {o.messages.length > 0 && (
            <Section title="Senaste meddelanden" action={<Link href="/mina-sidor/meddelanden" className="text-[13px] text-accent hover:underline">Alla meddelanden</Link>}>
              <Card className="divide-y divide-line">
                {o.messages.map((m) => (
                  <Link key={m.id} href={`/mina-sidor/meddelanden#${m.id}`} className="block px-4 py-3 hover:bg-subtle/60">
                    <div className="flex items-center gap-2">
                      {!m.readAt && <span className="size-2 shrink-0 rounded-full bg-accent" aria-label="Oläst" />}
                      <span className="truncate text-[14px] font-medium">{m.subject}</span>
                    </div>
                    <div className="mt-0.5 line-clamp-1 text-[12.5px] text-ink-3">{fmtDay(m.sentAt)} · {m.body}</div>
                  </Link>
                ))}
              </Card>
            </Section>
          )}

          <Section title="Ditt boende" action={<Link href="/mina-sidor/avtal" className="text-[13px] text-accent hover:underline">Avtal och nycklar</Link>}>
            {o.contracts.length ? (
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                {o.contracts.flatMap((k) =>
                  k.objects.map((x) => (
                    <Card key={`${k.id}-${x.objectNr}`} className="px-4 py-3.5">
                      <div className="text-[12px] text-ink-3">{OBJECT_TYPE_LABEL[x.type] ?? x.type} {x.apartmentNr ?? x.objectNr}</div>
                      <div className="mt-0.5 text-[14px] font-medium">{x.addressLine ?? x.propertyName}</div>
                      <div className="mt-1 text-[12.5px] text-ink-3">
                        {[x.rooms ? `${x.rooms} rok` : null, x.areaM2 ? `${x.areaM2} m²` : null, `${fmtOre(k.monthlyOre + k.monthlyVatOre)}/mån`].filter(Boolean).join(' · ')}
                      </div>
                    </Card>
                  )),
                )}
              </div>
            ) : (
              <Empty>Inget gällande avtal.</Empty>
            )}
          </Section>

          <Section title="Kontakt">
            <Card className="px-4 py-3.5 text-[13.5px] leading-relaxed">
              <div className="font-medium">{me.company.name}</div>
              {me.company.phone && <div>Telefon: <a className="text-accent hover:underline" href={`tel:${me.company.phone.replace(/[^\d+]/g, '')}`}>{me.company.phone}</a></div>}
              {me.company.email && <div>E-post: <a className="text-accent hover:underline" href={`mailto:${me.company.email}`}>{me.company.email}</a></div>}
              {me.company.website && <div>Webb: <a className="text-accent hover:underline" href={/^https?:/.test(me.company.website) ? me.company.website : `https://${me.company.website}`} target="_blank" rel="noopener">{me.company.website}</a></div>}
              <p className="mt-2 text-[12.5px] text-ink-3">Vid akuta fel som vattenläcka, strömavbrott eller utelåsning, ring oss eller jouren direkt.</p>
            </Card>
          </Section>
        </>
      )}
    </>
  );
}
