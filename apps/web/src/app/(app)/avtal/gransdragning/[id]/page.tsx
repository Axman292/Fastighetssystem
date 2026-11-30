'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { use, useCallback, useEffect, useState } from 'react';
import { FormDialog } from '@/components/form';
import { ResponsibilityEditor, ResponsibilityTable } from '@/components/responsibility';
import { Badge, Button, ErrorNote, PageHeader } from '@/components/ui';
import { api, ApiError } from '@/lib/api';
import { CONTRACT_TYPE_LABEL } from '@/lib/format';
import { partyCounts, ResponsibilityTemplate } from '@/lib/responsibility';
import { useSession } from '@/lib/session';

export default function ResponsibilityTemplatePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const { can } = useSession();
  const router = useRouter();
  const [t, setT] = useState<ResponsibilityTemplate | null>(null);
  const [editing, setEditing] = useState(false);
  const [details, setDetails] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    api<ResponsibilityTemplate>(`/responsibility/templates/${id}`)
      .then(setT)
      .catch((e: ApiError) => setError(e.message));
  }, [id]);
  useEffect(load, [load]);

  if (error && !t) return <ErrorNote message={error} />;
  if (!t) return null;
  const opts = { companyId: t.companyId };
  const write = can('contract.write', t.companyId);
  const items = t.items ?? [];
  const counts = partyCounts(items);

  async function patch(body: Record<string, unknown>) {
    setError(null);
    try {
      setT(await api<ResponsibilityTemplate>(`/responsibility/templates/${id}`, { method: 'PATCH', body, ...opts }));
    } catch (e) {
      setError((e as Error).message);
    }
  }

  async function remove() {
    if (!window.confirm(`Ta bort mallen ${t!.name}? Avtal som redan har fått listan behåller sina rader.`)) return;
    await api(`/responsibility/templates/${id}`, { method: 'DELETE', ...opts });
    router.push('/avtal/gransdragning');
  }

  return (
    <>
      <div className="mb-2 text-[12px] text-ink-3">
        <Link href="/avtal" className="hover:text-ink">
          Avtal
        </Link>{' '}
        /{' '}
        <Link href="/avtal/gransdragning" className="hover:text-ink">
          Gränsdragning
        </Link>{' '}
        / {t.name}
      </div>
      <PageHeader
        title={t.name}
        description={
          <>
            {t.description ? `${t.description} · ` : ''}
            {t.contractType ? CONTRACT_TYPE_LABEL[t.contractType] : 'Alla avtalstyper'} · {items.length} rader · hyresvärden {counts.landlord}, hyresgästen {counts.tenant} · {t.companyName}
          </>
        }
        actions={
          write && !editing ? (
            <>
              <Button variant="ghost" className="text-bad" onClick={() => remove().catch((e) => setError(e.message))}>
                Ta bort
              </Button>
              <Button variant="secondary" onClick={() => patch({ active: !t.active })}>
                {t.active ? 'Gör inaktiv' : 'Aktivera'}
              </Button>
              <Button variant="secondary" onClick={() => setDetails(true)}>
                Namn och typ
              </Button>
              <Button onClick={() => setEditing(true)}>Ändra rader</Button>
            </>
          ) : null
        }
      />
      <div className="-mt-3 mb-6 flex items-center gap-2 text-[13px]">
        {!t.active ? <Badge>Inaktiv</Badge> : t.isDefault ? <Badge tone="accent">Förvald</Badge> : <Badge tone="good">Aktiv</Badge>}
        <span className="text-ink-2">
          {t.isDefault
            ? `Föreslås på ${CONTRACT_TYPE_LABEL[t.contractType ?? '']?.toLowerCase()}savtal som saknar gränsdragningslista.`
            : t.active
              ? 'Kan hämtas på avtal under Gränsdragningslista → Hämta från mall.'
              : 'Inaktiva mallar visas inte när man hämtar från mall.'}
        </span>
      </div>
      <ErrorNote message={error} />

      {editing ? (
        <ResponsibilityEditor
          items={items}
          saveLabel="Spara mallen"
          onCancel={() => setEditing(false)}
          onSave={async (next) => {
            setT(await api<ResponsibilityTemplate>(`/responsibility/templates/${id}/items`, { method: 'PUT', body: { items: next }, ...opts }));
            setEditing(false);
          }}
        />
      ) : (
        <ResponsibilityTable items={items} />
      )}

      <FormDialog
        open={details}
        title="Namn och typ"
        fields={[
          { key: 'name', label: 'Namn', required: true },
          { key: 'contractType', label: 'Avtalstyp', type: 'select', options: { '': 'Alla typer', ...CONTRACT_TYPE_LABEL } },
          { key: 'description', label: 'Beskrivning' },
          { key: 'isDefault', label: 'Förvald för avtalstypen', type: 'checkbox', hint: 'Bara en mall per avtalstyp kan vara förvald.' },
        ]}
        initial={{ ...t, contractType: t.contractType ?? '' }}
        onClose={() => setDetails(false)}
        submit={async (body) => {
          setT(
            await api<ResponsibilityTemplate>(`/responsibility/templates/${id}`, {
              method: 'PATCH',
              body: { name: body.name, contractType: body.contractType || null, description: body.description ?? null, isDefault: !!body.isDefault },
              ...opts,
            }),
          );
          setDetails(false);
        }}
      />
    </>
  );
}
