import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import nodemailer, { type SendMailOptions, type Transporter } from 'nodemailer';
import { autogiroState, renderInvoicePdf } from './invoice-pdf';
import { InvoiceDetail, loadInvoice } from './invoice-store';
import { DbContext, withContext } from '../db/db';
import { claim, settle } from './outbox';
import { blockReason } from './email-guard';
import { peppolXml } from './peppol';

const TITLE: Record<string, string> = { rent_notice: 'Hyresavi', invoice: 'Faktura', credit_note: 'Kreditfaktura' };

/**
 * Utskick av fakturor, avier, påminnelser och kontoutdrag.
 *
 * E-post skickas på riktigt på ett av två sätt:
 *  - Brevo (HTTP-API) när BREVO_API_KEY är satt. Fungerar även där vanliga SMTP-portar är
 *    spärrade, till exempel på Renders gratisnivå.
 *  - SMTP när SMTP_HOST är satt (SMTP_PORT, SMTP_SECURE, SMTP_USER, SMTP_PASS).
 * Avsändaradressen tas från MAIL_FROM (eller SMTP_FROM). Bolagets fakturamejl blir svarsadress.
 * Utan Brevo eller SMTP körs testläge: meddelandet sparas som .eml-fil i OUTBOX_DIR och
 * leveransen markeras "test", så att inget når kunden.
 *
 * Spärrlista (email-guard.ts): kontrolleras först, före allt annat och i alla lägen. En spärrad
 * mottagare får aldrig e-post, oavsett tillåtelselistan.
 *
 * Spärr för testmiljöer: när EMAIL_ALLOWLIST_ONLY=true skickas e-post bara till adresser i
 * EMAIL_ALLOWLIST (kommaseparerad, "@domän.se" tillåter en hel domän). Andra mottagare
 * hanteras som testläge och får en förklaring på leveransen.
 *
 * E-faktura skickas via en Peppol-accesspunkt. Tills en sådan är ansluten sparas
 * Peppol-filen i OUTBOX_DIR och kan också laddas ned från fakturan.
 * Brev skrivs ut från körningen och markeras som skickade.
 */
export type EmailMode = 'brevo' | 'smtp' | 'test';

export function deliveryMode(): { email: EmailMode; eInvoice: 'test'; outbox: string } {
  return {
    email: process.env.BREVO_API_KEY ? 'brevo' : process.env.SMTP_HOST ? 'smtp' : 'test',
    eInvoice: 'test',
    outbox: resolve(process.env.OUTBOX_DIR ?? join(process.cwd(), 'outbox')),
  };
}

/** Längsta tid att vänta på e-post- eller SMS-tjänsten. Utan gräns låser en tjänst som inte svarar hela utskicket. */
export const sendTimeoutMs = () => Number(process.env.MAIL_TIMEOUT_MS) || 20_000;

/** Gör om avbruten väntan till ett begripligt fel. */
export async function withTimeoutText<T>(service: string, call: Promise<T>): Promise<T> {
  try {
    return await call;
  } catch (err) {
    if ((err as Error).name === 'TimeoutError') {
      throw new Error(`${service} svarade inte inom ${Math.round(sendTimeoutMs() / 1000)} sekunder. Det är osäkert om meddelandet skickades. Kontrollera i tjänstens logg innan du skickar igen.`);
    }
    throw err;
  }
}

let transport: Transporter | undefined;
export function smtp(): Transporter {
  if (!transport) {
    transport = nodemailer.createTransport({
      host: process.env.SMTP_HOST,
      port: Number(process.env.SMTP_PORT ?? 587),
      secure: process.env.SMTP_SECURE === 'true',
      connectionTimeout: sendTimeoutMs(),
      greetingTimeout: sendTimeoutMs(),
      socketTimeout: sendTimeoutMs(),
      auth: process.env.SMTP_USER ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS } : undefined,
    });
  }
  return transport;
}

/** Ett e-postmeddelande med valfria PDF-bilagor. */
export interface OutgoingMail {
  /** Visningsnamn för avsändaren, normalt bolagets namn. */
  fromName: string;
  to: string;
  /** Kopia och dold kopia. Spärrlistan kontrollerar även dessa. */
  cc?: string[];
  bcc?: string[];
  replyTo?: string | null;
  subject: string;
  text: string;
  attachments: { filename: string; content: Buffer; contentType?: string }[];
}

/**
 * Avsändaradress: MAIL_FROM, SMTP_FROM, bolagets fakturamejl eller en platshållare.
 * Skrivs MAIL_FROM som "Namn <adress>" används bara adressen; namnet är alltid bolagets.
 */
export function senderAddress(companyEmail?: string | null): string {
  const raw = process.env.MAIL_FROM?.trim() || process.env.SMTP_FROM?.trim() || companyEmail || 'no-reply@example.se';
  return raw.match(/<([^<>\s]+@[^<>\s]+)>/)?.[1] ?? raw;
}

/** Namnet som syns som avsändare i inkorgen: bolagets avsändarnamn, annars bolagets namn. */
export function senderName(c: { name: string; emailSenderName?: string | null }): string {
  return c.emailSenderName?.trim() || c.name;
}

/**
 * Sista stycket i mejl som skickas för ett bolags räkning. Avsändaradressen är gemensam
 * (till exempel avier@terrametry.se), så texten säger tydligt vilket bolag som skickar
 * och att ett svar går till bolaget.
 */
export function senderNote(c: { name: string; orgNr?: string | null; invoiceEmail?: string | null }): string {
  return (
    `\n\n--\nDetta mejl skickas av ${c.name}${c.orgNr ? ` (org.nr ${c.orgNr})` : ''}.` +
    (c.invoiceEmail ? ` Har du frågor kan du svara på mejlet, så kommer svaret till ${c.name} (${c.invoiceEmail}).` : '')
  );
}

/** Null om adressen får ta emot e-post, annars en förklaring till varför den spärras. */
export function allowlistBlock(to: string): string | null {
  if (process.env.EMAIL_ALLOWLIST_ONLY !== 'true') return null;
  const list = (process.env.EMAIL_ALLOWLIST ?? '')
    .split(/[,;\s]+/)
    .map((x) => x.trim().toLowerCase())
    .filter(Boolean);
  const addr = to.trim().toLowerCase();
  const ok = list.some((e) => (e.startsWith('@') ? addr.endsWith(e) : addr === e));
  return ok ? null : `Inte skickat: testmiljön skickar bara till tillåtna testadresser och ${to} finns inte bland dem.`;
}

function toNodemailer(m: OutgoingMail, from: string): SendMailOptions {
  return {
    from: `"${m.fromName.replace(/"/g, '')}" <${from}>`,
    replyTo: m.replyTo ?? undefined,
    to: m.to,
    cc: m.cc?.length ? m.cc : undefined,
    bcc: m.bcc?.length ? m.bcc : undefined,
    subject: m.subject,
    text: m.text,
    attachments: m.attachments.map((a) => ({ filename: a.filename, content: a.content, contentType: a.contentType ?? 'application/pdf' })),
  };
}

/** Skickar via Brevos transaktions-API (https://developers.brevo.com/reference/sendtransacemail). */
async function sendBrevo(m: OutgoingMail, from: string): Promise<void> {
  const res = await withTimeoutText('Brevo', fetch(process.env.BREVO_API_URL ?? 'https://api.brevo.com/v3/smtp/email', {
    method: 'POST',
    signal: AbortSignal.timeout(sendTimeoutMs()),
    headers: { 'api-key': process.env.BREVO_API_KEY ?? '', 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({
      sender: { name: m.fromName.slice(0, 70), email: from },
      to: [{ email: m.to }],
      ...(m.cc?.length ? { cc: m.cc.map((email) => ({ email })) } : {}),
      ...(m.bcc?.length ? { bcc: m.bcc.map((email) => ({ email })) } : {}),
      ...(m.replyTo ? { replyTo: { email: m.replyTo } } : {}),
      subject: m.subject,
      textContent: m.text,
      // Brevo avvisar en tom lista ("attachment is missing"), så fältet utelämnas helt utan bilagor.
      ...(m.attachments.length
        ? { attachment: m.attachments.map((a) => ({ name: a.filename, content: a.content.toString('base64') })) }
        : {}),
    }),
  }));
  if (!res.ok) {
    let detail = '';
    try {
      const body = (await res.json()) as { message?: string; code?: string };
      detail = body.message ?? body.code ?? '';
    } catch {
      /* tomt svar */
    }
    if (res.status === 401) throw new Error(`Brevo nekade nyckeln (401). Kontrollera BREVO_API_KEY. ${detail}`.trim());
    throw new Error(`Brevo svarade ${res.status}${detail ? `: ${detail}` : ''}`);
  }
}

/**
 * Skickar ett e-postmeddelande, eller sparar det som .eml i OUTBOX_DIR i testläge
 * och när mottagaren spärras av EMAIL_ALLOWLIST. note förklarar en spärr.
 */
export async function deliverEmail(
  m: OutgoingMail,
  fileBase: string,
): Promise<{ status: 'sent' | 'test'; note: string | null; blocked?: true }> {
  // Spärrlistan först, i alla lägen och före tillåtelselistan. Ett spärrat meddelande skickas inte
  // och sparas inte heller som fil. Det markeras som test med förklaringen "Spärrad: …".
  const blocked = await blockReason({ to: m.to, cc: m.cc, bcc: m.bcc });
  if (blocked) {
    console.warn(`[e-postspärr] ${fileBase}: ${blocked}`);
    return { status: 'test', note: blocked, blocked: true };
  }
  const mode = deliveryMode();
  const from = senderAddress(m.replyTo);
  const block =
    mode.email === 'test' ? null : [m.to, ...(m.cc ?? []), ...(m.bcc ?? [])].map(allowlistBlock).find((x) => x) ?? null;
  if (mode.email === 'test' || block) {
    const raw = await nodemailer.createTransport({ streamTransport: true, buffer: true }).sendMail(toNodemailer(m, from));
    save(mode.outbox, `${fileBase}.eml`, raw.message as Buffer);
    return { status: 'test', note: block };
  }
  if (mode.email === 'brevo') await sendBrevo(m, from);
  else await smtp().sendMail(toNodemailer(m, from));
  return { status: 'sent', note: null };
}

function mailFor(d: InvoiceDetail, pdf: Buffer, to: string): OutgoingMail {
  const title = TITLE[d.kind] ?? 'Faktura';
  const credit = d.kind === 'credit_note';
  const kr = (ore: number) => `${(ore / 100).toLocaleString('sv-SE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} kr`;
  const ag = autogiroState(d);
  const text = credit
    ? `Hej,\n\nBifogat finns kreditfaktura ${d.invoiceNr} från ${d.company.name} på ${kr(-d.totalOre)}.\n\nVänliga hälsningar\n${d.company.name}`
    : ag === 'withdraw'
    ? `Hej,\n\nBifogat finns ${title.toLowerCase()} ${d.invoiceNr} från ${d.company.name}.\n\n` +
      `Belopp: ${kr(d.totalOre)}\nDras via autogiro: ${d.autogiro?.paymentDate ?? d.dueDate}\n\n` +
      `Beloppet dras automatiskt från ditt konto. Du ska inte betala själv. Se till att pengarna finns på kontot dagen före.\n\n` +
      `Vänliga hälsningar\n${d.company.name}` +
      (d.company.invoiceEmail ? `\n${d.company.invoiceEmail}` : '')
    : `Hej,\n\n${ag === 'failed' ? 'Dragningen via autogiro gick inte igenom, så du behöver betala själv. ' : ''}Bifogat finns ${title.toLowerCase()} ${d.invoiceNr} från ${d.company.name}.\n\n` +
      `Att betala: ${kr(d.totalOre)}\nFörfallodatum: ${d.dueDate}\n` +
      (d.company.bankgiro ? `Bankgiro: ${d.company.bankgiro}\n` : d.company.plusgiro ? `Plusgiro: ${d.company.plusgiro}\n` : '') +
      `OCR-nummer: ${d.ocr}\n\nVänliga hälsningar\n${d.company.name}` +
      (d.company.invoiceEmail ? `\n${d.company.invoiceEmail}` : '');
  return {
    fromName: senderName(d.company),
    replyTo: d.company.invoiceEmail,
    to,
    subject: `${title} ${d.invoiceNr} från ${d.company.name}`,
    text: text + senderNote(d.company),
    attachments: [{ filename: `${title.toLowerCase()}-${d.invoiceNr}.pdf`, content: pdf, contentType: 'application/pdf' }],
  };
}

/**
 * Skickar köade e-post- och e-fakturaleveranser. Brev lämnas köade tills de skrivits ut.
 * Anropas utanför transaktioner: varje leverans reserveras och sparas för sig (outbox.ts).
 */
export async function sendQueued(ctx: DbContext, deliveryIds: string[]): Promise<{ sent: number; test: number; failed: number; post: number }> {
  const result = { sent: 0, test: 0, failed: 0, post: 0 };
  if (!deliveryIds.length) return result;
  const rows: { id: string; invoiceId: string; channel: string; recipient: string }[] = await withContext(ctx, async (_db, client) =>
    (
      await client.query(
        `select id, invoice_id as "invoiceId", channel, recipient from invoice_delivery
         where id = any($1) and status = 'queued' order by created_at, id`,
        [deliveryIds],
      )
    ).rows,
  );
  const mode = deliveryMode();
  for (const r of rows) {
    if (r.channel === 'post') {
      result.post += 1;
      continue;
    }
    if (!(await claim(ctx, 'invoice_delivery', r.id))) continue;
    let out: { status: 'sent' | 'test'; note: string | null };
    try {
      const d = await withContext(ctx, (_db, client) => loadInvoice(client, r.invoiceId));
      if (d.status !== 'issued') throw new Error('Fakturan är inte utfärdad');
      if (r.channel === 'email') {
        const pdf = await renderInvoicePdf(d);
        out = await deliverEmail(mailFor(d, pdf, r.recipient), `${d.companyId}-${d.invoiceNr}-${r.id}`);
      } else {
        save(mode.outbox, `${d.companyId}-${d.invoiceNr}-${r.id}.xml`, Buffer.from(peppolXml(d), 'utf8'));
        out = { status: 'test', note: null };
      }
    } catch (err) {
      await settle(ctx, 'invoice_delivery', r.id, 'failed', (err as Error).message);
      result.failed += 1;
      continue;
    }
    // Utanför try: går mejlet iväg men resultatet inte att spara får raden aldrig bli 'failed' och skickas om
    await settle(ctx, 'invoice_delivery', r.id, out.status, out.note);
    result[out.status] += 1;
  }
  return result;
}

function save(dir: string, name: string, data: Buffer) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, name), data);
}
