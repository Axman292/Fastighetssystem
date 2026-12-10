import { BadRequestException, NotFoundException } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { deliverEmail } from '../billing/delivery';
import { accentHex } from '../billing/letterhead';
import { issuePortalToken, INVITE_DAYS, LOGIN_LINK_MINUTES } from './portal-auth';

export const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

export const settingsSchema = z.object({
  enabled: z.boolean(),
  welcomeText: z.string().trim().max(2000).nullable().optional().transform((v) => v || null),
  allowFaultReports: z.boolean().default(true),
  allowContactUpdate: z.boolean().default(true),
});

export interface PortalSettings {
  enabled: boolean;
  welcomeText: string | null;
  allowFaultReports: boolean;
  allowContactUpdate: boolean;
}

export async function portalSettings(client: PoolClient, companyId: string): Promise<PortalSettings> {
  const r = (
    await client.query(
      `select enabled, welcome_text as "welcomeText", allow_fault_reports as "allowFaultReports", allow_contact_update as "allowContactUpdate"
       from portal_setting where company_id = $1`,
      [companyId],
    )
  ).rows[0];
  return r ?? { enabled: false, welcomeText: null, allowFaultReports: true, allowContactUpdate: true };
}

/** Bolagets namn, färg och kontaktuppgifter som visas för hyresgästen. */
export async function portalCompany(client: PoolClient, companyId: string) {
  const c = (
    await client.query(
      `select c.name, coalesce(c.email_sender_name, c.name) as "senderName", c.short_name as "shortName", c.color, c.invoice_accent as "invoiceAccent", c.invoice_email as "email",
              c.invoice_phone as "phone", c.invoice_website as "website", c.bankgiro, c.plusgiro,
              c.address_line as "addressLine", c.postal_code as "postalCode", c.city,
              exists (select 1 from company_logo l where l.company_id = c.id) as "hasLogo",
              (select extract(epoch from l.updated_at)::bigint from company_logo l where l.company_id = c.id) as "logoVersion"
       from company c where c.id = $1`,
      [companyId],
    )
  ).rows[0];
  if (!c) throw new NotFoundException('Bolaget finns inte');
  const { invoiceAccent, color, ...rest } = c;
  return { ...rest, accent: accentHex({ invoiceAccent, color }) ?? '#2e6b52' };
}

// ---------------------------------------------------------------------
// Inbjudan
// ---------------------------------------------------------------------

export interface InviteResult {
  accountId: string;
  email: string;
  mail: { status: 'sent' | 'test' | 'failed'; note: string | null };
}

/**
 * Skapar (eller återanvänder) hyresgästens konto och skickar en inbjudan.
 * Länken visas aldrig för personalen, den går bara till hyresgästens e-post.
 */
export async function inviteCustomer(
  client: PoolClient,
  companyId: string,
  customerId: string,
  emailIn: string | null | undefined,
  baseUrl: string,
  invitedBy: string,
): Promise<InviteResult> {
  const cu = (
    await client.query(`select id, name, email, anonymized_at from customer where id = $1 and company_id = $2`, [customerId, companyId])
  ).rows[0];
  if (!cu) throw new NotFoundException('Hyresgästen finns inte i valt bolag');
  if (cu.anonymized_at) throw new BadRequestException('Hyresgästen är anonymiserad');
  const email = (emailIn || cu.email || '').trim().toLowerCase();
  if (!EMAIL_RE.test(email)) throw new BadRequestException('Hyresgästen saknar en giltig e-postadress. Lägg till den på kunden först.');

  const account = (
    await client.query(
      `insert into portal_account (company_id, customer_id, email, status, invited_at, invited_by)
       values ($1, $2, $3, 'invited', now(), $4)
       on conflict (company_id, customer_id) do update
         set email = excluded.email, invited_at = now(), invited_by = excluded.invited_by,
             status = case when portal_account.status = 'disabled' then 'invited' else portal_account.status end
       returning id`,
      [companyId, customerId, email, invitedBy || null],
    )
  ).rows[0] as { id: string };

  const co = await portalCompany(client, companyId);
  const token = await issuePortalToken(account.id, 'invite', client);
  const link = `${baseUrl}/mina-sidor/inloggning?token=${token}`;
  const text = [
    `Hej ${cu.name}!`,
    '',
    `${co.name} har öppnat Mina sidor för dig som hyresgäst.`,
    'Där ser du dina hyresavier och vad som är betalt, laddar ner ditt hyresavtal, gör felanmälan och följer ärendet, och läser meddelanden från oss.',
    '',
    `Klicka på länken för att logga in första gången. Länken gäller i ${INVITE_DAYS} dagar och kan bara användas en gång:`,
    link,
    '',
    `Sedan loggar du in på ${baseUrl}/mina-sidor med din e-postadress, så skickar vi en ny länk varje gång. Du behöver inget lösenord.`,
    '',
    'Vänliga hälsningar',
    co.name,
  ].join('\n');
  let mail: InviteResult['mail'];
  try {
    mail = await deliverEmail(
      { fromName: co.senderName, to: email, replyTo: co.email, subject: `Välkommen till Mina sidor hos ${co.name}`, text, attachments: [] },
      `mina-sidor-inbjudan-${account.id}-${Date.now()}`,
    );
  } catch (err) {
    mail = { status: 'failed', note: (err as Error).message.slice(0, 300) };
  }
  return { accountId: account.id, email, mail };
}

export function loginMailText(name: string, companyName: string, link: string): string {
  return [
    `Hej ${name}!`,
    '',
    `Här är din länk för att logga in på Mina sidor hos ${companyName}.`,
    `Länken gäller i ${LOGIN_LINK_MINUTES} minuter och kan bara användas en gång.`,
    '',
    link,
    '',
    'Har du inte bett om att logga in kan du bortse från meddelandet.',
    '',
    'Vänliga hälsningar',
    companyName,
  ].join('\n');
}
