'use client';

import Link from 'next/link';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Badge, Button, Card, Dialog, ErrorNote, Input, PageHeader, Table, Td } from '@/components/ui';
import { api, ApiError } from '@/lib/api';
import { OBJECT_TYPE_LABEL } from '@/lib/format';
import { useSession } from '@/lib/session';

interface Property {
  id: string;
  companyId: string;
  companyName: string;
  name: string;
  designation: string;
  shortCode: string | null;
  suggestedShortCode: string;
}

interface Row {
  id: string;
  companyId: string;
  propertyId: string;
  objectNr: string;
  type: string;
  addressLine: string | null;
  active: boolean;
  formerNrs: string[];
  suggestedNr: string;
  note: string | null;
}

interface Preview {
  properties: Property[];
  rows: Row[];
}

interface Result {
  changed: number;
  applied: boolean;
  problems: { id: string; message: string }[];
}

/**
 * Byt objektsnummer i ett svep. Systemet föreslår logiska nummer
 * (BANK-1001, BANK-L01, BANK-P01, BANK-F01) som går att ändra innan bytet.
 * Gamla nummer sparas och visas som "tidigare nr".
 */
export default function RenumberPage() {
  const { active, me, can } = useSession();
  const writable = active ? can('property.write') : me.companies.some((c) => c.permissions.includes('property.write'));
  const [preview, setPreview] = useState<Preview | null>(null);
  const [codes, setCodes] = useState<Record<string, string>>({});
  const [newNr, setNewNr] = useState<Record<string, string>>({});
  const [edited, setEdited] = useState<Set<string>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const [serverProblems, setServerProblems] = useState<Record<string, string>>({});
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<number | null>(null);

  const load = useCallback(async (overrides: Record<string, string>, keepEdits: Set<string>) => {
    setError(null);
    try {
      const p = await api<Preview>('/objects/renumber/preview', {
        method: 'POST',
        body: { shortCodes: overrides },
      });
      setPreview(p);
      setCodes((prev) => Object.fromEntries(p.properties.map((x) => [x.id, overrides[x.id] ?? prev[x.id] ?? x.suggestedShortCode])));
      setNewNr((prev) => Object.fromEntries(p.rows.map((r) => [r.id, keepEdits.has(r.id) ? (prev[r.id] ?? r.suggestedNr) : r.suggestedNr])));
    } catch (e) {
      setError((e as ApiError).message);
    }
  }, []);

  useEffect(() => {
    setEdited(new Set());
    setDone(null);
    setServerProblems({});
    void load({}, new Set());
  }, [load, active?.companyId]);

  const changes = useMemo(
    () =>
      (preview?.rows ?? [])
        .filter((r) => (newNr[r.id] ?? '').trim() && newNr[r.id].trim() !== r.objectNr)
        .map((r) => ({ id: r.id, newNr: newNr[r.id].trim() })),
    [preview, newNr],
  );

  // Dubbletter efter bytet, inom samma bolag
  const duplicates = useMemo(() => {
    const owners = new Map<string, string[]>();
    for (const r of preview?.rows ?? []) {
      const nr = ((newNr[r.id] ?? '').trim() || r.objectNr).toLowerCase();
      const key = `${r.companyId}|${nr}`;
      owners.set(key, [...(owners.get(key) ?? []), r.id]);
    }
    const dup = new Set<string>();
    for (const ids of owners.values()) if (ids.length > 1) ids.forEach((id) => dup.add(id));
    return dup;
  }, [preview, newNr]);

  const changedCodes = useMemo(
    () => Object.fromEntries((preview?.properties ?? []).filter((p) => codes[p.id] && codes[p.id] !== p.shortCode).map((p) => [p.id, codes[p.id]])),
    [preview, codes],
  );

  function setCode(propertyId: string, value: string) {
    setCodes((c) => ({
      ...c,
      [propertyId]: value
        .toUpperCase()
        .replace(/[^A-Z0-9ÅÄÖ]/g, '')
        .slice(0, 10),
    }));
  }

  function applyCode(propertyId: string) {
    const code = codes[propertyId];
    if (!code) return;
    // Raderna i fastigheten som användaren inte har skrivit i får nya förslag
    const overrides = { ...codes, [propertyId]: code };
    void load(overrides, edited);
  }

  function reset() {
    setEdited(new Set());
    setServerProblems({});
    void load(codes, new Set());
  }

  function downloadCsv() {
    if (!preview) return;
    const prop = new Map(preview.properties.map((p) => [p.id, p]));
    const lines = [['Fastighet', 'Nuvarande nr', 'Nytt nr', 'Typ', 'Adress', 'Kommentar']];
    for (const r of preview.rows) {
      lines.push([
        prop.get(r.propertyId)?.name ?? '',
        r.objectNr,
        (newNr[r.id] ?? '').trim() || r.objectNr,
        OBJECT_TYPE_LABEL[r.type] ?? r.type,
        r.addressLine ?? '',
        r.note ?? '',
      ]);
    }
    const csv = '﻿' + lines.map((l) => l.map((v) => `"${String(v).replace(/"/g, '""')}"`).join(';')).join('\r\n');
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = 'nya-objektsnummer.csv';
    a.click();
    URL.revokeObjectURL(url);
  }

  async function apply() {
    setBusy(true);
    setError(null);
    try {
      const res = await api<Result>('/objects/renumber', {
        method: 'POST',
        body: { changes, shortCodes: changedCodes },
      });
      if (res.problems.length) {
        setServerProblems(Object.fromEntries(res.problems.map((p) => [p.id, p.message])));
        setError(`${res.problems.length} objekt behöver rättas innan bytet kan göras. Se raderna markerade i rött.`);
        setConfirming(false);
        return;
      }
      setDone(res.changed);
      setConfirming(false);
      setEdited(new Set());
      setServerProblems({});
      await load({}, new Set());
    } catch (e) {
      setError((e as ApiError).message);
      setConfirming(false);
    } finally {
      setBusy(false);
    }
  }

  const blocked = duplicates.size > 0 || changes.length === 0;

  return (
    <>
      <div className="mb-2 text-[12px] text-ink-3">
        <Link href="/objekt" className="hover:text-ink">
          Objekt
        </Link>{' '}
        / Byt objektsnummer
      </div>
      <PageHeader
        title="Byt objektsnummer"
        description={
          <>
            Förslag på logiska nummer: fastighetens kortnamn och sedan lägenhetsnummer (BANK-1001), lokal (BANK-L01), parkering (BANK-P01) eller förråd
            (BANK-F01). Ändra det du vill innan du byter. De gamla numren sparas och syns som <i>tidigare nr</i>, och importer från Hogia hittar fortfarande
            rätt objekt.
          </>
        }
        actions={
          preview?.rows.length ? (
            <Button variant="secondary" size="sm" onClick={downloadCsv}>
              Ladda ner listan
            </Button>
          ) : undefined
        }
      />
      {!writable && <ErrorNote message="Du saknar behörighet att ändra objekt." />}
      <ErrorNote message={error} />
      {done !== null && (
        <Card className="mb-4 px-4 py-3 text-[13px]">
          <span className="font-medium">Klart.</span> {done} objekt fick nytt nummer. De gamla numren finns kvar som tidigare nr.
        </Card>
      )}
      {!preview && !error && <div className="text-[13px] text-ink-3">Tar fram förslag…</div>}
      {preview && preview.rows.length === 0 && <Card className="px-4 py-6 text-[13px] text-ink-3">Det finns inga objekt.</Card>}

      {preview?.properties.map((p) => {
        const rows = preview.rows.filter((r) => r.propertyId === p.id);
        return (
          <section key={p.id} className="mb-6">
            <div className="mb-2 flex flex-wrap items-end gap-3">
              <div className="min-w-0 flex-1">
                <h2 className="text-[15px] font-semibold">{p.name}</h2>
                <div className="text-[12px] text-ink-3">
                  {p.designation}
                  {!active && ` · ${p.companyName}`}
                </div>
              </div>
              <label className="flex items-center gap-2 text-[12px] text-ink-2">
                Kortnamn
                <span className="w-28">
                  <Input
                    className="uppercase"
                    value={codes[p.id] ?? ''}
                    onChange={(e) => setCode(p.id, e.target.value)}
                    onBlur={() => applyCode(p.id)}
                    onKeyDown={(e) => e.key === 'Enter' && applyCode(p.id)}
                    aria-label={`Kortnamn för ${p.name}`}
                  />
                </span>
              </label>
            </div>
            <Table head={['Nuvarande nr', 'Typ', 'Adress', 'Nytt nr', '']} sortable={false} scrollX>
              {rows.map((r) => {
                const value = newNr[r.id] ?? '';
                const changed = value.trim() && value.trim() !== r.objectNr;
                const problem = serverProblems[r.id] ?? (duplicates.has(r.id) ? 'Samma nummer som ett annat objekt' : null);
                return (
                  <tr key={r.id}>
                    <Td className="font-medium">
                      {r.objectNr}
                      {!r.active && (
                        <span className="ml-2">
                          <Badge>Inaktivt</Badge>
                        </span>
                      )}
                    </Td>
                    <Td className="text-ink-2">{OBJECT_TYPE_LABEL[r.type] ?? r.type}</Td>
                    <Td className="text-ink-2">{r.addressLine}</Td>
                    <Td className="w-48">
                      <Input
                        value={value}
                        placeholder={r.objectNr}
                        onChange={(e) => {
                          setNewNr((n) => ({ ...n, [r.id]: e.target.value }));
                          setEdited((s) => new Set(s).add(r.id));
                          setServerProblems((s) => {
                            const { [r.id]: _, ...rest } = s;
                            return rest;
                          });
                        }}
                        className={problem ? 'border-bad' : undefined}
                        aria-label={`Nytt nummer för ${r.objectNr}`}
                      />
                    </Td>
                    <Td className="text-[12px]">
                      {problem ? (
                        <span className="text-bad">{problem}</span>
                      ) : r.note ? (
                        <span className="text-warn">{r.note}</span>
                      ) : changed ? (
                        <span className="text-ink-3">Byts</span>
                      ) : (
                        <span className="text-ink-3">Oförändrat</span>
                      )}
                    </Td>
                  </tr>
                );
              })}
            </Table>
          </section>
        );
      })}

      {preview && preview.rows.length > 0 && writable && (
        <div className="sticky bottom-0 -mx-1 flex flex-wrap items-center gap-3 border-t border-line bg-canvas px-1 py-3 text-[13px]">
          <div className="flex-1 text-ink-2">
            {changes.length} av {preview.rows.length} objekt får nytt nummer
            {duplicates.size > 0 && <span className="text-bad"> · {duplicates.size} dubbletter att rätta</span>}
          </div>
          <Button variant="ghost" size="sm" onClick={reset}>
            Återställ förslaget
          </Button>
          <Button onClick={() => setConfirming(true)} disabled={blocked}>
            Byt {changes.length} nummer
          </Button>
        </div>
      )}

      <Dialog open={confirming} onClose={() => setConfirming(false)} title="Byt objektsnummer">
        <div className="space-y-3 text-[13px]">
          <p>{changes.length} objekt får nytt nummer. Avtal, fakturor och historik följer med eftersom de hänger ihop med objektet, inte med numret.</p>
          <p className="text-ink-2">
            Redan skickade avier och bokförda verifikationer behåller texten med det gamla numret. Det gamla numret sparas och visas som tidigare nr. Numren går
            att ändra igen senare.
          </p>
          <div className="flex justify-end gap-2 pt-1">
            <Button variant="secondary" onClick={() => setConfirming(false)}>
              Avbryt
            </Button>
            <Button onClick={apply} disabled={busy}>
              {busy ? 'Byter…' : 'Byt nummer'}
            </Button>
          </div>
        </div>
      </Dialog>
    </>
  );
}
