'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import { FormDialog } from '@/components/form';
import { Badge, Button, ErrorNote, PageHeader, Table, Td } from '@/components/ui';
import { api } from '@/lib/api';
import { CONTRACT_TYPE_LABEL } from '@/lib/format';
import { ResponsibilityTemplate, StandardList } from '@/lib/responsibility';
import { useSession } from '@/lib/session';

export default function ResponsibilityTemplatesPage() {
  const { active, can, version } = useSession();
  const router = useRouter();
  const [rows, setRows] = useState<ResponsibilityTemplate[] | null>(null);
  const [standards, setStandards] = useState<StandardList[]>([]);
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    api<ResponsibilityTemplate[]>('/responsibility/templates')
      .then(setRows)
      .catch((e) => setError(e.message));
    api<StandardList[]>('/responsibility/standards').then(setStandards);
  }, []);
  useEffect(load, [load, version]);

  const canWrite = !!active && can('contract.write');
  const showCompany = !active;
  const start: Record<string, string> = { blank: 'Tom lista' };
  for (const s of standards) start[`s:${s.key}`] = `${s.name} (${s.itemCount} rader)`;
  for (const t of rows ?? []) if (t.companyId === active?.companyId) start[`t:${t.id}`] = `Kopia av ${t.name}`;

  return (
    <>
      <div className="mb-2 text-[12px] text-ink-3">
        <Link href="/avtal" className="hover:text-ink">
          Avtal
        </Link>{' '}
        / Gränsdragning
      </div>
      <PageHeader
        title="Gränsdragningslistor"
        description="Mallar för vem som ansvarar för drift, skötsel och underhåll: hyresvärden eller hyresgästen. En mall hämtas till avtalet, ändras där vid behov och skrivs ut som bilaga till hyresavtalet."
        actions={canWrite ? <Button onClick={() => setAdding(true)}>Ny mall</Button> : null}
      />
      <ErrorNote message={error} />
      {!active && <p className="mb-4 rounded-md bg-subtle px-3 py-2 text-[13px] text-ink-2">Du ser alla bolag. Välj ett bolag för att skapa eller ändra mallar.</p>}

      <Table
        head={['Mall', ...(showCompany ? ['Bolag'] : []), 'Avtalstyp', 'Rader', 'Status', 'Ändrad']}
        empty={
          <>
            Inga egna mallar ännu. Skapa en från de inbyggda listorna för lokal eller bostad och anpassa den efter era avtal. De inbyggda listorna går också att hämta direkt
            på ett avtal.
          </>
        }
      >
        {(rows ?? []).map((t) => (
          <tr key={t.id} className="cursor-pointer" onClick={() => router.push(`/avtal/gransdragning/${t.id}`)}>
            <Td>
              <span className="font-medium">{t.name}</span>
              {t.description && <div className="text-[12px] text-ink-3">{t.description}</div>}
            </Td>
            {showCompany && <Td className="text-ink-2">{t.companyName}</Td>}
            <Td className="text-ink-2">{t.contractType ? CONTRACT_TYPE_LABEL[t.contractType] : 'Alla'}</Td>
            <Td className="tabular">{t.itemCount}</Td>
            <Td sortValue={!t.active ? 2 : t.isDefault ? 0 : 1}>
              {!t.active ? <Badge>Inaktiv</Badge> : t.isDefault ? <Badge tone="accent">Förvald</Badge> : <Badge tone="good">Aktiv</Badge>}
            </Td>
            <Td className="tabular text-ink-2">{t.updatedAt.slice(0, 10)}</Td>
          </tr>
        ))}
      </Table>

      <FormDialog
        open={adding}
        title="Ny mall"
        fields={[
          { key: 'name', label: 'Namn', required: true, placeholder: 'T.ex. Butik, Restaurang, Kontor' },
          { key: 'contractType', label: 'Avtalstyp', type: 'select', options: { '': 'Alla typer', ...CONTRACT_TYPE_LABEL }, half: true },
          { key: 'from', label: 'Utgå från', type: 'select', options: start, required: true, half: true },
          { key: 'description', label: 'Beskrivning', placeholder: 'När mallen ska användas' },
          { key: 'isDefault', label: 'Förvald för avtalstypen', type: 'checkbox', hint: 'Föreslås på avtal av samma typ som saknar lista.' },
        ]}
        initial={{ contractType: 'commercial', from: 's:commercial' }}
        onClose={() => setAdding(false)}
        submit={async (body) => {
          const from = String(body.from ?? 'blank');
          const t = await api<ResponsibilityTemplate>('/responsibility/templates', {
            method: 'POST',
            body: {
              name: body.name,
              contractType: body.contractType || null,
              description: body.description,
              isDefault: !!body.isDefault,
              ...(from.startsWith('s:') ? { fromStandard: from.slice(2) } : from.startsWith('t:') ? { fromTemplateId: from.slice(2) } : {}),
            },
          });
          setAdding(false);
          router.push(`/avtal/gransdragning/${t.id}`);
        }}
        submitLabel="Skapa"
      />
    </>
  );
}
