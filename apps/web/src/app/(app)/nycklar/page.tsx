'use client';

import { useCallback, useEffect, useState } from 'react';
import { KeyItemDialog, NewReceiptDialog, ReceiptDialog, ReceiptTable } from '@/components/keys';
import { Badge, Button, ErrorNote, Input, PageHeader, Select, Stat, Table, Tabs, Td, cx } from '@/components/ui';
import { api, ApiError } from '@/lib/api';
import { todayIso } from '@/lib/format';
import { KEY_KIND_LABEL, KeyItem, KeyOverview, KeyReceipt, RECIPIENT_KIND_LABEL, RecipientKind, receiptState } from '@/lib/keys';
import { useSession } from '@/lib/session';
import { useUrlTab } from '@/lib/url-tab';

type Tab = 'out' | 'returned' | 'register';
const TABS = ['out', 'returned', 'register'] as const;

export default function KeysPage() {
  const { active, can, version } = useSession();
  const [tab, setTab] = useState<Tab>('out');
  useUrlTab(setTab, TABS);
  const [overview, setOverview] = useState<KeyOverview | null>(null);
  const [receipts, setReceipts] = useState<KeyReceipt[] | null>(null);
  const [items, setItems] = useState<KeyItem[] | null>(null);
  const [properties, setProperties] = useState<{ id: string; name: string }[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [propertyId, setPropertyId] = useState('');
  const [recipient, setRecipient] = useState<'' | RecipientKind | 'attention'>('');
  const [q, setQ] = useState('');
  const [open, setOpen] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [item, setItem] = useState<KeyItem | 'new' | null>(null);
  const [showInactive, setShowInactive] = useState(false);

  const load = useCallback(() => {
    setError(null);
    api<KeyOverview>('/keys/overview').then(setOverview).catch((e) => setError(e.message));
    api<KeyReceipt[]>('/keys/receipts?status=all').then(setReceipts).catch(() => setReceipts([]));
    api<KeyItem[]>('/keys/items').then(setItems).catch(() => setItems([]));
    api<{ id: string; name: string }[]>('/properties').then(setProperties);
  }, []);
  useEffect(load, [load, version]);

  const canWrite = !!active && can('key.manage');
  const today = todayIso();
  const needle = q.trim().toLowerCase();
  const matches = (r: KeyReceipt) =>
    (!propertyId || r.propertyId === propertyId) &&
    (!recipient ||
      (recipient === 'attention' ? ['bad', 'warn'].includes(receiptState(r, today).tone) : r.recipientKind === recipient)) &&
    (!needle || [r.recipientName, r.summary, r.objectNr, String(r.receiptNr)].some((v) => v?.toLowerCase().includes(needle)));
  const out = (receipts ?? []).filter((r) => r.outCount > 0 && matches(r));
  const back = (receipts ?? []).filter((r) => r.outCount === 0 && matches(r));
  const shownItems = (items ?? []).filter(
    (k) =>
      (showInactive || k.active) &&
      (!propertyId || k.propertyId === propertyId) &&
      (!needle || [k.keyNr, k.keySystem, k.description, k.objectNr].some((v) => v?.toLowerCase().includes(needle))),
  );
  const o = overview;

  /** Tar bort en nyckel utan historik. Har den lämnats ut markeras den som inaktiv i stället. */
  async function removeOrToggle(k: KeyItem) {
    setError(null);
    try {
      if (!k.active) {
        await api(`/keys/items/${k.id}`, { method: 'PATCH', body: { active: true } });
      } else {
        if (!window.confirm(`Ta bort ${k.keyNr} ur nyckelregistret? Har den lämnats ut någon gång markeras den som inaktiv i stället, så att historiken finns kvar.`)) return;
        try {
          await api(`/keys/items/${k.id}`, { method: 'DELETE' });
        } catch (e) {
          if (!(e instanceof ApiError) || e.status !== 409) throw e;
          await api(`/keys/items/${k.id}`, { method: 'PATCH', body: { active: false } });
        }
      }
      load();
    } catch (e) {
      setError((e as Error).message);
    }
  }

  return (
    <>
      <PageHeader
        title="Nycklar"
        description="Nyckelregister och kvittenser för utlämnade och återlämnade nycklar, taggar och kort."
        actions={
          canWrite ? (
            <>
              <Button variant="secondary" onClick={() => setItem('new')}>
                Ny nyckel
              </Button>
              <Button onClick={() => setAdding(true)}>Lämna ut nycklar</Button>
            </>
          ) : null
        }
      />
      <ErrorNote message={error} />
      {!active && (
        <p className="mb-4 rounded-md bg-subtle px-3 py-2 text-[13px] text-ink-2">Du ser alla bolag. Välj ett bolag för att lämna ut nycklar eller ändra registret.</p>
      )}

      {o && (
        <div className="mb-6 grid grid-cols-2 gap-3 md:grid-cols-4">
          <Stat label="Utlämnade exemplar" value={o.outCount} sub={`på ${o.openReceipts} kvittenser`} />
          <Stat
            label="Ska tillbaka snart"
            value={o.movingOut + o.overdue}
            sub={o.overdue ? `${o.overdue} försenade` : o.movingOut ? 'hyresgäster som flyttar inom 60 dagar' : 'inget att bevaka'}
          />
          <Stat label="Ej underskrivna" value={o.unsigned} sub="kvittenser med nycklar ute" />
          <Stat label="Borttappade" value={o.lostLastYear} sub="senaste 12 månaderna" />
        </div>
      )}

      <Tabs<Tab>
        value={tab}
        onChange={setTab}
        tabs={[
          { key: 'out', label: 'Utlämnade', count: receipts ? receipts.filter((r) => r.outCount > 0).length : undefined },
          { key: 'returned', label: 'Återlämnade' },
          { key: 'register', label: 'Nyckelregister', count: items ? items.filter((k) => k.active).length : undefined },
        ]}
      />

      <div className="mb-4 flex items-center gap-2">
        <Input className="max-w-xs" placeholder={tab === 'register' ? 'Sök märkning, system, objekt' : 'Sök mottagare, nyckel, objekt'} value={q} onChange={(e) => setQ(e.target.value)} />
        <Select className="max-w-[220px]" value={propertyId} onChange={(e) => setPropertyId(e.target.value)}>
          <option value="">Alla fastigheter</option>
          {properties.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </Select>
        {tab !== 'register' ? (
          <Select className="max-w-[200px]" value={recipient} onChange={(e) => setRecipient(e.target.value as typeof recipient)}>
            <option value="">Alla mottagare</option>
            {tab === 'out' && <option value="attention">Behöver bevakas</option>}
            {(Object.keys(RECIPIENT_KIND_LABEL) as RecipientKind[]).map((k) => (
              <option key={k} value={k}>
                {RECIPIENT_KIND_LABEL[k]}
              </option>
            ))}
          </Select>
        ) : (
          <label className="ml-auto flex shrink-0 items-center gap-2 text-[13px] text-ink-2">
            <input type="checkbox" className="size-4 accent-[var(--color-brand)]" checked={showInactive} onChange={(e) => setShowInactive(e.target.checked)} />
            Visa inaktiva
          </label>
        )}
      </div>

      {tab === 'out' && (
        <ReceiptTable rows={out} onOpen={setOpen} empty={receipts?.length ? 'Inga utlämnade nycklar matchar.' : 'Inga nycklar är utlämnade. Börja med att lägga in nycklarna i nyckelregistret.'} />
      )}
      {tab === 'returned' && <ReceiptTable rows={back} onOpen={setOpen} empty="Inga återlämnade nycklar ännu." />}
      {tab === 'register' && (
        <Table
          head={['Märkning', 'Typ', 'Fastighet', 'Objekt', 'Nyckelsystem', 'Går till', <span key="a" className="text-right">Antal</span>, <span key="b" className="text-right">Ute</span>, <span key="c" className="text-right">Lediga</span>, '']}
          empty="Inga nycklar registrerade. Lägg till med Ny nyckel."
        >
          {shownItems.map((k) => (
            <tr key={k.id} className={cx(!k.active && 'text-ink-3')}>
              <Td className="font-medium">{k.keyNr}</Td>
              <Td className="text-ink-2">{KEY_KIND_LABEL[k.kind]}</Td>
              <Td className="text-ink-2">{k.propertyName}</Td>
              <Td className="text-ink-2">{k.objectNr ?? 'Gemensam'}</Td>
              <Td className="text-ink-2">{k.keySystem ?? ''}</Td>
              <Td className="text-ink-2">{k.description ?? ''}</Td>
              <Td className="tabular text-right">{k.totalCount}</Td>
              <Td className="tabular text-right">{k.outCount}</Td>
              <Td className="tabular text-right">
                {k.availableCount === 0 && k.active ? <Badge tone="warn">0</Badge> : k.availableCount}
                {k.lostCount > 0 && <div className="text-[12px] text-bad">{k.lostCount} borttappad{k.lostCount > 1 ? 'e' : ''}</div>}
              </Td>
              <Td className="text-right">
                {canWrite && (
                  <span className="inline-flex gap-1">
                    <Button size="sm" variant="ghost" onClick={() => setItem(k)}>
                      Ändra
                    </Button>
                    <Button size="sm" variant="ghost" onClick={() => removeOrToggle(k)}>
                      {k.active ? 'Ta bort' : 'Aktivera'}
                    </Button>
                  </span>
                )}
              </Td>
            </tr>
          ))}
        </Table>
      )}

      {open && <ReceiptDialog id={open} onClose={() => setOpen(null)} onChange={load} />}
      {adding && (
        <NewReceiptDialog
          preset={{ propertyId: propertyId || undefined }}
          onClose={() => setAdding(false)}
          onSaved={(r) => {
            setAdding(false);
            load();
            setOpen(r.id);
          }}
        />
      )}
      {item && (
        <KeyItemDialog
          item={item === 'new' ? null : item}
          preset={{ propertyId: propertyId || undefined }}
          onClose={() => setItem(null)}
          onSaved={() => {
            setItem(null);
            load();
          }}
        />
      )}
    </>
  );
}
