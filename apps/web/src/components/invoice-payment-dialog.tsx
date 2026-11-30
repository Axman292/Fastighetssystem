'use client';

import { useEffect, useState } from 'react';
import { Button, Dialog, ErrorNote, Field, Input, Select } from './ui';
import { api, ApiError, errorsOutside } from '@/lib/api';
import { PAYMENT_METHOD_LABEL, fmtOre, todayIso } from '@/lib/format';

/** Det som behövs för att registrera en betalning på en faktura. */
export interface PayableInvoice {
  id: string;
  companyId: string;
  balanceOre: number;
  ocr: string | null;
  invoiceNr?: number | null;
  customerName?: string;
}

/**
 * Registrerar en inbetalning på en utfärdad faktura. Används både på fakturasidan
 * och direkt från fakturalistan. Beloppet förifylls med det som är kvar att betala;
 * ett lägre belopp blir en delbetalning och ett högre ligger kvar som ej fördelat på kunden.
 */
export function InvoicePaymentDialog({ invoice, onClose, onDone }: { invoice: PayableInvoice | null; onClose: () => void; onDone: (msg: string) => void }) {
  const [amount, setAmount] = useState('');
  const [date, setDate] = useState(todayIso());
  const [method, setMethod] = useState('bankgiro');
  const [reference, setReference] = useState('');
  const [error, setError] = useState<ApiError | null>(null);
  const [busy, setBusy] = useState(false);
  const open = !!invoice;
  useEffect(() => {
    if (invoice) {
      setAmount(String(invoice.balanceOre / 100).replace('.', ','));
      setDate(todayIso());
      setMethod('bankgiro');
      setReference(invoice.ocr ?? '');
      setError(null);
      setBusy(false);
    }
  }, [invoice]);
  const fe = (p: string) => error?.fields.find((f) => f.path === p)?.message;
  const title = invoice?.invoiceNr ? `Registrera betalning – faktura ${invoice.invoiceNr}` : 'Registrera betalning';

  async function submit() {
    if (!invoice || busy) return;
    setError(null);
    setBusy(true);
    try {
      const r = await api<{ unallocatedOre: number; state: string }>(`/invoices/${invoice.id}/payments`, {
        method: 'POST',
        body: { amount: Number(amount.replace(/\s/g, '').replace(',', '.')), paymentDate: date, method, reference: reference || null },
        companyId: invoice.companyId,
      });
      const nr = invoice.invoiceNr ? `Faktura ${invoice.invoiceNr}` : 'Fakturan';
      onDone(
        r.unallocatedOre > 0
          ? `Betalningen är registrerad. ${fmtOre(r.unallocatedOre, true)} var mer än fakturabeloppet och ligger kvar som ej fördelat på kunden.`
          : r.state === 'paid'
            ? `${nr} är betald.`
            : `Delbetalningen på ${nr.toLowerCase()} är registrerad.`,
      );
    } catch (e) {
      setError(e as ApiError);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={open} onClose={onClose} title={title}>
      {invoice && (
        <form
          className="space-y-3.5"
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
        >
          <p className="text-[13px] text-ink-2">
            {invoice.customerName && <>{invoice.customerName}. </>}
            Kvar att betala: {fmtOre(invoice.balanceOre, true)}. Ett lägre belopp blir en delbetalning.
          </p>
          <div className="grid grid-cols-2 gap-4">
            <Field label="Belopp (kr)" error={fe('amount')}>
              <Input inputMode="decimal" autoFocus value={amount} onChange={(e) => setAmount(e.target.value)} />
            </Field>
            <Field label="Betalningsdag" error={fe('paymentDate')}>
              <Input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
            </Field>
            <Field label="Betalsätt">
              <Select value={method} onChange={(e) => setMethod(e.target.value)}>
                {Object.entries(PAYMENT_METHOD_LABEL).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Referens">
              <Input value={reference} onChange={(e) => setReference(e.target.value)} />
            </Field>
          </div>
          <ErrorNote message={errorsOutside(error, ['amount', 'paymentDate'])} />
          <div className="flex justify-end gap-2 pt-1">
            <Button type="button" variant="ghost" onClick={onClose}>
              Avbryt
            </Button>
            <Button type="submit" disabled={busy}>
              {busy ? 'Registrerar…' : 'Registrera'}
            </Button>
          </div>
        </form>
      )}
    </Dialog>
  );
}
