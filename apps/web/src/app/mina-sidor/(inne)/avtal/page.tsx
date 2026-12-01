'use client';

import { useEffect, useState } from 'react';
import { PortalTitle } from '@/components/portal-frame';
import { Empty, Section } from '@/components/portal-parts';
import { Badge, Card, ErrorNote } from '@/components/ui';
import { CONTRACT_TYPE_LABEL, fmtOre, OBJECT_TYPE_LABEL } from '@/lib/format';
import { fmtDay, PORTAL_CONTRACT_STATE, portalApi, PortalContract, PortalKeyReceipt } from '@/lib/portal';

const KEY_KIND: Record<string, string> = { key: 'Nyckel', tag: 'Tagg', card: 'Kort', code: 'Kod', remote: 'Fjärrkontroll', other: 'Övrigt' };

function Download({ href, children }: { href: string; children: React.ReactNode }) {
  return (
    <a href={href} target="_blank" rel="noopener" className="inline-flex h-9 items-center gap-1.5 rounded-md bg-surface px-3 text-[13px] font-medium text-ink shadow-card hover:bg-subtle">
      <svg width="15" height="15" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
        <path d="M10 3v10M6 9.5 10 13.5l4-4M4 16.5h12" />
      </svg>
      {children}
    </a>
  );
}

export default function PortalContracts() {
  const [data, setData] = useState<{ contracts: PortalContract[]; keys: PortalKeyReceipt[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    portalApi<{ contracts: PortalContract[]; keys: PortalKeyReceipt[] }>('/portal/contracts').then(setData, (e) => setError(e.message));
  }, []);
  return (
    <>
      <PortalTitle title="Avtal och nycklar" description="Ladda ner ditt hyresavtal och se vilka nycklar du har kvitterat ut." />
      <ErrorNote message={error} />
      {data && (
        <>
          <Section title="Avtal">
            {data.contracts.length ? (
              <div className="space-y-3">
                {data.contracts.map((k) => {
                  const st = PORTAL_CONTRACT_STATE[k.state];
                  return (
                    <Card key={k.id} className="p-4 sm:p-5">
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div>
                          <div className="text-[13px] text-ink-3">Avtal nr {k.contractNr} · {CONTRACT_TYPE_LABEL[k.type] ?? 'Övrigt'}</div>
                          <div className="mt-0.5 text-[15px] font-medium">
                            {k.objects.map((x) => `${OBJECT_TYPE_LABEL[x.type] ?? x.type} ${x.apartmentNr ?? x.objectNr}`).join(', ')}
                          </div>
                          <div className="text-[13px] text-ink-2">{k.objects[0]?.addressLine ?? k.objects[0]?.propertyName}</div>
                        </div>
                        <Badge tone={st.tone}>{st.label}</Badge>
                      </div>
                      <dl className="mt-4 grid grid-cols-2 gap-x-4 gap-y-3 text-[13px] sm:grid-cols-4">
                        <div>
                          <dt className="text-[12px] text-ink-3">Från</dt>
                          <dd>{fmtDay(k.startDate)}</dd>
                        </div>
                        <div>
                          <dt className="text-[12px] text-ink-3">{k.state === 'notice' ? 'Flyttar' : 'Till'}</dt>
                          <dd>{k.endDate ? fmtDay(k.endDate) : 'Tills vidare'}</dd>
                        </div>
                        <div>
                          <dt className="text-[12px] text-ink-3">Hyra per månad</dt>
                          <dd className="tabular">{fmtOre(k.monthlyOre + k.monthlyVatOre)}</dd>
                        </div>
                        <div>
                          <dt className="text-[12px] text-ink-3">Uppsägningstid</dt>
                          <dd>{k.noticeMonths} mån</dd>
                        </div>
                      </dl>
                      <div className="mt-4 flex flex-wrap gap-2">
                        <Download href={`/api/portal/contracts/${k.id}/pdf`}>Hyresavtal (PDF)</Download>
                        {k.hasResponsibility && <Download href={`/api/portal/contracts/${k.id}/gransdragning.pdf`}>Gränsdragningslista</Download>}
                      </div>
                    </Card>
                  );
                })}
              </div>
            ) : (
              <Empty>Du har inget avtal hos oss just nu.</Empty>
            )}
          </Section>

          <Section title="Nycklar">
            {data.keys.length ? (
              <Card className="divide-y divide-line">
                {data.keys.map((r) => (
                  <div key={r.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
                    <div className="min-w-0">
                      <div className="text-[14px] font-medium">
                        {r.keys.map((k) => `${KEY_KIND[k.kind] ?? 'Nyckel'} ${k.keyNr}${k.count > 1 ? ` ×${k.count}` : ''}`).join(', ')}
                      </div>
                      <div className="text-[12px] text-ink-3">
                        Kvittens {r.receiptNr} · utlämnad {fmtDay(r.handedOutOn)}
                        {r.objectNr ? ` · ${r.objectNr}` : ''}
                      </div>
                    </div>
                    <a href={`/api/portal/keys/${r.id}/pdf`} target="_blank" rel="noopener" className="text-[13px] font-medium text-accent hover:underline">
                      Kvittens (PDF)
                    </a>
                  </div>
                ))}
              </Card>
            ) : (
              <Empty>Inga nyckelkvittenser registrerade.</Empty>
            )}
          </Section>
        </>
      )}
    </>
  );
}
