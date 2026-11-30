import PDFDocument from 'pdfkit';
import { ink, muted, rule } from '../billing/invoice-pdf';
import { PARTY_LABEL, ResponsibilityItem } from './standards';

export interface ResponsibilityPdfData {
  contractNr: number;
  contractTitle: string;
  draft: boolean;
  company: { name: string; orgNr: string } | undefined;
  customer: { name: string };
  objects: { objectNr: string; addressLine: string | null; propertyName: string; designation: string }[];
  items: ResponsibilityItem[];
}

const tint = '#f3f4f6';

/**
 * Ritar gränsdragningslistan från en ny sida i ett befintligt dokument. Används
 * både för den fristående bilagan och sist i hyresavtalet.
 */
export function drawResponsibility(doc: PDFKit.PDFDocument, d: ResponsibilityPdfData, left: number, heading = 'Gränsdragningslista') {
  const width = doc.page.width - 2 * left;
  const bottom = doc.page.height - 70;
  let y = doc.page.margins.top;

  doc.font('Helvetica-Bold').fontSize(17).fillColor(ink).text(heading, left, y);
  y = doc.y + 2;
  doc
    .font('Helvetica')
    .fontSize(9)
    .fillColor(muted)
    .text(`Bilaga till ${d.contractTitle.toLowerCase()} nr ${d.contractNr}${d.draft ? ' · UTKAST' : ''}`, left, y);
  y = doc.y + 12;

  // Parter och objekt
  const half = (width - 24) / 2;
  const facts: [string, string][] = [
    ['Hyresvärd', d.company ? `${d.company.name}, org.nr ${d.company.orgNr}` : ''],
    ['Hyresgäst', d.customer.name],
    ['Objekt', d.objects.map((o) => [o.objectNr, o.addressLine].filter(Boolean).join(', ')).join('; ') || '–'],
    ['Fastighet', [...new Set(d.objects.map((o) => `${o.designation} (${o.propertyName})`))].join('; ') || '–'],
  ];
  for (let i = 0; i < facts.length; i += 2) {
    let h = 0;
    for (let j = 0; j < 2 && i + j < facts.length; j++) {
      const [label, value] = facts[i + j];
      const x = left + j * (half + 24);
      doc.font('Helvetica').fontSize(8).fillColor(muted).text(label, x, y);
      doc.font('Helvetica').fontSize(9.5).fillColor(ink).text(value, x, y + 10, { width: half });
      h = Math.max(h, 10 + doc.heightOfString(value || ' ', { width: half }));
    }
    y += h + 8;
  }

  doc
    .font('Helvetica')
    .fontSize(8.5)
    .fillColor(ink)
    .text(
      'Listan visar vem som ansvarar för drift och skötsel respektive underhåll och byte av lokalens eller lägenhetens delar och installationer. ' +
        'Den som ansvarar står för kostnaden om inte annat anges i kommentaren eller i hyresavtalet. Det som inte finns med i listan regleras av hyresavtalet och lag.',
      left,
      y + 2,
      { width },
    );
  y = doc.y + 12;

  const cols = [
    { label: 'Del', w: 0.38 },
    { label: 'Drift och skötsel', w: 0.15 },
    { label: 'Underhåll och byte', w: 0.15 },
    { label: 'Kommentar', w: 0.32 },
  ];
  const header = () => {
    let x = left;
    let h = 0;
    doc.font('Helvetica-Bold').fontSize(8).fillColor(muted);
    for (const c of cols) {
      doc.text(c.label, x + 2, y, { width: c.w * width - 6 });
      h = Math.max(h, doc.heightOfString(c.label, { width: c.w * width - 6 }));
      x += c.w * width;
    }
    y += h + 4;
    doc.moveTo(left, y).lineTo(left + width, y).strokeColor(ink).lineWidth(0.6).stroke();
    y += 5;
  };
  const newPage = () => {
    doc.addPage();
    y = doc.page.margins.top;
    header();
  };
  header();

  let category: string | null = null;
  for (const it of d.items) {
    const cells = [it.item, it.operation ? PARTY_LABEL[it.operation] : '–', it.maintenance ? PARTY_LABEL[it.maintenance] : '–', it.note ?? ''];
    doc.font('Helvetica').fontSize(9);
    const h = Math.max(...cells.map((c, i) => doc.heightOfString(c || ' ', { width: cols[i].w * width - 6 })));
    const needsHeading = it.category !== category;
    if (y + h + (needsHeading ? 22 : 0) > bottom) newPage();
    if (needsHeading) {
      category = it.category;
      doc.rect(left, y - 2, width, 16).fill(tint);
      doc.font('Helvetica-Bold').fontSize(9).fillColor(ink).text(it.category, left + 2, y + 1.5, { width: width - 4 });
      y += 18;
    }
    let x = left;
    cells.forEach((c, i) => {
      const bold = (i === 1 || i === 2) && c !== '–';
      doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(9).fillColor(i === 3 ? muted : ink).text(c, x + 2, y, { width: cols[i].w * width - 6 });
      x += cols[i].w * width;
    });
    y += h + 5;
    doc.moveTo(left, y - 2.5).lineTo(left + width, y - 2.5).strokeColor(rule).lineWidth(0.4).stroke();
  }
  if (!d.items.length) {
    doc.font('Helvetica').fontSize(9.5).fillColor(muted).text('Listan är tom.', left, y + 4);
    y = doc.y + 6;
  }

  // Underskrifter
  y += 30;
  if (y > bottom - 110) {
    doc.addPage();
    y = doc.page.margins.top + 20;
  }
  const sign = (x: number, role: string, name: string | undefined) => {
    doc.font('Helvetica').fontSize(8).fillColor(muted).text('Ort och datum', x, y + 26);
    doc.moveTo(x, y + 22).lineTo(x + half, y + 22).strokeColor(ink).lineWidth(0.6).stroke();
    doc.moveTo(x, y + 76).lineTo(x + half, y + 76).stroke();
    doc.text(role, x, y + 80);
    doc.fillColor(ink).text(name ?? '', x, y + 91, { width: half });
  };
  sign(left, 'För hyresvärden', d.company?.name);
  sign(left + half + 24, 'Hyresgäst', d.customer.name);
  doc.x = left;
  doc.y = y + 110;
}

/** Gränsdragningslistan som fristående PDF, att bifoga hyresavtalet. */
export function renderResponsibilityPdf(d: ResponsibilityPdfData): Promise<Buffer> {
  const left = 56;
  const doc = new PDFDocument({ size: 'A4', bufferPages: true, margins: { top: 52, bottom: 52, left, right: left }, info: { Title: `Gränsdragningslista avtal ${d.contractNr}` } });
  const chunks: Buffer[] = [];
  doc.on('data', (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((resolve) => doc.on('end', () => resolve(Buffer.concat(chunks))));
  drawResponsibility(doc, d, left);
  const range = doc.bufferedPageRange();
  for (let i = range.start; i < range.start + range.count; i++) {
    doc.switchToPage(i);
    doc.page.margins.bottom = 0;
    doc
      .font('Helvetica')
      .fontSize(7.5)
      .fillColor(muted)
      .text(`Gränsdragningslista · avtal ${d.contractNr} · sida ${i + 1} av ${range.count}`, left, doc.page.height - 36, {
        width: doc.page.width - 2 * left,
        align: 'center',
        lineBreak: false,
      });
  }
  doc.end();
  return done;
}
