'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { Badge, Button, PageHeader, Table, Td, formatDateTime } from '@/components/ui';
import { api } from '@/lib/api';
import { Letter } from '@/lib/messages';
import { useSession } from '@/lib/session';

export default function LettersPage() {
  const { active, can, version } = useSession();
  const [rows, setRows] = useState<Letter[] | null>(null);

  useEffect(() => {
    api<Letter[]>('/letters').then(setRows);
  }, [version]);

  return (
    <>
      <PageHeader
        title="Brev"
        description="Skriv brev till hyresgästerna och skriv ut dem som PDF, ett brev per hyresgäst med adressen där fönsterkuvertet har sin ruta. Allt sparas här och på varje hyresgäst."
        actions={
          active &&
          can('message.send') && (
            <Link href="/brev/ny">
              <Button>Nytt brev</Button>
            </Link>
          )
        }
      />
      {!active && <p className="mb-3 text-[12px] text-ink-3">Välj ett bolag för att skriva ett nytt brev. Listan visar hela koncernen.</p>}
      <Table head={['Nr', 'Brev', 'Hyresgäster', 'Skapat', 'Status', '']} empty="Inga brev är skrivna ännu.">
        {rows?.map((r) => (
          <tr key={r.id} className="hover:bg-subtle/50">
            <Td className="tabular text-ink-2">{r.letterNr}</Td>
            <Td className="font-medium">
              <Link href={`/brev/${r.id}`} className="hover:underline">
                {r.name}
              </Link>
              <div className="max-w-[340px] truncate text-[12px] font-normal text-ink-3">{r.subject}</div>
              {!active && <div className="text-[12px] font-normal text-ink-3">{r.companyName}</div>}
            </Td>
            <Td className="tabular">
              {r.recipientCount}
              {r.missingAddress > 0 && <div className="text-[12px] text-warn">{r.missingAddress} saknar adress</div>}
            </Td>
            <Td className="text-[12px] text-ink-2">
              {formatDateTime(r.createdAt)}
              {r.createdByName && <div className="text-ink-3">{r.createdByName}</div>}
            </Td>
            <Td>{r.printedAt ? <Badge tone="good">Utskrivet</Badge> : <Badge tone="accent">Ej utskrivet</Badge>}</Td>
            <Td className="text-right">
              <a href={`/api/letters/${r.id}/pdf`} target="_blank" rel="noopener">
                <Button size="sm" variant="secondary">
                  PDF
                </Button>
              </a>
            </Td>
          </tr>
        ))}
      </Table>
    </>
  );
}
