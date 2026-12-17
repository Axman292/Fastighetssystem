'use client';

import { useEffect, useRef, useState } from 'react';
import { Button, Card, ErrorNote } from './ui';
import { api } from '@/lib/api';

export interface Evidence {
  label: string;
  detail?: string;
}

/** Svar från AI-tolkningen. Bara uppgifter som står i fakturan finns med i fields. */
export interface Interpretation {
  suggestionId: string | null;
  textFound: boolean;
  aiUsed: boolean;
  supplier: { id: string; name: string; evidence: Evidence[] } | null;
  newSupplier: { name: string | null; orgNr: string | null; bankgiro: string | null } | null;
  fields: {
    kind?: 'invoice' | 'credit_note';
    invoiceNr?: string;
    invoiceDate?: string;
    dueDate?: string;
    ocr?: string;
    description?: string;
    netOre?: number;
    vatOre?: number;
    totalOre?: number;
    accountNumber?: string;
    propertyId?: string;
  };
  evidence: Record<string, Evidence[]>;
  warnings: string[];
  attestHint: string | null;
}

const FIELD_LABELS: Record<string, string> = {
  invoiceNr: 'Fakturanummer',
  invoiceDate: 'Fakturadatum',
  dueDate: 'Förfallodatum',
  ocr: 'OCR',
  totalOre: 'Att betala',
  vatOre: 'Moms',
  accountNumber: 'Konto',
  propertyId: 'Fastighet',
};

/**
 * Läs in fakturans PDF och fyll i formuläret. Visas bara när AI-tolkning är påslagen
 * i bolaget. Inget registreras; användaren kontrollerar och sparar som vanligt.
 */
export function InvoiceReader({ onResult }: { onResult: (r: Interpretation, file: File) => void }) {
  const [enabled, setEnabled] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<Interpretation | null>(null);
  const [fileName, setFileName] = useState<string | null>(null);
  const ref = useRef<HTMLInputElement>(null);

  useEffect(() => {
    api<{ enabled: boolean }>('/intelligence/supplier-invoice/enabled')
      .then((r) => setEnabled(r.enabled))
      .catch(() => setEnabled(false));
  }, []);

  async function read(files: FileList | null) {
    const file = files?.[0];
    if (!file) return;
    setBusy(true);
    setError(null);
    setResult(null);
    setFileName(file.name);
    try {
      const fd = new FormData();
      fd.append('file', file);
      const res = await fetch('/api/intelligence/supplier-invoice/interpret', { method: 'POST', body: fd, credentials: 'same-origin' });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.message ?? 'Fakturan kunde inte läsas');
      setResult(body);
      onResult(body, file);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
      if (ref.current) ref.current.value = '';
    }
  }

  if (!enabled) return null;
  const filled = result ? Object.keys(result.evidence).filter((k) => FIELD_LABELS[k]) : [];

  return (
    <Card className="p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="text-[13px] font-medium">Läs in fakturan</div>
          <p className="text-[12px] text-ink-3">
            Välj fakturans PDF så fylls uppgifterna i. Allt kontrolleras mot fakturans text och du sparar själv. PDF:en bifogas fakturan när du sparar.
          </p>
        </div>
        <input ref={ref} type="file" accept="application/pdf" className="hidden" onChange={(e) => read(e.target.files)} />
        <Button type="button" size="sm" variant="secondary" onClick={() => ref.current?.click()} disabled={busy}>
          {busy ? 'Läser fakturan…' : fileName ? 'Läs in en annan PDF' : 'Välj PDF'}
        </Button>
      </div>
      {error && <ErrorNote message={error} />}
      {result && (
        <div className="mt-3 space-y-2 border-t border-line pt-3 text-[12.5px]">
          <div className="text-ink-2">
            {fileName}
            {result.aiUsed ? ' lästes med AI.' : ' lästes utan AI.'}
          </div>
          {result.supplier && (
            <div>
              <span className="font-medium">Leverantör: {result.supplier.name}</span>
              <span className="text-ink-3"> – {result.supplier.evidence.map((e) => e.label.toLowerCase()).join(', ')}</span>
            </div>
          )}
          {!result.supplier && result.newSupplier && (
            <div className="text-warn">
              Leverantören finns inte i registret: {[result.newSupplier.name, result.newSupplier.orgNr, result.newSupplier.bankgiro && `bankgiro ${result.newSupplier.bankgiro}`].filter(Boolean).join(', ')}. Lägg upp den under Leverantörer först.
            </div>
          )}
          {filled.length > 0 && (
            <ul className="space-y-0.5">
              {filled.map((k) => (
                <li key={k}>
                  <span className="text-ink-2">{FIELD_LABELS[k]}:</span>{' '}
                  <span className="text-ink-3">
                    {result.evidence[k].map((e) => (e.detail ? `${e.label} (${e.detail})` : e.label)).join('. ')}
                  </span>
                </li>
              ))}
            </ul>
          )}
          {result.attestHint && <div className="text-ink-3">{result.attestHint}</div>}
          {result.warnings.map((w, i) => (
            <div key={i} className="text-warn">
              {w}
            </div>
          ))}
        </div>
      )}
    </Card>
  );
}
