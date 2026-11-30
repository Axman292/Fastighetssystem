import type { CompanyInfo } from './invoice-store';

type Doc = PDFKit.PDFDocument;

/**
 * Fakturans utseende: logotyp, accentfärg och avsändare. Används av hyresavier,
 * fakturor, kreditfakturor, påminnelser och kontoutdrag så att de ser likadana ut.
 * Betalningsuppgifterna ritas alltid i svart på ljus bakgrund så att de går att läsa
 * och skanna oavsett vilken färg bolaget väljer.
 */

/** Bolagsfärgerna i ljust läge, samma som --color-co-* i webbens globals.css. */
export const PALETTE: Record<string, string> = {
  gron: '#2e6b52',
  terrakotta: '#b0502f',
  skiffer: '#46618a',
  guld: '#9c6f12',
  rosa: '#a3466a',
  petrol: '#1d6b74',
  oliv: '#63721f',
  grafit: '#5a625e',
};

/** Accentfärgen som hex, eller null för svartvit faktura. */
export function accentHex(c: Pick<CompanyInfo, 'invoiceAccent' | 'color'>): string | null {
  const a = c.invoiceAccent ?? 'company';
  if (a === 'none') return null;
  if (a === 'company') return PALETTE[c.color ?? ''] ?? PALETTE.gron;
  if (/^#[0-9a-f]{6}$/i.test(a)) return a.toLowerCase();
  return PALETTE[a] ?? PALETTE.gron;
}

/** Blandar färgen med vitt. share = hur mycket av färgen som blir kvar (0–1). */
export function tint(hex: string, share: number): string {
  const n = parseInt(hex.slice(1), 16);
  const mix = (v: number) => Math.round(255 - (255 - v) * share);
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map(mix);
  return `#${((1 << 24) | (r << 16) | (g << 8) | b).toString(16).slice(1)}`;
}

const LOGO_HEIGHT = { small: 28, medium: 42, large: 58 } as const;
const LOGO_MAX_WIDTH = 200;
const ink = '#111827';
const muted = '#6b7280';
const neutralBox = '#f9fafb';
const neutralRule = '#e5e7eb';

// Varje bild läggs bara in en gång per PDF även om den används på hundra avier.
const opened = new WeakMap<Doc, Map<string, unknown>>();
function logoImage(doc: Doc, c: CompanyInfo) {
  const logo = c.logo;
  if (!logo) return null;
  let images = opened.get(doc);
  if (!images) opened.set(doc, (images = new Map()));
  let img = images.get(logo.key);
  if (!img) {
    try {
      img = (doc as unknown as { openImage(b: Buffer): unknown }).openImage(logo.content);
    } catch {
      return null;
    }
    images.set(logo.key, img);
  }
  // pdfkit tar emot en redan öppnad bild i stället för en Buffer
  return img as unknown as Buffer;
}

/** Färgad list längst upp på sidan. */
export function topBand(doc: Doc, c: CompanyInfo) {
  const accent = accentHex(c);
  if (!accent) return;
  doc.save();
  doc.rect(0, 0, doc.page.width, 6).fillColor(accent).fill();
  doc.restore();
}

/**
 * Avsändaren överst till vänster: logotyp (med bolagsnamnet under om det är valt),
 * eller bolagsnamn och adress som tidigare. Håller sig ovanför fönsterkuvertets adressruta.
 */
export function sender(doc: Doc, c: CompanyInfo, x: number, width: number) {
  topBand(doc, c);
  const img = logoImage(doc, c);
  if (img && c.logo) {
    const maxH = LOGO_HEIGHT[c.invoiceLogoSize ?? 'medium'] ?? LOGO_HEIGHT.medium;
    const scale = Math.min(maxH / c.logo.height, Math.min(LOGO_MAX_WIDTH, width) / c.logo.width);
    const h = c.logo.height * scale;
    doc.image(img, x, 40, { width: c.logo.width * scale, height: h });
    if (c.invoiceShowName !== false) {
      // Adressen står i sidfoten, så under logotypen räcker namnet.
      doc.font('Helvetica-Bold').fontSize(10).fillColor(ink).text(c.name, x, 40 + h + 6, { width, lineBreak: false, ellipsis: true });
    }
    return;
  }
  doc.font('Helvetica-Bold').fontSize(14).fillColor(ink).text(c.name, x, 48, { width });
  doc.font('Helvetica').fontSize(8.5).fillColor(muted).text([c.addressLine, [c.postalCode, c.city].filter(Boolean).join(' ')].filter(Boolean).join('\n'), { width });
}

/** Linjen under kolumnrubrikerna i tabeller. */
export function headRule(doc: Doc, c: CompanyInfo, x: number, y: number, width: number) {
  const accent = accentHex(c);
  doc.moveTo(x, y).lineTo(x + width, y).strokeColor(accent ?? neutralRule).lineWidth(accent ? 1 : 0.6).stroke();
  doc.lineWidth(0.6);
}

/** Rutan med betalningsuppgifter: svag ton av accentfärgen och en färgad kant till vänster. */
export function paymentBox(doc: Doc, c: CompanyInfo, x: number, y: number, width: number, height: number) {
  const accent = accentHex(c);
  doc.roundedRect(x, y, width, height, 6).fillColor(accent ? tint(accent, 0.07) : neutralBox).fill();
  doc.roundedRect(x, y, width, height, 6).strokeColor(accent ? tint(accent, 0.35) : neutralRule).lineWidth(0.6).stroke();
  if (accent) {
    doc.save();
    doc.roundedRect(x, y, width, height, 6).clip();
    doc.rect(x, y, 4, height).fillColor(accent).fill();
    doc.restore();
  }
}
