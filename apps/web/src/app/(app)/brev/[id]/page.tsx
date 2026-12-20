'use client';

import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, use, useCallback, useEffect, useState } from 'react';
import { LetterPaper } from '@/components/letter-paper';
import { Badge, Button, Dialog, ErrorNote, PageHeader, Stat, Table, Td, formatDateTime } from '@/components/ui';
import { api, ApiError } from '@/lib/api';
import { addressLines, LetterDetail, LetterRecipient } from '@/lib/messages';
import { useSession } from '@/lib/session';

export default function LetterPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  return (
    <Suspense>
      <LetterView id={id} />
    </Suspense>
  );
}

function LetterView({ id }: { id: string }) {
  const router = useRouter();
  const search = useSearchParams();
  const { can } = useSession();
  const [l, setL] = useState<LetterDetail | null>(null);
  const [open, setOpen] = useState<LetterRecipient | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => api<LetterDetail>(`/letters/${id}`).then(setL), [id]);
  useEffect(() => {
    load();
  }, [load]);

  async function remove() {
    if (!l) return;
    setBusy(true);
    setError(null);
    try {
      await api(`/letters/${id}`, { method: 'DELETE', companyId: l.companyId });
      router.push('/brev');
    } catch (e) {
      setError((e as ApiError).message);
      setBusy(false);
    }
  }

  if (!l) return null;
  const missing = l.recipients.filter((r) => r.missingAddress).length;
  const date = new Date(l.createdAt).toLocaleDateString('sv-SE');

  return (
    <>
      <div className="mb-2 text-[12px] text-ink-3">
        <Link href="/brev" className="hover:text-ink">
          Brev
        </Link>{' '}
        / {l.letterNr}
      </div>
      <PageHeader
        title={l.name}
        description={`Brev från ${l.companyName}, skapat ${formatDateTime(l.createdAt)}${l.createdByName ? ` av ${l.createdByName}` : ''}.`}
        actions={
          <>
            {can('message.send', l.companyId) && (
              <Button variant="ghost" onClick={() => setConfirmDelete(true)}>
                Ta bort
              </Button>
            )}
            <a href={`/api/letters/${l.id}/pdf`} target="_blank" rel="noopener" onClick={() => setTimeout(load, 1500)}>
              <Button>Skriv ut alla ({l.recipientCount})</Button>
            </a>
          </>
        }
      />

      {search.get('ny') && !l.printedAt && (
        <div className="mb-4 rounded-md bg-accent-soft px-3 py-2 text-[13px] text-accent">
          Brevet är sparat. Klicka på Skriv ut alla för att hämta PDF:en med ett brev per sida och skriv ut den. Adressen hamnar i fönsterkuvertets ruta.
        </div>
      )}

      <div className="mb-6 grid grid-cols-1 gap-3 sm:grid-cols-3">
        <Stat label="Brev" value={l.recipientCount} />
        <Stat label="Saknar adress" value={missing} sub={missing ? 'Märks på utskriften' : 'Alla har adress'} />
        <Stat label="Status" value={l.printedAt ? 'Utskrivet' : 'Ej utskrivet'} sub={l.printedAt ? formatDateTime(l.printedAt) : undefined} />
      </div>

      <Table head={['Hyresgäst', 'Adress', '']} empty="Inga mottagare.">
        {l.recipients.map((r) => (
          <tr key={r.id} className="hover:bg-subtle/50">
            <Td>
              {r.customerId ? (
                <Link href={`/kunder/${r.customerId}`} className="font-medium hover:underline">
                  {r.customerName}
                </Link>
              ) : (
                <span className="font-medium">{r.customerName}</span>
              )}
              {r.customerNr && <div className="text-[12px] text-ink-3">Kund {r.customerNr}</div>}
            </Td>
            <Td className="text-[12.5px] text-ink-2">{r.missingAddress ? <Badge tone="warn">Adress saknas</Badge> : addressLines(r.address).join(', ')}</Td>
            <Td className="whitespace-nowrap text-right">
              <Button size="sm" variant="ghost" onClick={() => setOpen(r)}>
                Visa
              </Button>
              <a href={`/api/letters/${l.id}/pdf?mottagare=${r.id}`} target="_blank" rel="noopener">
                <Button size="sm" variant="ghost">
                  PDF
                </Button>
              </a>
            </Td>
          </tr>
        ))}
      </Table>

      <Dialog open={!!open} onClose={() => setOpen(null)} title={open?.customerName ?? ''} wide>
        {open && (
          <div className="space-y-3">
            <div className="rounded-md bg-subtle p-4">
              <LetterPaper company={{ name: l.companyName }} name={open.customerName} address={open.missingAddress ? null : open.address} subject={open.subject} body={open.body} date={date} customerNr={open.customerNr} />
            </div>
            <div className="flex justify-end">
              <Button variant="ghost" onClick={() => setOpen(null)}>
                Stäng
              </Button>
            </div>
          </div>
        )}
      </Dialog>

      <Dialog open={confirmDelete} onClose={() => setConfirmDelete(false)} title="Ta bort brevet">
        <div className="space-y-3 text-[13px]">
          <p className="text-ink-2">Brevet och loggen på hyresgästerna tas bort. Brev som redan har postats påverkas inte.</p>
          <ErrorNote message={error} />
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setConfirmDelete(false)}>
              Avbryt
            </Button>
            <Button variant="danger" onClick={remove} disabled={busy}>
              {busy ? 'Tar bort…' : 'Ta bort'}
            </Button>
          </div>
        </div>
      </Dialog>
    </>
  );
}
