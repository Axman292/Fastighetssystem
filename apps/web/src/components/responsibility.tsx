'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { SectionHeader } from '@/components/edit-form';
import { FormDialog } from '@/components/form';
import { Badge, Button, Card, EmptyState, ErrorNote, Input, cx } from '@/components/ui';
import { api, ApiError } from '@/lib/api';
import { CONTRACT_TYPE_LABEL } from '@/lib/format';
import {
  ContractResponsibility,
  groupItems,
  PARTY_LABEL,
  Party,
  partyCounts,
  ResponsibilityItem,
  ResponsibilityTemplate,
  StandardList,
} from '@/lib/responsibility';

// ---------------------------------------------------------------------------
// Visning
// ---------------------------------------------------------------------------

function PartyBadge({ party }: { party: Party | null }) {
  if (!party) return <span className="text-ink-3">–</span>;
  return <Badge tone={party === 'landlord' ? 'accent' : 'neutral'}>{PARTY_LABEL[party]}</Badge>;
}

const HEAD = (
  <tr className="bg-subtle text-[12px] text-ink-3 shadow-[inset_0_-1px_0_var(--color-line)]">
    <th className="h-9 px-4 pl-5 font-medium">Del</th>
    <th className="h-9 w-[150px] px-4 font-medium">Drift och skötsel</th>
    <th className="h-9 w-[150px] px-4 font-medium">Underhåll och byte</th>
    <th className="h-9 px-4 pr-5 font-medium">Kommentar</th>
  </tr>
);

/** Listan grupperad under rubriker. Ordningen är den som skrivs ut, så den sorteras inte. */
export function ResponsibilityTable({ items, empty }: { items: ResponsibilityItem[]; empty?: React.ReactNode }) {
  if (!items.length) return <Card>{empty ?? <EmptyState>Listan är tom.</EmptyState>}</Card>;
  return (
    <Card className="overflow-clip">
      <div className="max-lg:overflow-x-auto">
      <table className="w-full text-left text-[13px]">
        <thead>{HEAD}</thead>
        {groupItems(items).map((g) => (
          <tbody key={g.category} className="divide-y divide-line">
            <tr className="bg-subtle/60">
              <td colSpan={4} className="h-8 px-5 text-[12px] font-semibold uppercase tracking-[0.05em] text-ink-2">
                {g.category}
              </td>
            </tr>
            {g.rows.map(({ row, index }) => (
              <tr key={index} className="hover:bg-subtle/45">
                <td className="px-4 py-2.5 pl-5">{row.item}</td>
                <td className="px-4 py-2.5">
                  <PartyBadge party={row.operation} />
                </td>
                <td className="px-4 py-2.5">
                  <PartyBadge party={row.maintenance} />
                </td>
                <td className="px-4 py-2.5 pr-5 text-[12.5px] text-ink-2">{row.note}</td>
              </tr>
            ))}
          </tbody>
        ))}
      </table>
      </div>
    </Card>
  );
}

// ---------------------------------------------------------------------------
// Redigering
// ---------------------------------------------------------------------------

type Row = ResponsibilityItem & { _k: number };

function PartyToggle({ value, onChange, label }: { value: Party | null; onChange: (v: Party | null) => void; label: string }) {
  const opts: [Party | null, string][] = [
    ['landlord', 'Värd'],
    ['tenant', 'Gäst'],
    [null, '–'],
  ];
  return (
    <div role="radiogroup" aria-label={label} className="inline-flex rounded-md border border-line-strong bg-surface p-0.5">
      {opts.map(([v, text]) => {
        const on = value === v;
        return (
          <button
            key={String(v)}
            type="button"
            role="radio"
            aria-checked={on}
            title={v ? PARTY_LABEL[v] : 'Ej aktuellt'}
            onClick={() => onChange(v)}
            className={cx(
              'h-6 min-w-[38px] rounded px-1.5 text-[12px] font-medium transition-colors focus-visible:outline-2 focus-visible:outline-accent',
              on && v === 'landlord' && 'bg-accent-soft text-accent',
              on && v === 'tenant' && 'bg-subtle text-ink ring-1 ring-inset ring-line-strong',
              on && v === null && 'bg-subtle text-ink-2',
              !on && 'text-ink-3 hover:text-ink',
            )}
          >
            {text}
          </button>
        );
      })}
    </div>
  );
}

function IconButton({ title, onClick, disabled, d, danger }: { title: string; onClick: () => void; disabled?: boolean; d: string; danger?: boolean }) {
  return (
    <button
      type="button"
      title={title}
      aria-label={title}
      disabled={disabled}
      onClick={onClick}
      className={cx(
        'rounded p-1 text-ink-3 transition-colors focus-visible:outline-2 focus-visible:outline-accent disabled:opacity-30',
        danger ? 'hover:bg-bad-soft hover:text-bad' : 'hover:bg-subtle hover:text-ink',
      )}
    >
      <svg width="13" height="13" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
        <path d={d} />
      </svg>
    </button>
  );
}

const UP = 'M10 15V5M5 10l5-5 5 5';
const DOWN = 'M10 5v10M5 10l5 5 5-5';
const CROSS = 'M5 5l10 10M15 5 5 15';

/**
 * Redigerar en lista: rubriker med rader under. Rubriker och rader kan byta
 * ordning, döpas om och tas bort. Inget sparas förrän onSave anropas.
 */
export function ResponsibilityEditor({
  items,
  onSave,
  onCancel,
  saveLabel = 'Spara listan',
}: {
  items: ResponsibilityItem[];
  onSave: (items: ResponsibilityItem[]) => Promise<void>;
  onCancel: () => void;
  saveLabel?: string;
}) {
  const seq = useRef(0);
  const [rows, setRows] = useState<Row[]>(() => items.map((i) => ({ ...i, _k: seq.current++ })));
  const [newCategory, setNewCategory] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const groups = groupItems(rows);

  const patch = (k: number, p: Partial<ResponsibilityItem>) => setRows((rs) => rs.map((r) => (r._k === k ? { ...r, ...p } : r)));
  const blank = (category: string): Row => ({ category, item: '', operation: 'landlord', maintenance: 'landlord', note: null, _k: seq.current++ });
  // Raderna lagras i gruppordning så att listan sparas som den visas.
  const flatten = (gs: { category: string; rows: { row: Row }[] }[]) => gs.flatMap((g) => g.rows.map((x) => x.row));

  const addRow = (category: string) =>
    setRows((rs) => {
      const gs = groupItems(rs);
      const g = gs.find((x) => x.category === category);
      g?.rows.push({ row: blank(category), index: -1 });
      return flatten(gs);
    });
  const moveRow = (category: string, pos: number, dir: -1 | 1) =>
    setRows((rs) => {
      const gs = groupItems(rs);
      const g = gs.find((x) => x.category === category)!;
      const [x] = g.rows.splice(pos, 1);
      g.rows.splice(pos + dir, 0, x);
      return flatten(gs);
    });
  const moveGroup = (pos: number, dir: -1 | 1) =>
    setRows((rs) => {
      const gs = groupItems(rs);
      const [x] = gs.splice(pos, 1);
      gs.splice(pos + dir, 0, x);
      return flatten(gs);
    });
  const renameGroup = (from: string, to: string) => {
    if (!to.trim() || to === from) return;
    // Byter man till en rubrik som redan finns slås grupperna ihop.
    setRows((rs) => flatten(groupItems(rs.map((r) => (r.category === from ? { ...r, category: to.trim() } : r)))));
  };
  const removeGroup = (category: string, count: number) => {
    if (count > 1 && !window.confirm(`Ta bort rubriken ${category} och dess ${count} rader?`)) return;
    setRows((rs) => rs.filter((r) => r.category !== category));
  };
  const addGroup = () => {
    const name = newCategory.trim();
    if (!name) return;
    setRows((rs) => (rs.some((r) => r.category === name) ? rs : [...rs, blank(name)]));
    setNewCategory('');
  };

  async function save() {
    setError(null);
    const clean = rows.map(({ _k: _, ...r }) => ({ ...r, item: r.item.trim(), note: r.note?.trim() || null }));
    const missing = clean.findIndex((r) => !r.item);
    if (missing >= 0) {
      setError(`En rad under ${clean[missing].category} saknar text. Fyll i den eller ta bort raden.`);
      return;
    }
    setBusy(true);
    try {
      await onSave(clean);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : (e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-3">
      <ErrorNote message={error} />
      <Card className="overflow-clip">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[760px] text-left text-[13px]">
            <thead>
              <tr className="bg-subtle text-[12px] text-ink-3 shadow-[inset_0_-1px_0_var(--color-line)]">
                <th className="h-9 px-3 pl-5 font-medium">Del</th>
                <th className="h-9 w-[140px] px-2 font-medium">Drift och skötsel</th>
                <th className="h-9 w-[140px] px-2 font-medium">Underhåll och byte</th>
                <th className="h-9 px-2 font-medium">Kommentar</th>
                <th className="h-9 w-[84px] px-3 pr-4" />
              </tr>
            </thead>
            {groups.map((g, gi) => (
              <tbody key={g.category} className="divide-y divide-line border-b border-line">
                <tr className="bg-subtle/60">
                  <td colSpan={4} className="px-3 py-1.5 pl-5">
                    <input
                      aria-label="Rubrik"
                      defaultValue={g.category}
                      onBlur={(e) => renameGroup(g.category, e.target.value)}
                      onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
                      className="w-full max-w-sm rounded bg-transparent px-1 py-0.5 text-[12px] font-semibold uppercase tracking-[0.05em] text-ink-2 hover:bg-surface focus:bg-surface focus:outline-none focus:ring-2 focus:ring-accent/30"
                    />
                  </td>
                  <td className="px-3 pr-4 text-right whitespace-nowrap">
                    <IconButton title="Flytta rubriken upp" d={UP} disabled={gi === 0} onClick={() => moveGroup(gi, -1)} />
                    <IconButton title="Flytta rubriken ner" d={DOWN} disabled={gi === groups.length - 1} onClick={() => moveGroup(gi, 1)} />
                    <IconButton title="Ta bort rubriken" d={CROSS} danger onClick={() => removeGroup(g.category, g.rows.length)} />
                  </td>
                </tr>
                {g.rows.map(({ row }, ri) => (
                  <tr key={row._k}>
                    <td className="px-3 py-1.5 pl-5">
                      <Input value={row.item} placeholder="T.ex. Varmvattenberedare" aria-label="Del" onChange={(e) => patch(row._k, { item: e.target.value })} />
                    </td>
                    <td className="px-2 py-1.5">
                      <PartyToggle label="Drift och skötsel" value={row.operation} onChange={(v) => patch(row._k, { operation: v })} />
                    </td>
                    <td className="px-2 py-1.5">
                      <PartyToggle label="Underhåll och byte" value={row.maintenance} onChange={(v) => patch(row._k, { maintenance: v })} />
                    </td>
                    <td className="px-2 py-1.5">
                      <Input value={row.note ?? ''} aria-label="Kommentar" onChange={(e) => patch(row._k, { note: e.target.value })} />
                    </td>
                    <td className="px-3 pr-4 text-right whitespace-nowrap">
                      <IconButton title="Flytta upp" d={UP} disabled={ri === 0} onClick={() => moveRow(g.category, ri, -1)} />
                      <IconButton title="Flytta ner" d={DOWN} disabled={ri === g.rows.length - 1} onClick={() => moveRow(g.category, ri, 1)} />
                      <IconButton title="Ta bort raden" d={CROSS} danger onClick={() => setRows((rs) => rs.filter((r) => r._k !== row._k))} />
                    </td>
                  </tr>
                ))}
                <tr>
                  <td colSpan={5} className="px-3 py-1.5 pl-5">
                    <button type="button" className="text-[12.5px] font-medium text-accent hover:underline" onClick={() => addRow(g.category)}>
                      + Ny rad under {g.category}
                    </button>
                  </td>
                </tr>
              </tbody>
            ))}
          </table>
        </div>
        {!rows.length && <EmptyState>Listan är tom. Lägg till en rubrik, till exempel Byggnad och ytskikt, och rader under den.</EmptyState>}
        <div className="flex flex-wrap items-center gap-2 border-t border-line px-5 py-3">
          <Input
            className="max-w-xs"
            value={newCategory}
            placeholder="Ny rubrik, t.ex. Ventilation"
            aria-label="Ny rubrik"
            onChange={(e) => setNewCategory(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                addGroup();
              }
            }}
          />
          <Button size="sm" variant="secondary" disabled={!newCategory.trim()} onClick={addGroup}>
            Lägg till rubrik
          </Button>
          <span className="ml-auto text-[12px] text-ink-3">Värd = hyresvärd, Gäst = hyresgäst, – = ej aktuellt</span>
        </div>
      </Card>
      <div className="flex justify-end gap-2">
        <Button variant="ghost" onClick={onCancel} disabled={busy}>
          Avbryt
        </Button>
        <Button onClick={save} disabled={busy}>
          {busy ? 'Sparar…' : saveLabel}
        </Button>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Avsnittet på avtalssidan
// ---------------------------------------------------------------------------

interface ContractRef {
  id: string;
  companyId: string;
  type: string;
  status: string;
}

/** Alternativ för "hämta från mall": bolagets aktiva mallar först, sedan de inbyggda. */
export function useTemplateOptions(companyId: string) {
  const [templates, setTemplates] = useState<ResponsibilityTemplate[]>([]);
  const [standards, setStandards] = useState<StandardList[]>([]);
  useEffect(() => {
    api<ResponsibilityTemplate[]>('/responsibility/templates').then((ts) => setTemplates(ts.filter((t) => t.active && t.companyId === companyId)));
    api<StandardList[]>('/responsibility/standards').then(setStandards);
  }, [companyId]);
  const options: Record<string, string> = {};
  for (const t of templates) options[`t:${t.id}`] = `${t.name}${t.contractType ? ` (${CONTRACT_TYPE_LABEL[t.contractType]})` : ''} · ${t.itemCount} rader`;
  for (const s of standards) options[`s:${s.key}`] = `${s.name} (inbyggd) · ${s.itemCount} rader`;
  return options;
}

export function ContractResponsibilitySection({ contract: k, canWrite, onChange }: { contract: ContractRef; canWrite: boolean; onChange?: () => void }) {
  const [data, setData] = useState<ContractResponsibility | null>(null);
  const [editing, setEditing] = useState(false);
  const [dialog, setDialog] = useState<'apply' | 'saveAs' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const options = useTemplateOptions(k.companyId);
  const opts = { companyId: k.companyId };
  const write = canWrite && k.status !== 'cancelled';

  const load = useCallback(() => {
    api<ContractResponsibility>(`/contracts/${k.id}/responsibility`)
      .then(setData)
      .catch((e: ApiError) => setError(e.message));
  }, [k.id]);
  useEffect(load, [load]);

  const applied = (d: ContractResponsibility) => {
    setData(d);
    setDialog(null);
    onChange?.();
  };
  const apply = async (source: string, mode: 'replace' | 'append' = 'replace') => {
    const body = source.startsWith('t:') ? { templateId: source.slice(2), mode } : { standard: source.slice(2), mode };
    applied(await api<ContractResponsibility>(`/contracts/${k.id}/responsibility/apply`, { method: 'POST', body, ...opts }));
  };

  if (!data) return error ? <ErrorNote message={error} /> : null;
  const counts = partyCounts(data.items);
  const suggestion = data.suggestedTemplate
    ? { key: `t:${data.suggestedTemplate.id}`, name: data.suggestedTemplate.name }
    : data.suggestedStandard
      ? { key: `s:${data.suggestedStandard}`, name: data.suggestedStandard === 'commercial' ? 'Standard lokal' : 'Standard bostad' }
      : null;

  return (
    <section className="mt-10">
      <SectionHeader
        title="Gränsdragningslista"
        description={
          data.items.length
            ? `Vem som ansvarar för drift, skötsel och underhåll. ${data.items.length} rader · hyresvärden ${counts.landlord}, hyresgästen ${counts.tenant}. Skrivs ut som bilaga 1 i avtalet.${data.updatedAt ? ` Senast ändrad ${data.updatedAt.slice(0, 10)}${data.updatedBy ? ` av ${data.updatedBy}` : ''}.` : ''}`
            : 'Vem som ansvarar för drift, skötsel och underhåll av lokalens delar: hyresvärden eller hyresgästen.'
        }
        actions={
          !editing && (
            <>
              {data.items.length > 0 && (
                <a href={`/api/contracts/${k.id}/gransdragning.pdf`} target="_blank" rel="noreferrer">
                  <Button size="sm" variant="ghost">
                    Som PDF
                  </Button>
                </a>
              )}
              {write && data.items.length > 0 && (
                <Button size="sm" variant="ghost" onClick={() => setDialog('saveAs')}>
                  Spara som mall
                </Button>
              )}
              {write && (
                <Button size="sm" variant="ghost" onClick={() => setDialog('apply')}>
                  Hämta från mall
                </Button>
              )}
              {write && (
                <Button size="sm" variant="secondary" onClick={() => setEditing(true)}>
                  {data.items.length ? 'Ändra' : 'Skapa egen'}
                </Button>
              )}
            </>
          )
        }
      />
      {notice && <p className="mb-3 rounded-md bg-good-soft px-3 py-2 text-[13px] text-good">{notice}</p>}
      {editing ? (
        <ResponsibilityEditor
          items={data.items}
          onCancel={() => setEditing(false)}
          onSave={async (items) => {
            const d = await api<ContractResponsibility>(`/contracts/${k.id}/responsibility`, { method: 'PUT', body: { items }, ...opts });
            setEditing(false);
            applied(d);
          }}
        />
      ) : (
        <ResponsibilityTable
          items={data.items}
          empty={
            <EmptyState>
              <p>Avtalet har ingen gränsdragningslista ännu.</p>
              {write && suggestion && (
                <div className="mt-3">
                  <Button size="sm" onClick={() => apply(suggestion.key).catch((e) => setError(e.message))}>
                    Hämta {suggestion.name}
                  </Button>
                </div>
              )}
              {!write && <p className="mt-1">Välj ett bolag med behörighet för avtal för att lägga till en.</p>}
            </EmptyState>
          }
        />
      )}
      <ErrorNote message={error} />

      <FormDialog
        open={dialog === 'apply'}
        title="Hämta från mall"
        fields={[
          { key: 'source', label: 'Mall', type: 'select', options, required: true, hint: 'Avtalets lista kan ändras fritt efteråt. Mallen påverkas inte.' },
          ...(data.items.length
            ? [
                {
                  key: 'mode',
                  label: 'Det som redan finns',
                  type: 'select' as const,
                  options: { replace: 'Ersätt avtalets lista', append: 'Lägg till mallens rader sist' },
                  required: true,
                },
              ]
            : []),
        ]}
        initial={{ source: suggestion?.key ?? Object.keys(options)[0], mode: 'replace' }}
        onClose={() => setDialog(null)}
        submit={async (body) => {
          await apply(String(body.source), (body.mode as 'replace' | 'append') ?? 'replace');
          setNotice(null);
        }}
        submitLabel="Hämta"
      />
      <FormDialog
        open={dialog === 'saveAs'}
        title="Spara som mall"
        fields={[
          { key: 'name', label: 'Mallens namn', required: true, placeholder: 'T.ex. Restaurang' },
          { key: 'isDefault', label: `Förvald för ${CONTRACT_TYPE_LABEL[k.type]?.toLowerCase() ?? 'avtalstypen'}`, type: 'checkbox', hint: 'Föreslås för nya avtal av samma typ.' },
        ]}
        onClose={() => setDialog(null)}
        submit={async (body) => {
          await api('/responsibility/templates', { method: 'POST', body: { name: body.name, contractType: k.type, isDefault: !!body.isDefault, fromContractId: k.id }, ...opts });
          setDialog(null);
          setNotice(`Mallen ${body.name} är sparad och finns under Avtal → Gränsdragning.`);
        }}
      />
    </section>
  );
}
