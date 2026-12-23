export type Channel = 'email' | 'sms' | 'portal';
export type RecipientStatus = 'queued' | 'sending' | 'sent' | 'test' | 'failed' | 'skipped';

export interface Counts {
  sent: number;
  test: number;
  failed: number;
  skipped: number;
  queued: number;
  emails: number;
  sms: number;
}

export interface Campaign extends Counts {
  id: string;
  companyId: string;
  companyName: string;
  campaignNr: number;
  name: string;
  sendEmail: boolean;
  sendSms: boolean;
  publishPortal?: boolean;
  subject: string | null;
  status: 'sending' | 'done';
  recipientCount: number;
  createdAt: string;
  createdByName: string | null;
}

export interface CampaignRecipient {
  id: string;
  customerId: string | null;
  customerNr: number | null;
  customerName: string;
  channel: Channel;
  recipient: string | null;
  subject: string | null;
  body: string;
  status: RecipientStatus;
  note: string | null;
  sentAt: string | null;
}

export interface CampaignDetail extends Campaign {
  body: string | null;
  smsBody: string | null;
  criteria: Criteria & { excludeCustomerIds?: string[] };
  templateName: string | null;
  sending: boolean;
  recipients: CampaignRecipient[];
}

export interface Criteria {
  propertyIds: string[];
  objectTypes: string[];
  contractTypes: string[];
  contractStatuses: string[];
  includeContacts: boolean;
}

export interface Content {
  sendEmail: boolean;
  sendSms: boolean;
  /** Publicera på hyresgästens Mina sidor. */
  publishPortal?: boolean;
  subject: string;
  body: string;
  smsBody: string;
}

export interface Template {
  id: string;
  companyId: string;
  companyName: string;
  name: string;
  subject: string;
  body: string;
  smsBody: string;
  active: boolean;
}

export interface BuiltInTemplate {
  key: string;
  name: string;
  subject: string;
  body: string;
  smsBody: string;
}

export interface DeliveryConfig {
  email: 'brevo' | 'smtp' | 'test';
  sms: 'brevo' | '46elks' | 'test';
  allowlistOnly: boolean;
  fields: { key: string; label: string; example: string }[];
}

export interface PreviewDelivery {
  channel: Channel;
  recipient: string | null;
  owner: string;
  skip: string | null;
  blocked: string | null;
}

export interface PreviewRecipient {
  customerId: string;
  customerNr: number;
  name: string;
  properties: string[];
  objects: string[];
  deliveries: PreviewDelivery[];
  subject: string | null;
  body: string | null;
  smsBody: string | null;
}

export interface Preview {
  recipients: PreviewRecipient[];
  summary: {
    tenants: number;
    emails: number;
    sms: number;
    missingEmail: number;
    missingSms: number;
    smsParts: { chars: number; parts: number; perPart: number; unicode: boolean };
  };
  issues: string[];
  config: DeliveryConfig;
}

export const CONTRACT_STATUS_LABEL: Record<string, string> = {
  current: 'Nuvarande hyresgäster',
  notice: 'Uppsagda, inte utflyttade',
  upcoming: 'Kommande inflyttning',
  ended: 'Tidigare hyresgäster',
};

export const CHANNEL_LABEL: Record<Channel, string> = { email: 'E-post', sms: 'SMS', portal: 'Mina sidor' };

export const RECIPIENT_STATUS: Record<RecipientStatus, { label: string; tone: 'good' | 'warn' | 'neutral' | 'bad' | 'accent' }> = {
  sent: { label: 'Skickat', tone: 'good' },
  test: { label: 'Testläge', tone: 'accent' },
  queued: { label: 'I kö', tone: 'neutral' },
  sending: { label: 'Skickas', tone: 'accent' },
  failed: { label: 'Misslyckades', tone: 'bad' },
  skipped: { label: 'Hoppades över', tone: 'warn' },
};

export function channelsLabel(c: { sendEmail: boolean; sendSms: boolean; publishPortal?: boolean }): string {
  const list = [c.sendEmail && 'E-post', c.sendSms && 'SMS', c.publishPortal && 'Mina sidor'].filter(Boolean) as string[];
  return list.length > 1 ? `${list.slice(0, -1).join(', ')} och ${list[list.length - 1]}` : (list[0] ?? '');
}

// -------------------------------------------------------------------- brev

export interface LetterAddress {
  careOf?: string | null;
  addressLine?: string | null;
  postalCode?: string | null;
  city?: string | null;
  country?: string;
}

export interface Letter {
  id: string;
  companyId: string;
  companyName: string;
  letterNr: number;
  name: string;
  subject: string;
  recipientCount: number;
  missingAddress: number;
  printedAt: string | null;
  createdAt: string;
  createdByName: string | null;
}

export interface LetterRecipient {
  id: string;
  customerId: string | null;
  customerNr: number | null;
  customerName: string;
  address: LetterAddress;
  missingAddress: boolean;
  subject: string;
  body: string;
}

export interface LetterDetail extends Omit<Letter, 'missingAddress'> {
  body: string;
  templateName: string | null;
  recipients: LetterRecipient[];
}

export interface LetterPreviewRecipient {
  customerId: string;
  customerNr: number;
  name: string;
  properties: string[];
  objects: string[];
  address: LetterAddress | null;
  addressSource: 'customer' | 'object' | null;
  subject: string;
  body: string;
}

export interface LetterPreview {
  recipients: LetterPreviewRecipient[];
  summary: { tenants: number; missingAddress: number };
  issues: string[];
  fields: { key: string; label: string; example: string }[];
  company: { name: string; addressLine: string | null; postalCode: string | null; city: string | null };
}

export function addressLines(a: LetterAddress | null | undefined): string[] {
  if (!a) return [];
  return [a.careOf ? `c/o ${a.careOf}` : null, a.addressLine, [a.postalCode, a.city].filter(Boolean).join(' ') || null, a.country && a.country !== 'SE' ? a.country : null].filter(
    (x): x is string => !!x,
  );
}

// -------------------------------------------------------------------- anslagstavla

export type NoticeState = 'active' | 'upcoming' | 'expired';

export interface Notice {
  id: string;
  companyId: string;
  companyName: string;
  propertyId: string | null;
  propertyName: string | null;
  title: string;
  body: string;
  pinned: boolean;
  publishFrom: string;
  publishUntil: string | null;
  state: NoticeState;
  portalEnabled: boolean;
  createdAt: string;
  updatedAt: string;
  createdByName: string | null;
}

export const NOTICE_STATE: Record<NoticeState, { label: string; tone: 'good' | 'accent' | 'neutral' }> = {
  active: { label: 'Visas nu', tone: 'good' },
  upcoming: { label: 'Kommande', tone: 'accent' },
  expired: { label: 'Avslutat', tone: 'neutral' },
};
