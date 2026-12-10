import PDFDocument from 'pdfkit';
import { ink, L, muted, rule } from '../billing/invoice-pdf';
import { KEY_KIND_LABEL } from './keys';

export interface KeyReceiptPdfData {
  kind: 'handout' | 'return';
  company: { name: string; orgNr: string; addressLine: string | null; postalCode: string | null; city: string | null };
  receipt: {
    receiptNr: number;
    recipientKind: 'tenant' | 'contractor' | 'other';
    recipientName: string;
    recipientPhone: string | null;
    customerNr: number | null;
    propertyName: string;
    objectNr: string | null;
    addressLine: string | null;
    contractNr: number | null;
    handedOutOn: string;
    dueBackOn: string | null;
    note: string | null;
    voidedAt?: string | Date | null;
    voidReason?: string | null;
  };
  lines: { keyNr: string; kind: keyof typeof KEY_KIND_LABEL; keySystem: string | null; description: string | null; count: number; returned: number; lost: number; outCount: number }[];
  returns: { keyNr: string; kind: 'returned' | 'lost'; count: number; occurredOn: string; note: string | null }[];
}

const RECIPIENT: Record<KeyReceiptPdfData['receipt']['recipientKind'], string> = {
  tenant: 'Hyresgäst',
  contractor: 'Hantverkare',
  other: 'Mottagare',
};

/**
 * Nyckelkvittens att skriva ut och skriva under.
 * Utlämning: mottagaren kvitterar att nycklarna tagits emot och förbinder sig att lämna tillbaka dem.
 * Återlämning: hyresvärden kvitterar att nycklarna kommit tillbaka.
 */
export function renderKeyReceipt(d: KeyReceiptPdfData): Promise<Buffer> {
  const handout = d.kind === 'handout';
  const title = handout ? 'Nyckelkvittens' : 'Kvitto på återlämnade nycklar';
  const doc = new PDFDocument({ size: 'A4', margins: { top: 48, bottom: 48, left: L, right: L }, info: { Title: `${title} ${d.receipt.receiptNr}` } });
  const chunks: Buffer[] = [];
  doc.on('data', (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((resolve) => doc.on('end', () => resolve(Buffer.concat(chunks))));
  const width = doc.page.width - 2 * L;
  const r = d.receipt;
  const c = d.company;

  doc.font('Helvetica-Bold').fontSize(18).fillColor(ink).text(title, L, 48);
  doc.font('Helvetica').fontSize(10).fillColor(muted).text(`Nr ${r.receiptNr}`, L, 74);
  if (r.voidedAt) {
    doc.font('Helvetica-Bold').fontSize(10).fillColor('#b42318').text(`MAKULERAD: ${r.voidReason ?? ''}`, L + 80, 74, { width: width - 80 });
  }
  doc
    .font('Helvetica-Bold')
    .fontSize(10)
    .fillColor(ink)
    .text(c.name, L, 48, { width, align: 'right' });
  doc
    .font('Helvetica')
    .fontSize(9)
    .fillColor(muted)
    .text([`Org.nr ${c.orgNr}`, c.addressLine, [c.postalCode, c.city].filter(Boolean).join(' ')].filter(Boolean).join('\n'), L, 62, { width, align: 'right' });

  let y = 120;
  const half = (width - 24) / 2;
  const pair = (rows: [string, string | null][]) => {
    rows.forEach(([label, value], i) => {
      const x = L + (i % 2) * (half + 24);
      const yy = y + Math.floor(i / 2) * 34;
      doc.font('Helvetica').fontSize(8).fillColor(muted).text(label, x, yy);
      doc.font('Helvetica').fontSize(10.5).fillColor(ink).text(value || '–', x, yy + 11, { width: half });
    });
    y += Math.ceil(rows.length / 2) * 34 + 6;
  };

  pair([
    [RECIPIENT[r.recipientKind], `${r.recipientName}${r.customerNr ? ` (kund ${r.customerNr})` : ''}`],
    ['Telefon', r.recipientPhone],
    ['Fastighet', r.propertyName],
    ['Objekt', [r.objectNr, r.addressLine].filter(Boolean).join(', ') || null],
    ['Utlämnat', r.handedOutOn],
    [r.contractNr ? 'Avtal' : 'Ska lämnas tillbaka senast', r.contractNr ? String(r.contractNr) : r.dueBackOn ?? 'Vid avflyttning eller på begäran'],
  ]);

  // Tabell med nycklarna
  y += 8;
  const cols = handout
    ? [
        { label: 'Märkning', w: 0.17 },
        { label: 'Typ', w: 0.14 },
        { label: 'Nyckelsystem', w: 0.22 },
        { label: 'Går till', w: 0.37 },
        { label: 'Antal', w: 0.1, right: true },
      ]
    : [
        { label: 'Märkning', w: 0.2 },
        { label: 'Typ', w: 0.16 },
        { label: 'Utlämnat', w: 0.16, right: true },
        { label: 'Tillbaka', w: 0.16, right: true },
        { label: 'Borttappat', w: 0.16, right: true },
        { label: 'Kvar ute', w: 0.16, right: true },
      ];
  const header = () => {
    let x = L;
    doc.font('Helvetica-Bold').fontSize(8.5).fillColor(muted);
    for (const col of cols) {
      doc.text(col.label, x + 2, y, { width: col.w * width - 4, align: col.right ? 'right' : 'left' });
      x += col.w * width;
    }
    y += 14;
    doc.moveTo(L, y).lineTo(L + width, y).strokeColor(rule).lineWidth(0.8).stroke();
    y += 6;
  };
  header();
  for (const l of d.lines) {
    const cells = handout
      ? [l.keyNr, KEY_KIND_LABEL[l.kind], l.keySystem ?? '', l.description ?? '', String(l.count)]
      : [l.keyNr, KEY_KIND_LABEL[l.kind], String(l.count), String(l.returned), String(l.lost), String(l.outCount)];
    let x = L;
    let h = 0;
    doc.font('Helvetica').fontSize(9.5).fillColor(ink);
    cols.forEach((col, i) => {
      const w = col.w * width - 4;
      doc.text(cells[i], x + 2, y, { width: w, align: col.right ? 'right' : 'left' });
      h = Math.max(h, doc.heightOfString(cells[i] || ' ', { width: w }));
      x += col.w * width;
    });
    y += h + 6;
    doc.moveTo(L, y - 3).lineTo(L + width, y - 3).strokeColor(rule).lineWidth(0.4).stroke();
  }
  if (handout) {
    const total = d.lines.reduce((s, l) => s + l.count, 0);
    doc.font('Helvetica-Bold').fontSize(9.5).fillColor(ink).text(`Totalt ${total} st`, L, y + 2, { width, align: 'right' });
    y += 18;
  }

  if (!handout && d.returns.length) {
    y += 10;
    doc.font('Helvetica-Bold').fontSize(10).fillColor(ink).text('Registrerat', L, y);
    y += 14;
    for (const x of d.returns) {
      doc
        .font('Helvetica')
        .fontSize(9)
        .fillColor(ink)
        .text(`${x.occurredOn}  ${x.keyNr}: ${x.count} st ${x.kind === 'lost' ? 'borttappad' : 'återlämnad'}${x.count > 1 && x.kind === 'lost' ? 'e' : ''}${x.note ? ` (${x.note})` : ''}`, L, y, { width });
      y = doc.y + 3;
    }
  }

  if (r.note) {
    y += 8;
    doc.font('Helvetica').fontSize(8).fillColor(muted).text('Anteckning', L, y);
    doc.font('Helvetica').fontSize(9.5).fillColor(ink).text(r.note, L, y + 11, { width });
    y = doc.y + 6;
  }

  y += 14;
  const terms = handout
    ? [
        'Jag har tagit emot nycklarna ovan och ansvarar för dem tills de lämnas tillbaka.',
        'Nycklarna får inte kopieras eller lämnas vidare utan hyresvärdens medgivande. Alla nycklar ska lämnas tillbaka vid avflyttning eller när uppdraget är klart.',
        'En borttappad nyckel ska anmälas till hyresvärden direkt. Kostnaden för ny nyckel, och vid behov byte av lås eller cylinder, kan debiteras.',
      ]
    : ['Hyresvärden har tagit emot nycklarna som är markerade som tillbaka ovan.'];
  for (const t of terms) {
    doc.font('Helvetica').fontSize(8.5).fillColor(ink).text(t, L, y, { width });
    y = doc.y + 5;
  }

  y = Math.max(y + 28, 0);
  if (y > doc.page.height - 140) {
    doc.addPage();
    y = 80;
  }
  const signers = handout ? [`Mottagarens underskrift`, 'Namnförtydligande'] : ['Hyresvärdens underskrift', 'Namnförtydligande'];
  for (const row of [['Ort och datum', ''], signers]) {
    row.forEach((label, i) => {
      if (!label) return;
      const x = L + i * (half + 24);
      doc.moveTo(x, y + 22).lineTo(x + half, y + 22).strokeColor(ink).lineWidth(0.8).stroke();
      doc.font('Helvetica').fontSize(8).fillColor(muted).text(label, x, y + 26);
    });
    y += 50;
  }
  if (!handout) {
    doc.font('Helvetica').fontSize(8).fillColor(muted).text(`Lämnat av: ${r.recipientName}`, L, y);
  }
  doc.end();
  return done;
}
