import { ocrFor } from './billing-rules';
import { renderInvoicePdf } from './invoice-pdf';
import type { BillTo, CompanyInfo, InvoiceDetail } from './invoice-store';
import { renderRemindersPdf } from '../payments/letters-pdf';
import type { ReminderDetail } from '../payments/reminders';
import { today } from '../common/money';

export const PREVIEW_KINDS = ['rent_notice', 'invoice', 'credit_note', 'reminder'] as const;
export type PreviewKind = (typeof PREVIEW_KINDS)[number];

/** Påhittad mottagare. Förhandsvisningen använder aldrig riktiga hyresgäster. */
const billTo: BillTo = {
  customerNr: 1001,
  kind: 'person',
  name: 'Anna Exempelsson',
  nationalId: null,
  vatNr: null,
  careOf: null,
  addressLine: 'Exempelgatan 12 lgh 1102',
  postalCode: '123 45',
  city: 'Exempelstad',
  country: 'SE',
  reference: null,
  email: null,
  peppolId: null,
};

function addDays(iso: string, days: number) {
  const d = new Date(`${iso}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** Nästa hela månad som period, som på en vanlig hyresavi. */
function nextMonth(iso: string) {
  const [y, m] = iso.split('-').map(Number);
  const from = new Date(Date.UTC(y, m, 1));
  const to = new Date(Date.UTC(y, m + 1, 0));
  return { from: from.toISOString().slice(0, 10), to: to.toISOString().slice(0, 10) };
}

/** En exempelavi, exempelfaktura, kreditfaktura eller påminnelse med bolagets riktiga uppgifter och utseende. */
export function renderPreviewPdf(kind: PreviewKind, company: CompanyInfo): Promise<Buffer> {
  const date = today();
  const period = nextMonth(date);
  const ocr = ocrFor('10001');
  if (kind === 'reminder') {
    const r = {
      level: 1,
      reminderDate: date,
      dueDate: addDays(date, 10),
      balanceOre: 845000,
      feeOre: 6000,
      interestOre: 0,
      billTo,
      invoiceNr: 10001,
      invoiceKind: 'rent_notice',
      ocr,
      invoiceDate: addDays(date, -40),
      invoiceDueDate: addDays(date, -10),
      invoiceTotalOre: 845000,
      periodFrom: period.from,
      periodTo: period.to,
      contractNr: 2001,
      customerNr: 1001,
      feeInvoiceNr: null,
      interestBp: 1000,
      company,
    } as unknown as ReminderDetail;
    return renderRemindersPdf([r]);
  }
  const credit = kind === 'credit_note';
  const object = { objectNr: '1102', propertyName: 'Exempelhuset 1', periodFrom: period.from, periodTo: period.to };
  const lines = credit
    ? [{ ...object, description: 'Parkering, felaktigt debiterad', article: 'parking', quantity: 1, unitPriceOre: -45000, netOre: -45000, vatOre: 0, vatRateBp: 0 }]
    : kind === 'invoice'
      ? [
          { ...object, description: 'Byte av lås efter tappad nyckel', article: 'other', quantity: 1, unitPriceOre: 120000, netOre: 120000, vatOre: 30000, vatRateBp: 2500, periodFrom: null, periodTo: null },
          { ...object, description: 'Extra nyckel', article: 'other', quantity: 2, unitPriceOre: 25000, netOre: 50000, vatOre: 12500, vatRateBp: 2500, periodFrom: null, periodTo: null },
        ]
      : [
          { ...object, description: 'Hyra bostad', article: 'rent', quantity: 1, unitPriceOre: 780000, netOre: 780000, vatOre: 0, vatRateBp: 0 },
          { ...object, description: 'Parkering', article: 'parking', quantity: 1, unitPriceOre: 45000, netOre: 45000, vatOre: 0, vatRateBp: 0 },
          { ...object, description: 'Hushållsel', article: 'electricity', quantity: 1, unitPriceOre: 20000, netOre: 20000, vatOre: 0, vatRateBp: 0 },
        ];
  const net = lines.reduce((s, l) => s + l.netOre, 0);
  const vat = lines.reduce((s, l) => s + l.vatOre, 0);
  const d = {
    kind,
    status: 'issued',
    invoiceNr: credit ? 10002 : 10001,
    invoiceDate: date,
    dueDate: kind === 'rent_notice' ? addDays(period.from, -1) : addDays(date, 30),
    customerNr: 1001,
    contractNr: kind === 'rent_notice' ? 2001 : null,
    periodFrom: kind === 'rent_notice' ? period.from : null,
    periodTo: kind === 'rent_notice' ? period.to : null,
    yourReference: null,
    ourReference: null,
    ocr: credit ? null : ocr,
    credited: credit ? { kind: 'rent_notice', invoiceNr: 10001 } : null,
    creditReason: credit ? 'Parkeringen sades upp förra månaden' : null,
    message: null,
    lines,
    netOre: net,
    vatOre: vat,
    roundingOre: 0,
    totalOre: net + vat,
    billTo,
    company,
    autogiro: null,
  } as unknown as InvoiceDetail;
  return renderInvoicePdf(d);
}
