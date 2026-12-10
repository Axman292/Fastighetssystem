import { Injectable, Logger, OnApplicationBootstrap, OnApplicationShutdown } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { deliverEmail } from '../billing/delivery';
import { today } from '../common/money';
import { stockholmNow } from '../contracts/alert-digest';
import { getPool, withContext } from '../db/db';
import { CATEGORY_LABEL, Category } from './templates';

export const PERMISSION = 'compliance.manage';

// ---------------------------------------------------------------------
// Datum
// ---------------------------------------------------------------------

export function addDays(iso: string, days: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** Lägger till månader. Finns inte dagen i målmånaden blir det månadens sista dag (31 jan + 1 = 28/29 feb). */
export function addMonths(iso: string, months: number): string {
  const [y, m, d] = iso.split('-').map(Number);
  const first = new Date(Date.UTC(y, m - 1 + months, 1));
  const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  first.setUTCDate(Math.min(d, last));
  return first.toISOString().slice(0, 10);
}

/** Nästa datum efter en utförd kontroll: utfört datum plus intervallet. Engångskrav får inget nytt datum. */
export function nextDueAfter(performed: string, intervalMonths: number | null): string | null {
  return intervalMonths ? addMonths(performed, intervalMonths) : null;
}

export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

// ---------------------------------------------------------------------
// Status på ett krav
// ---------------------------------------------------------------------

export type ItemStatus = 'overdue' | 'due' | 'ok' | 'no_date' | 'done' | 'inactive';

export const STATUS_LABEL: Record<ItemStatus, string> = {
  overdue: 'Försenad',
  due: 'Dags snart',
  ok: 'I ordning',
  no_date: 'Datum saknas',
  done: 'Utförd',
  inactive: 'Inaktiv',
};

/**
 * overdue = nästa datum har passerat, due = inom framförhållningen, ok = längre fram,
 * no_date = återkommande krav utan datum eller engångskrav som inte gjorts, done = engångskrav som gjorts.
 */
export function itemStatus(i: { active: boolean; nextDue: string | null; lastDone: string | null; leadDays: number; intervalMonths: number | null }, now = today()): ItemStatus {
  if (!i.active) return 'inactive';
  if (!i.nextDue) return !i.intervalMonths && i.lastDone ? 'done' : 'no_date';
  if (i.nextDue < now) return 'overdue';
  if (i.nextDue <= addDays(now, i.leadDays)) return 'due';
  return 'ok';
}

// ---------------------------------------------------------------------
// Påminnelser
// ---------------------------------------------------------------------

export type AlertKind = 'due' | 'no_date' | 'remark';

export interface ComplianceAlert {
  key: string;
  kind: AlertKind;
  label: string;
  date: string;
  overdue: boolean;
  severity: 'high' | 'normal';
  itemId: string;
  itemName: string;
  category: Category;
  categoryLabel: string;
  propertyId: string;
  propertyName: string;
  buildingName: string | null;
  companyId: string;
  companyName: string;
  responsibleName: string | null;
  supplierName: string | null;
  message: string;
  inspectionId: string | null;
  /** Kalendern: ett beräknat framtida tillfälle (nästa datum plus intervallet). */
  projected?: boolean;
}

interface ItemRow {
  id: string;
  name: string;
  category: Category;
  kind: string;
  intervalMonths: number | null;
  leadDays: number;
  nextDue: string | null;
  lastDone: string | null;
  propertyId: string;
  propertyName: string;
  buildingName: string | null;
  companyId: string;
  companyName: string;
  responsibleName: string | null;
  supplierName: string | null;
}

const ITEM_SQL = `
  select i.id, i.name, i.category, i.kind, i.interval_months as "intervalMonths", i.lead_days as "leadDays",
         i.next_due::text as "nextDue", i.last_done::text as "lastDone",
         p.id as "propertyId", p.name as "propertyName", b.name as "buildingName",
         c.id as "companyId", c.name as "companyName", u.name as "responsibleName", s.name as "supplierName"
  from compliance_item i
  join property p on p.id = i.property_id
  join company c on c.id = i.company_id
  left join building b on b.id = i.building_id
  left join app_user u on u.id = i.responsible_user_id
  left join supplier s on s.id = i.supplier_id
  where i.active and p.sold_date is null`;

function base(r: ItemRow): Omit<ComplianceAlert, 'key' | 'kind' | 'label' | 'date' | 'overdue' | 'severity' | 'message' | 'inspectionId'> {
  return {
    itemId: r.id,
    itemName: r.name,
    category: r.category,
    categoryLabel: CATEGORY_LABEL[r.category] ?? r.category,
    propertyId: r.propertyId,
    propertyName: r.propertyName,
    buildingName: r.buildingName,
    companyId: r.companyId,
    companyName: r.companyName,
    responsibleName: r.responsibleName,
    supplierName: r.supplierName,
  };
}

function dueMessage(date: string, now: string): string {
  const n = daysBetween(now, date);
  if (n < 0) return `Skulle ha gjorts ${date}, ${-n} ${-n === 1 ? 'dag' : 'dagar'} sedan.`;
  if (n === 0) return 'Ska göras i dag.';
  return `Ska göras senast ${date}, om ${n} ${n === 1 ? 'dag' : 'dagar'}.`;
}

/**
 * Det som ska hanteras nu: krav inom framförhållningen eller försenade,
 * återkommande krav utan datum och anmärkningar som inte åtgärdats.
 * Körs med bolagens radnivåsäkerhet, så bara tillåtna bolag kommer med.
 */
export async function activeAlerts(client: PoolClient, opts: { now?: string; propertyId?: string } = {}): Promise<ComplianceAlert[]> {
  const now = opts.now ?? today();
  const items = (
    await client.query(`${ITEM_SQL} and ($1::uuid is null or i.property_id = $1)`, [opts.propertyId ?? null])
  ).rows as ItemRow[];
  const out: ComplianceAlert[] = [];
  for (const r of items) {
    if (r.nextDue && r.nextDue <= addDays(now, r.leadDays)) {
      const overdue = r.nextDue < now;
      out.push({
        ...base(r),
        key: `due:${r.id}:${r.nextDue}`,
        kind: 'due',
        label: overdue ? 'Försenad' : 'Dags för kontroll',
        date: r.nextDue,
        overdue,
        severity: overdue || r.nextDue <= addDays(now, 14) ? 'high' : 'normal',
        message: dueMessage(r.nextDue, now),
        inspectionId: null,
      });
    } else if (!r.nextDue && (r.intervalMonths || !r.lastDone)) {
      out.push({
        ...base(r),
        key: `no_date:${r.id}`,
        kind: 'no_date',
        label: 'Datum saknas',
        date: now,
        overdue: false,
        severity: 'normal',
        message: r.lastDone ? 'Ange när nästa kontroll ska göras.' : 'Ange när kontrollen senast gjordes eller när den ska göras.',
        inspectionId: null,
      });
    }
  }
  const remarks = (
    await client.query(
      `select x.id as "inspectionId", x.result, x.performed_date::text as "performed", x.remedy_due::text as "remedyDue", r.*
       from (${ITEM_SQL}) r join compliance_inspection x on x.item_id = r.id
       where x.result <> 'approved' and x.remedied_at is null and x.voided_at is null and ($1::uuid is null or r."propertyId" = $1)`,
      [opts.propertyId ?? null],
    )
  ).rows as (ItemRow & { inspectionId: string; result: string; performed: string; remedyDue: string | null })[];
  for (const r of remarks) {
    const date = r.remedyDue ?? addDays(r.performed, 30);
    const overdue = date < now;
    out.push({
      ...base(r),
      key: `remark:${r.inspectionId}`,
      kind: 'remark',
      label: r.result === 'failed' ? 'Underkänd' : 'Anmärkning',
      date,
      overdue,
      severity: overdue || r.result === 'failed' ? 'high' : 'normal',
      message: `${r.result === 'failed' ? 'Underkänd' : 'Anmärkningar'} vid kontrollen ${r.performed}. ${overdue ? `Skulle vara åtgärdat ${date}.` : `Åtgärda senast ${date}.`}`,
      inspectionId: r.inspectionId,
    });
  }
  return out.sort((a, b) => a.date.localeCompare(b.date) || a.propertyName.localeCompare(b.propertyName, 'sv'));
}

/** Alla datum i ett spann, för kalendern. Återkommande krav visas även med beräknade framtida tillfällen. */
export async function calendarEvents(client: PoolClient, from: string, to: string): Promise<ComplianceAlert[]> {
  const now = today();
  const items = (await client.query(ITEM_SQL)).rows as ItemRow[];
  const out: ComplianceAlert[] = [];
  for (const r of items) {
    if (!r.nextDue) continue;
    let date = r.nextDue;
    let n = 0;
    while (date <= to && n < 500) {
      if (date >= from) {
        const overdue = n === 0 && date < now;
        out.push({
          ...base(r),
          key: `due:${r.id}:${date}`,
          kind: 'due',
          label: n === 0 ? (overdue ? 'Försenad' : 'Nästa kontroll') : 'Planerad kontroll',
          date,
          overdue,
          severity: overdue ? 'high' : 'normal',
          message: n === 0 ? dueMessage(date, now) : `Beräknat tillfälle, ${r.intervalMonths} månader efter föregående.`,
          inspectionId: null,
          projected: n > 0,
        });
      }
      if (!r.intervalMonths) break;
      n++;
      date = addMonths(r.nextDue, r.intervalMonths * n);
    }
  }
  for (const a of await activeAlerts(client, { now })) {
    if (a.kind === 'remark' && a.date >= from && a.date <= to) out.push(a);
  }
  return out.sort((a, b) => a.date.localeCompare(b.date) || a.propertyName.localeCompare(b.propertyName, 'sv'));
}

export function toIcs(items: ComplianceAlert[], baseUrl: string): string {
  const esc = (s: string) => s.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\n/g, '\\n');
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
  const fold = (line: string) => {
    const parts: string[] = [];
    let rest = line;
    while (Buffer.byteLength(rest) > 73) {
      let n = 73;
      while (Buffer.byteLength(rest.slice(0, n)) > 73) n--;
      parts.push(rest.slice(0, n));
      rest = ' ' + rest.slice(n);
    }
    parts.push(rest);
    return parts.join('\r\n');
  };
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Fastighetssystem//Myndighetskrav//SV', 'CALSCALE:GREGORIAN', 'X-WR-CALNAME:Myndighetskrav'];
  for (const i of items) {
    lines.push(
      'BEGIN:VEVENT',
      `UID:${i.key.replace(/[^a-z0-9:-]/gi, '')}@fastighetssystem`,
      `DTSTAMP:${stamp}`,
      `DTSTART;VALUE=DATE:${i.date.replace(/-/g, '')}`,
      `DTEND;VALUE=DATE:${addDays(i.date, 1).replace(/-/g, '')}`,
      fold(`SUMMARY:${esc(`${i.itemName}: ${i.propertyName}`)}`),
      fold(
        `DESCRIPTION:${esc(
          `${i.label}. ${i.message}\n${i.companyName}${i.responsibleName ? `\nAnsvarig: ${i.responsibleName}` : ''}${baseUrl ? `\n${baseUrl}/myndighetskrav/${i.itemId}` : ''}`,
        )}`,
      ),
      'END:VEVENT',
    );
  }
  lines.push('END:VCALENDAR');
  return lines.join('\r\n') + '\r\n';
}

// ---------------------------------------------------------------------
// E-postsammanfattning
// ---------------------------------------------------------------------

export interface Recipient {
  userId: string;
  name: string;
  email: string;
  companyIds: string[];
}

export async function recipients(client: PoolClient, companyIds: string[]): Promise<Recipient[]> {
  const { rows } = await client.query(
    `select u.id as "userId", u.name, u.email, array_agg(r.company_id) as "companyIds"
     from compliance_alert_recipient r
     join app_user u on u.id = r.user_id and u.active
     where r.company_id = any($1)
       and (u.is_group_admin or exists (select 1 from membership m where m.user_id = u.id and m.company_id = r.company_id
              and (m.valid_until is null or m.valid_until >= current_date)))
     group by u.id, u.name, u.email
     order by u.name`,
    [companyIds],
  );
  return rows;
}

function line(a: ComplianceAlert): string {
  return `  ${a.date}  ${a.label}: ${a.itemName}, ${a.propertyName}${a.buildingName ? ` (${a.buildingName})` : ''}\n` +
    `              ${a.message}${a.responsibleName ? ` Ansvarig: ${a.responsibleName}.` : ''}`;
}

export function digestText(items: ComplianceAlert[], now: string, baseUrl: string, multiCompany: boolean): string {
  const limit = addDays(now, 30);
  const groups: [string, ComplianceAlert[]][] = [
    ['Försenat', items.filter((i) => i.overdue)],
    ['Inom 30 dagar', items.filter((i) => !i.overdue && i.date <= limit)],
    ['Längre fram', items.filter((i) => !i.overdue && i.date > limit)],
  ];
  const out = ['Hej,', '', `Här är myndighetskraven och egenkontrollerna ${now}. ${items.length} ${items.length === 1 ? 'sak' : 'saker'} att hantera.`];
  for (const [title, list] of groups) {
    if (!list.length) continue;
    out.push('', `${title.toUpperCase()} (${list.length})`);
    const companies = multiCompany ? [...new Set(list.map((i) => i.companyName))] : [null];
    for (const c of companies) {
      if (c) out.push('', ` ${c}`);
      for (const a of list.filter((i) => !c || i.companyName === c)) out.push(line(a));
    }
  }
  out.push('');
  if (baseUrl) out.push(`Öppna myndighetskraven: ${baseUrl}/myndighetskrav`, '');
  out.push('Registrera utförda kontroller i systemet, så flyttas nästa datum fram och de kommer inte med i nästa sammanfattning.');
  out.push('', 'Det här meddelandet skickas automatiskt. Vilka som får det ändras under Myndighetskrav → Inställningar.');
  return out.join('\n');
}

export interface DigestResult {
  recipients: number;
  sent: number;
  test: number;
  items: number;
  note: string;
}

export async function sendDigest(client: PoolClient, companyIds: string[], onlyTo?: Recipient): Promise<DigestResult> {
  const now = stockholmNow();
  const all = (await activeAlerts(client, { now: now.date })).filter((a) => companyIds.includes(a.companyId));
  const list = onlyTo ? [onlyTo] : await recipients(client, companyIds);
  const baseUrl = process.env.PUBLIC_URL?.replace(/\/+$/, '') ?? '';
  const res: DigestResult = { recipients: list.length, sent: 0, test: 0, items: all.length, note: '' };
  for (const r of list) {
    const items = all.filter((a) => r.companyIds.includes(a.companyId));
    if (!items.length) continue;
    const late = items.filter((i) => i.overdue).length;
    const { status } = await deliverEmail(
      {
        fromName: 'TerraMetry',
        to: r.email,
        subject: `Myndighetskrav: ${items.length} att hantera${late ? `, ${late} försenade` : ''}`,
        text: digestText(items, now.date, baseUrl, new Set(items.map((i) => i.companyId)).size > 1),
        attachments: [],
      },
      `myndighetskrav-${now.date}-${r.userId.slice(0, 8)}`,
    );
    if (status === 'sent') res.sent++;
    else res.test++;
  }
  res.note = !list.length
    ? 'Inga mottagare är valda.'
    : !all.length
      ? 'Inget att skicka.'
      : `Skickat till ${res.sent + res.test} av ${list.length} mottagare` + (res.test ? ` (${res.test} i testläge)` : '') + '.';
  return res;
}

/** Bolag där sammanfattningen är på tur nu: påslagen, rätt veckodag, efter kl. 7 och inte skickad i dag. */
export async function runDueDigests(log: (m: string) => void = () => undefined, at = new Date()): Promise<number> {
  const now = stockholmNow(at);
  if (now.hour < 7) return 0;
  const { rows } = await getPool().query(
    `select s.company_id as "companyId", c.group_id as "groupId"
     from compliance_setting s join company c on c.id = s.company_id
     where s.digest_enabled and c.active
       and (s.digest_frequency = 'daily' or s.digest_weekday = $2)
       and (s.last_digest_at is null or (s.last_digest_at at time zone 'Europe/Stockholm')::date < $1::date)`,
    [now.date, now.weekday],
  );
  const byGroup = new Map<string, string[]>();
  for (const r of rows) byGroup.set(r.groupId, [...(byGroup.get(r.groupId) ?? []), r.companyId]);
  for (const [groupId, companyIds] of byGroup) {
    await withContext({ userId: '', groupId, companyIds }, async (_db, client) => {
      const res = await sendDigest(client, companyIds);
      await client.query(`update compliance_setting set last_digest_at = now(), last_digest_note = $2 where company_id = any($1)`, [companyIds, res.note]);
      log(`Myndighetskrav: ${res.note}`);
    });
  }
  return rows.length;
}

/** Skickar sammanfattningen. Kontrollen görs varje timme. Stängs av med COMPLIANCE_ALERTS_AUTO=off. */
@Injectable()
export class ComplianceAlertScheduler implements OnApplicationBootstrap, OnApplicationShutdown {
  private timer?: NodeJS.Timeout;
  private readonly log = new Logger('Myndighetskrav');

  onApplicationBootstrap() {
    if (process.env.COMPLIANCE_ALERTS_AUTO === 'off' || process.env.VITEST) return;
    setTimeout(() => void this.tick(), 90_000).unref();
    this.timer = setInterval(() => void this.tick(), 60 * 60 * 1000);
    this.timer.unref();
  }

  onApplicationShutdown() {
    if (this.timer) clearInterval(this.timer);
  }

  async tick(): Promise<void> {
    try {
      await runDueDigests((m) => this.log.log(m));
    } catch (e) {
      this.log.error(`Sammanfattningen kunde inte skickas: ${(e as Error).message}`);
    }
  }
}
