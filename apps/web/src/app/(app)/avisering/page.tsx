'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { NewBillingRunDialog } from '@/components/new-billing-run';
import { Badge, Button, Card, PageHeader, Stat, Table, Td } from '@/components/ui';
import { api } from '@/lib/api';
import { fmtMonth, fmtOre } from '@/lib/format';
import { useSession } from '@/lib/session';
import { RUN_STATUS, RunRow } from '@/lib/billing';

export default function BillingPage() {
  const { me, active, can, version } = useSession();
  const canRun = me.companies.some((c) => can('billing.run', c.companyId));
  const router = useRouter();
  const [runs, setRuns] = useState<RunRow[] | null>(null);
  const [open, setOpen] = useState(false);

  const [reload, setReload] = useState(0);
  useEffect(() => {
    api<RunRow[]>('/billing-runs').then(setRuns);
  }, [version, reload]);

  const drafts = runs?.filter((r) => r.status === 'draft' && (!active || r.companyId === active.companyId)) ?? [];
  // I ett valt bolag finns högst en körning under arbete. I hela koncernen kan en ny körning skapas för de andra bolagen.
  const draft = active ? drafts[0] : undefined;
  const issued = runs?.filter((r) => r.status === 'issued') ?? [];
  const latest = issued[0];

  return (
    <>
      <PageHeader
        title="Avisering"
        description={
          active
            ? `Hyresavier för ${active.companyName} skapas ur avtalen, granskas och godkänns här.`
            : 'Hyresavier för hela koncernen. En körning kan omfatta flera bolag, en månad, ett kvartal, ett halvår, ett år eller en egen period.'
        }
        actions={
          <>
            <Link href="/fakturor">
              <Button variant="secondary">Alla fakturor</Button>
            </Link>
            {canRun &&
              (draft ? (
                <Button onClick={() => router.push(`/avisering/${draft.id}`)}>Fortsätt granska</Button>
              ) : (
                <Button onClick={() => setOpen(true)}>Ny aviseringskörning</Button>
              ))}
          </>
        }
      />

      <div className="mb-6 grid grid-cols-2 lg:grid-cols-4 gap-3">
        <Stat label="Senast aviserade period" value={<span className="text-[17px]">{latest ? latest.periodLabel ?? fmtMonth(latest.periodMonth) : '–'}</span>} sub={latest ? `körning ${latest.runNr}` : 'ingen körning ännu'} />
        <Stat label="Belopp i senaste körningen" value={latest ? fmtOre(latest.totalOre) : '–'} sub={latest ? `${latest.invoiceCount} avier inkl. moms` : undefined} />
        <Stat label="Ej skickade" value={runs ? issued.reduce((s, r) => s + r.queuedCount, 0) : '–'} sub="avier som väntar på utskick" />
        <Stat label="Under granskning" value={runs ? runs.filter((r) => r.status === 'draft').length : '–'} sub="körningar som inte godkänts" />
      </div>

      {drafts.map((draft) => (
        <Card key={draft.id} className="mb-6 flex items-center gap-4 px-4 py-3.5">
          <Badge tone="warn">Under granskning</Badge>
          <div className="min-w-0 flex-1 text-[13px]">
            <span className="font-medium">
              Körning {draft.runNr} för {draft.periodLabel ?? fmtMonth(draft.periodMonth)}
              {!active ? ` · ${draft.companyName}` : ''}
            </span>
            <span className="text-ink-2">
              {' '}
              · {draft.invoiceCount} avier · {fmtOre(draft.totalOre)}
              {draft.blockingCount ? ` · ${draft.blockingCount} fel att rätta` : ''}
              {draft.warningCount ? ` · ${draft.warningCount} varningar` : ''}
            </span>
          </div>
          <Link href={`/avisering/${draft.id}`}>
            <Button size="sm">Granska</Button>
          </Link>
        </Card>
      ))}

      <Table head={['Körning', 'Period', ...(active ? [] : ['Bolag']), 'Fakturadatum', 'Avier', 'Belopp inkl. moms', 'Utskick', 'Status']} empty="Inga aviseringskörningar ännu.">
        {runs?.map((r) => {
          const s = RUN_STATUS[r.status];
          return (
            <tr key={r.id} className="cursor-pointer hover:bg-subtle/60" onClick={() => router.push(`/avisering/${r.id}`)}>
              <Td className="font-medium tabular">
                <Link href={`/avisering/${r.id}`}>{r.runNr}</Link>
              </Td>
              <Td sortValue={r.periodMonth}>
                {r.periodLabel ?? fmtMonth(r.periodMonth)}
                {r.periodKind && r.periodKind !== 'month' && (
                  <span className="ml-1.5 text-[12px] text-ink-3">{r.invoiceMode === 'combined' ? 'samlad faktura' : 'en avi per månad'}</span>
                )}
              </Td>
              {!active && <Td className="text-ink-2">{r.companyName}</Td>}
              <Td className="tabular text-ink-2">{r.invoiceDate}</Td>
              <Td className="tabular">{r.invoiceCount}</Td>
              <Td className="tabular">{fmtOre(r.totalOre)}</Td>
              <Td className="text-ink-2">
                {r.status === 'issued' ? (r.queuedCount ? `${r.queuedCount} väntar` : r.failedCount ? `${r.failedCount} misslyckades` : 'Klart') : '–'}
              </Td>
              <Td>
                <Badge tone={s.tone}>{s.label}</Badge>
              </Td>
            </tr>
          );
        })}
      </Table>

      <NewBillingRunDialog
        open={open}
        onClose={() => setOpen(false)}
        onCreated={(id) => {
          if (id) router.push(`/avisering/${id}`);
          else setReload((n) => n + 1);
        }}
      />
    </>
  );
}
