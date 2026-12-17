import type { PoolClient } from 'pg';
import { activeAlerts } from '../contracts/alerts';
import { today } from '../common/money';
import { AUTONOMY } from './autonomy';
import { registerTemplate } from './registry';

/**
 * Morgonrundan: en regelbaserad sammanställning av det som behöver göras i dag.
 * Ingen AI. Varje punkt räknas fram ur samma tabeller som listorna den länkar till.
 */

export interface DigestItem {
  label: string;
  detail?: string;
  href?: string;
}

export interface DigestSection {
  key: string;
  label: string;
  count: number;
  /** Totalbelopp i öre när det är relevant. */
  amountOre?: number;
  tone: 'neutral' | 'warn' | 'bad';
  href: string;
  items: DigestItem[];
}

export interface MorningRound {
  date: string;
  companyId: string;
  total: number;
  sections: DigestSection[];
}

const kr = (ore: number) =>
  `${(ore / 100).toLocaleString('sv-SE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} kr`;

const TOP = 5;

/** Sammanställer morgonrundan för de bolag som RLS släpper igenom. */
export async function compileMorningRound(client: PoolClient, companyId: string, now = today()): Promise<MorningRound> {
  const q = async (sql: string, params: unknown[] = []) => (await client.query(sql, params)).rows;
  const sections: DigestSection[] = [];

  const unmatched = await q(
    `select t.id, t.amount_ore::float as "amountOre", t.payment_date::text as "date", coalesce(t.payer_name, 'Okänd avsändare') as payer
     from bank_transaction t where t.company_id = $1 and t.status = 'unmatched' and t.kind = 'payment'
     order by t.payment_date desc`,
    [companyId],
  );
  sections.push({
    key: 'unmatched_payments',
    label: 'Omatchade inbetalningar',
    count: unmatched.length,
    amountOre: unmatched.reduce((s, r) => s + r.amountOre, 0),
    tone: unmatched.length ? 'warn' : 'neutral',
    href: '/inbetalningar',
    items: unmatched.slice(0, TOP).map((r) => ({ label: `${kr(r.amountOre)} från ${r.payer}`, detail: r.date, href: `/inbetalningar` })),
  });

  const newSupplier = await q(
    `select i.id, s.name as supplier, i.total_ore::float as "totalOre", i.due_date::text as "dueDate"
     from supplier_invoice i join supplier s on s.id = i.supplier_id
     where i.company_id = $1 and i.status = 'registered' and i.created_at >= now() - interval '1 day'
     order by i.created_at desc`,
    [companyId],
  );
  sections.push({
    key: 'new_supplier_invoices',
    label: 'Nya leverantörsfakturor sedan i går',
    count: newSupplier.length,
    amountOre: newSupplier.reduce((s, r) => s + r.totalOre, 0),
    tone: 'neutral',
    href: '/leverantorsfakturor',
    items: newSupplier.slice(0, TOP).map((r) => ({ label: `${r.supplier}, ${kr(r.totalOre)}`, detail: `förfaller ${r.dueDate}`, href: `/leverantorsfakturor/${r.id}` })),
  });

  const overdue = await q(
    `select i.id, i.invoice_nr as nr, c.name as customer, b.balance_ore::float as "balanceOre", i.due_date::text as "dueDate"
     from invoice i join invoice_balance b on b.invoice_id = i.id join customer c on c.id = i.customer_id
     where i.company_id = $1 and i.status = 'issued' and b.balance_ore > 0 and i.due_date < $2::date
     order by i.due_date`,
    [companyId, now],
  );
  sections.push({
    key: 'overdue_invoices',
    label: 'Förfallna avier och fakturor',
    count: overdue.length,
    amountOre: overdue.reduce((s, r) => s + r.balanceOre, 0),
    tone: overdue.length ? 'bad' : 'neutral',
    href: '/fakturor',
    items: overdue.slice(0, TOP).map((r) => ({ label: `${r.customer}, ${kr(r.balanceOre)}`, detail: `förföll ${r.dueDate}`, href: `/fakturor/${r.id}` })),
  });

  const unpaidSupplier = await q(
    `select count(*)::int as n from supplier_invoice i
     where i.company_id = $1 and i.status in ('registered', 'approved') and i.due_date < $2::date`,
    [companyId, now],
  );
  if (unpaidSupplier[0].n) {
    sections.push({
      key: 'overdue_supplier_invoices',
      label: 'Förfallna leverantörsfakturor',
      count: unpaidSupplier[0].n,
      tone: 'bad',
      href: '/leverantorsfakturor',
      items: [],
    });
  }

  const compliance = await q(
    `select ci.id, ci.name, p.name as property, ci.next_due::text as "nextDue"
     from compliance_item ci join property p on p.id = ci.property_id
     where ci.company_id = $1 and ci.active and ci.next_due is not null and ci.next_due <= $2::date + ci.lead_days
     order by ci.next_due`,
    [companyId, now],
  );
  sections.push({
    key: 'compliance',
    label: 'Kommande myndighetskrav',
    count: compliance.length,
    tone: compliance.some((r) => r.nextDue < now) ? 'bad' : compliance.length ? 'warn' : 'neutral',
    href: '/myndighetskrav',
    items: compliance.slice(0, TOP).map((r) => ({
      label: `${r.name}, ${r.property}`,
      detail: r.nextDue < now ? `försenad sedan ${r.nextDue}` : `senast ${r.nextDue}`,
      href: `/myndighetskrav/${r.id}`,
    })),
  });

  const alerts = (await activeAlerts(client)).filter((a) => a.companyId === companyId);
  sections.push({
    key: 'contract_alerts',
    label: 'Avtalsbevakning',
    count: alerts.length,
    tone: alerts.some((a) => a.overdue) ? 'bad' : alerts.length ? 'warn' : 'neutral',
    href: '/avtal/bevakning',
    items: alerts.slice(0, TOP).map((a) => ({ label: `${a.label}: ${a.customerName}`, detail: a.message, href: a.link })),
  });

  const workOrders = await q(
    `select w.id, w.title, w.priority from work_order w
     where w.company_id = $1 and w.status = 'new' order by (w.priority = 'urgent') desc, w.created_at`,
    [companyId],
  );
  sections.push({
    key: 'new_work_orders',
    label: 'Nya felanmälningar',
    count: workOrders.length,
    tone: workOrders.some((w) => w.priority === 'urgent') ? 'bad' : workOrders.length ? 'warn' : 'neutral',
    href: '/arenden',
    items: workOrders.slice(0, TOP).map((w) => ({ label: w.title, detail: w.priority === 'urgent' ? 'brådskande' : undefined, href: `/arenden/${w.id}` })),
  });

  const approvals = await q(
    `select (select count(*)::int from ai_suggestion s where s.company_id = $1 and s.status = 'proposed') as suggestions,
            (select count(*)::int from supplier_invoice i where i.company_id = $1 and i.status = 'registered') as attest`,
    [companyId],
  );
  const pending = approvals[0].suggestions + approvals[0].attest;
  sections.push({
    key: 'pending_approvals',
    label: 'Väntande godkännanden',
    count: pending,
    tone: pending ? 'warn' : 'neutral',
    href: '/',
    items: [
      ...(approvals[0].suggestions ? [{ label: `${approvals[0].suggestions} förslag att godkänna`, href: '/' }] : []),
      ...(approvals[0].attest ? [{ label: `${approvals[0].attest} leverantörsfakturor att attestera`, href: '/leverantorsfakturor' }] : []),
    ],
  });

  // Misslyckade integrationer: bankhämtning, utskick av avier och automationer de senaste två dygnen
  const failures = await q(
    `select 'Hämtning av bankfiler' as label, coalesce(r.message, 'Fel vid hämtning') as detail, r.started_at as at, '/inbetalningar/automatisk' as href
       from bank_fetch_run r where r.status = 'error' and r.started_at >= now() - interval '2 days'
     union all
     select 'Avi kunde inte skickas', coalesce(d.error, d.recipient, ''), d.created_at, '/fakturor/' || d.invoice_id
       from invoice_delivery d where d.company_id = $1 and d.status = 'failed' and d.created_at >= now() - interval '2 days'
     union all
     select 'Automation misslyckades: ' || r.automation_key, coalesce(r.error, ''), r.finished_at, '/automation'
       from automation_run r where r.company_id = $1 and r.status = 'failed' and r.finished_at >= now() - interval '2 days'
     order by at desc`,
    [companyId],
  );
  sections.push({
    key: 'failed_integrations',
    label: 'Misslyckade integrationer',
    count: failures.length,
    tone: failures.length ? 'bad' : 'neutral',
    href: '/automation',
    items: failures.slice(0, TOP).map((f) => ({ label: f.label, detail: String(f.detail).slice(0, 200), href: f.href })),
  });

  return { date: now, companyId, total: sections.reduce((s, x) => s + x.count, 0), sections };
}

/** Sammanfattning i en mening för körningshistoriken. */
export function summarize(r: MorningRound): string {
  const parts = r.sections.filter((s) => s.count).map((s) => `${s.count} ${s.label.toLowerCase()}`);
  return parts.length ? `${r.total} punkter: ${parts.join(', ')}` : 'Inget att hantera i dag';
}

registerTemplate({
  key: 'morning_round',
  module: 'property',
  name: 'Morgonrunda',
  description:
    'Sammanställer varje morgon omatchade inbetalningar, nya och förfallna fakturor, myndighetskrav, avtalsbevakning, felanmälningar, väntande godkännanden och misslyckade integrationer. Regelbaserad, ingen AI.',
  kind: 'rule',
  maxAutonomy: AUTONOMY.OBSERVE,
  defaultAutonomy: AUTONOMY.OBSERVE,
  actions: ['digest.compile', 'flag.anomaly'],
  defaultSchedule: { time: '06:30', days: [1, 2, 3, 4, 5] },
  minutesPerItem: 10,
  handler: async (run) => {
    const round = await run.tx((client) => compileMorningRound(client, run.companyId));
    return { summary: summarize(round), result: round, minutesSaved: 10 };
  },
});

// Planerade mallar som syns i Automation Center men inte kan slås på ännu.
const planned: [string, string, string][] = [
  ['compliance_tasks', 'Uppgifter inför myndighetskontroller', 'Skapar interna uppgifter till ansvarig när en kontroll närmar sig.'],
  ['notice_deadlines', 'Uppsägningsfrister', 'Bevakar sista dag för uppsägning och skapar en intern påminnelse.'],
  ['rent_adjustments_due', 'Kommande hyresjusteringar', 'Hittar avtal med index eller trappa som ska justeras och förbereder underlag.'],
  ['cost_anomalies', 'Avvikande kostnader', 'Jämför leverantörskostnader mot tidigare perioder och budget och flaggar avvikelser.'],
  ['open_work_orders', 'Uppföljning av öppna arbetsorder', 'Påminner om arbetsorder som legat för länge utan åtgärd.'],
  ['ai_payment_match', 'AI-matchning av inbetalningar', 'Föreslår vilken avi en omatchad inbetalning hör till, med konkret underlag. Du godkänner.'],
  ['ai_supplier_invoice', 'AI-tolkning av leverantörsfakturor', 'Läser bifogad faktura och föreslår leverantör, belopp, konto, fastighet, kostnadsställe och attestant.'],
];
for (const [key, name, description] of planned) {
  registerTemplate({
    key,
    module: 'property',
    name,
    description,
    kind: key.startsWith('ai_') ? 'ai' : 'rule',
    maxAutonomy: key.startsWith('ai_') ? AUTONOMY.EXECUTE_AFTER_APPROVAL : AUTONOMY.AUTO_INTERNAL,
    defaultAutonomy: key.startsWith('ai_') ? AUTONOMY.RECOMMEND : AUTONOMY.OBSERVE,
    actions: key.startsWith('ai_') ? ['suggestion.create'] : ['task.create', 'reminder.create'],
    planned: true,
  });
}

export const MORNING_ROUND_KEY = 'morning_round';
