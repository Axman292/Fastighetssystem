import { createHash } from 'node:crypto';
import type { PoolClient } from 'pg';
import { addDays, addMonths, lastDayOfMonth } from '../contracts/contract-rules';
import { RESIDENTIAL_TYPES } from '../properties/property.schemas';
import {
  bankDayOnOrAfter,
  billingPeriod,
  lastBankDayBefore,
  monthLabel,
  monthsIn,
  MAX_RUN_MONTHS,
  monthStart,
  overlap,
  Period,
  periodAmount,
  periodLabel,
  previousPeriod,
  vatFor,
} from './billing-rules';
import { billToFor, insertLines, NewLine, recalcCreditNote, recalcInvoice, resolveChannel } from './invoice-store';

/** Hur långt bakåt retroaktiva ändringar räknas fram automatiskt. */
export const RETRO_MONTHS = 24;

export interface RunRow {
  id: string;
  companyId: string;
  periodMonth: string;
  /** Vald period (kvartal, halvår, år eller egen). Tomt = vanlig månadskörning enligt avtalens intervall. */
  periodFrom?: string | null;
  periodTo?: string | null;
  /** separate = en avi per månad, combined = en samlad faktura för hela perioden. */
  invoiceMode?: 'separate' | 'combined';
  invoiceDate: string;
  dueDate: string | null;
  /** Betalningsvillkor i dagar från fakturadatum. Tomt = enligt avtal och kund. */
  paymentTermsDays?: number | null;
  propertyIds: string[] | null;
  objectIds: string[] | null;
  customerIds?: string[] | null;
  excludedContractIds: string[];
}

type Severity = 'blocking' | 'warning' | 'info';
interface Issue {
  kind: string;
  severity: Severity;
  message: string;
  contractId?: string | null;
  objectId?: string | null;
  customerId?: string | null;
  invoiceKey?: string;
}

interface ContractRow {
  id: string;
  contractNr: number;
  type: string;
  status: string;
  customerId: string;
  customerKind: string;
  customerName: string;
  startDate: string;
  endDate: string | null;
  billingInterval: 'month' | 'quarter';
  billingInAdvance: boolean;
  paymentTermsDays: number | null;
}

interface LineRow {
  id: string;
  contractId: string;
  objectId: string | null;
  article: string;
  description: string;
  amountOre: number;
  vatRateBp: number;
  validFrom: string;
  validTo: string | null;
}

interface ObjRow {
  contractId: string;
  objectId: string;
  objectNr: string;
  type: string;
  active: boolean;
  propertyId: string;
  costCenterId: string | null;
  propertyName: string;
  soldDate: string | null;
  validFrom: string;
  validTo: string | null;
}

interface BilledRow {
  id: string;
  invoiceId: string;
  /** Raden på den ursprungliga avin som krediteras */
  creditsLineId: string | null;
  contractId: string;
  contractLineId: string;
  lineKind: string;
  rebill: boolean;
  periodFrom: string;
  periodTo: string;
  netOre: number;
  vatRateBp: number;
  article: string;
  description: string;
  objectId: string | null;
  invPeriodFrom: string | null;
  invPeriodTo: string | null;
}

/**
 * Bygger om underlaget för en körning: alla utkast och kontroller tas bort och
 * skapas på nytt ur avtalen. Utfärdade fakturor påverkas aldrig.
 */
export async function generateRun(client: PoolClient, run: RunRow): Promise<{ invoices: number; totalOre: number; fingerprint: string }> {
  await client.query(`select pg_advisory_xact_lock(hashtext('billing:' || $1))`, [run.companyId]);
  await client.query(`delete from invoice where billing_run_id = $1 and status = 'draft'`, [run.id]);
  await client.query(`delete from billing_run_issue where billing_run_id = $1`, [run.id]);

  const explicit: Period | null = run.periodFrom && run.periodTo ? { from: run.periodFrom, to: run.periodTo } : null;
  const combined = !!explicit && run.invoiceMode === 'combined';
  const monthFrom = explicit ? explicit.from : run.periodMonth;
  const monthTo = explicit ? explicit.to : lastDayOfMonth(monthFrom);
  const lookback = addMonths(monthFrom, -RETRO_MONTHS);
  // En samlad faktura kan omfatta upp till MAX_RUN_MONTHS månader. Raderna hämtas så långt bakåt att hela
  // fakturans period är med, annars ser de äldsta månaderna ut att aldrig ha debiterats.
  const billedFrom = addMonths(lookback, -MAX_RUN_MONTHS);
  const issues: Issue[] = [];

  const company = (
    await client.query('select bankgiro, plusgiro from company where id = $1', [run.companyId])
  ).rows[0];
  if (!company?.bankgiro && !company?.plusgiro) {
    issues.push({
      kind: 'no_bankgiro',
      severity: 'blocking',
      message: 'Bolaget saknar bankgiro och plusgiro. Lägg in det under Bolag innan avierna godkänns.',
    });
  }

  // Avtal i urvalet: aktiva eller uppsagda som har något objekt bland valda fastigheter och objekt.
  const scope = `
    exists (select 1 from contract_object x join rental_object o on o.id = x.object_id
            where x.contract_id = k.id
              and ($2::uuid[] is null or o.property_id = any($2))
              and ($3::uuid[] is null or o.id = any($3)))
    and ($7::uuid[] is null or k.customer_id = any($7))`;
  const contracts: ContractRow[] = (
    await client.query(
      `select k.id, k.contract_nr as "contractNr", k.type, k.status, k.customer_id as "customerId",
              c.kind as "customerKind", c.name as "customerName",
              k.start_date::text as "startDate", k.end_date::text as "endDate",
              k.billing_interval as "billingInterval", k.billing_in_advance as "billingInAdvance",
              k.payment_terms_days as "paymentTermsDays"
       from contract k join customer c on c.id = k.customer_id
       where k.company_id = $1 and k.status in ('active','terminated')
         and k.start_date <= $4 and (k.end_date is null or k.end_date >= $5)
         and not (k.id = any($6)) and ${scope}
       order by c.customer_nr, k.contract_nr`,
      [run.companyId, run.propertyIds, run.objectIds, addDays(monthTo, 92), lookback, run.excludedContractIds, run.customerIds ?? null],
    )
  ).rows;
  const ids = contracts.map((k) => k.id);
  // Raderna på avin sorteras i artikelregistrets ordning
  const articleOrder = new Map<string, number>(
    (await client.query(`select code, position from article where company_id = $1`, [run.companyId])).rows.map((r) => [r.code, r.position]),
  );
  const orderOf = (code: string) => articleOrder.get(code) ?? 9999;

  const lines: LineRow[] = (
    await client.query(
      `select id, contract_id as "contractId", object_id as "objectId", article, description, amount_ore::float as "amountOre",
              vat_rate_bp as "vatRateBp", valid_from::text as "validFrom", valid_to::text as "validTo"
       from contract_line where contract_id = any($1) order by valid_from, created_at`,
      [ids],
    )
  ).rows;
  const objects: ObjRow[] = (
    await client.query(
      `select x.contract_id as "contractId", x.object_id as "objectId", o.object_nr as "objectNr", o.type, o.active,
              o.property_id as "propertyId", p.cost_center_id as "costCenterId", p.name as "propertyName", p.sold_date::text as "soldDate",
              x.valid_from::text as "validFrom", x.valid_to::text as "validTo"
       from contract_object x join rental_object o on o.id = x.object_id join property p on p.id = o.property_id
       where x.contract_id = any($1) order by o.object_nr`,
      [ids],
    )
  ).rows;
  const vatRows: { objectId: string; vatLiable: boolean; validFrom: string; validTo: string | null }[] = (
    await client.query(
      `select object_id as "objectId", vat_liable as "vatLiable", valid_from::text as "validFrom", valid_to::text as "validTo"
       from rental_object_vat where object_id = any($1)`,
      [objects.map((o) => o.objectId)],
    )
  ).rows;
  // Det som redan är aviserat (utfärdat) för avtalen
  const billed: BilledRow[] = (
    await client.query(
      `select l.id, l.credits_line_id as "creditsLineId", l.invoice_id as "invoiceId", l.contract_id as "contractId", l.contract_line_id as "contractLineId",
              l.line_kind as "lineKind", l.rebill, l.period_from::text as "periodFrom", l.period_to::text as "periodTo",
              l.net_ore::float as "netOre", l.vat_rate_bp as "vatRateBp", l.article, l.description, l.object_id as "objectId",
              i.period_from::text as "invPeriodFrom", i.period_to::text as "invPeriodTo"
       from invoice_line l join invoice i on i.id = l.invoice_id
       where i.status = 'issued' and l.contract_id = any($1) and l.contract_line_id is not null
         and l.line_kind in ('regular','retroactive','credit')
         and l.period_to >= $2`,
      [ids, billedFrom],
    )
  ).rows;
  // Så mycket netto som är kvar på varje avi efter avdrag och krediteringar: tak för nya krediteringar
  const invoiceLeft = new Map<string, number>(
    (
      await client.query(
        `select i.id, (i.net_ore + coalesce((select sum(c.net_ore) from invoice c where c.credits_invoice_id = i.id and c.status = 'issued'), 0))::float as net
         from invoice i where i.id = any($1) and i.kind <> 'credit_note'`,
        [[...new Set(billed.map((b) => b.invoiceId))]],
      )
    ).rows.map((r) => [r.id, r.net]),
  );
  // Föregående avis nettobelopp per avtal, för kontroll av avvikande belopp
  const previous: { contractId: string; netOre: number; periodFrom: string; periodTo: string }[] = (
    await client.query(
      `select distinct on (i.contract_id) i.contract_id as "contractId", i.period_from::text as "periodFrom", i.period_to::text as "periodTo",
              (select coalesce(sum(l.net_ore), 0) from invoice_line l where l.invoice_id = i.id and l.line_kind = 'regular')::float as "netOre"
       from invoice i
       where i.status = 'issued' and i.kind = 'rent_notice' and i.contract_id = any($1) and i.period_from is not null
       order by i.contract_id, i.period_from desc`,
      [ids],
    )
  ).rows;
  const charges: { id: string; contractId: string; objectId: string | null; article: string; description: string; amountOre: number; vatRateBp: number; billFrom: string }[] = (
    await client.query(
      `select ch.id, ch.contract_id as "contractId", ch.object_id as "objectId", ch.article, ch.description,
              ch.amount_ore::float as "amountOre", ch.vat_rate_bp as "vatRateBp", ch.bill_from::text as "billFrom"
       from contract_charge ch
       where ch.contract_id = any($1) and ch.bill_from <= $2
         and not exists (select 1 from invoice_line l join invoice i on i.id = l.invoice_id
                         where l.contract_charge_id = ch.id and i.status = 'issued')
       order by ch.bill_from, ch.created_at`,
      [ids, monthTo],
    )
  ).rows;

  const byContract = <T extends { contractId: string }>(rows: T[]) => {
    const m = new Map<string, T[]>();
    for (const r of rows) m.set(r.contractId, [...(m.get(r.contractId) ?? []), r]);
    return m;
  };
  const linesBy = byContract(lines);
  const objectsBy = byContract(objects);
  const billedBy = byContract(billed);
  const chargesBy = byContract(charges);
  const prevBy = new Map(previous.map((p) => [p.contractId, p]));

  const vatBy = new Map<string, typeof vatRows>();
  for (const r of vatRows) {
    const list = vatBy.get(r.objectId);
    if (list) list.push(r);
    else vatBy.set(r.objectId, [r]);
  }
  const vatLiable = (objectId: string, p: Period): boolean | null => {
    const v = vatBy.get(objectId)?.find((r) => r.validFrom <= p.to && (!r.validTo || r.validTo >= p.from));
    return v ? v.vatLiable : null;
  };

  let invoiceCount = 0;
  let total = 0;
  const fp: string[] = [];

  for (const k of contracts) {
    const firstIssue = issues.length;
    // Perioderna som ska aviseras för avtalet. Vanlig månadskörning: avtalets egen period
    // (månad eller kvartal). Vald period (kvartal, halvår, år, egen): varje kalendermånad i perioden.
    const periods: Period[] = explicit ? monthsIn(explicit) : [billingPeriod(monthFrom, k.billingInterval, k.billingInAdvance)];
    const interval = explicit ? 'month' : k.billingInterval;
    const kLines = linesBy.get(k.id) ?? [];
    const kObjects = objectsBy.get(k.id) ?? [];
    const kAll = billedBy.get(k.id) ?? [];
    // Krediteringar räknas bara som ej debiterat när perioden ska aviseras på nytt
    const kBilled = kAll.filter((b) => b.lineKind !== 'credit' || b.rebill);
    const kWaived = kAll.filter((b) => b.lineKind === 'credit' && !b.rebill);
    const objOf = (id: string | null) => (id ? kObjects.find((o) => o.objectId === id) : undefined);
    const firstObj = kObjects[0];
    const base = { contractId: k.id, customerId: k.customerId };
    const label = `Avtal ${k.contractNr} (${k.customerName})`;
    const regularBilled = kBilled.filter((b) => b.lineKind === 'regular');
    const lastP = periods[periods.length - 1];
    const contractEnded = !!k.endDate && k.endDate < lastP.from;

    // 1. Ordinarie debitering, period för period
    const regular: { P: Period; lines: NewLine[] }[] = [];
    const alreadyBilled: Period[] = [];
    const withoutLines: Period[] = [];
    for (const P of periods) {
      if ((k.endDate && k.endDate < P.from) || k.startDate > P.to) continue;
      const active = kLines.filter((l) => overlap(l.validFrom, l.validTo, P));
      const overlapping = regularBilled.filter((b) => b.periodFrom <= P.to && b.periodTo >= P.from);
      const reg: NewLine[] = [];
      if (overlapping.length) {
        const exact = overlapping.every((b) => b.invPeriodFrom === P.from && b.invPeriodTo === P.to);
        // Vald period: månaden räknas som aviserad om varje hyresrad redan är debiterad för hela sin del av månaden,
        // även om det skedde på en kvartalsavi eller en samlad faktura.
        const coveredByEarlier =
          !!explicit &&
          active.every((l) => {
            const ov = overlap(l.validFrom, l.validTo, P)!;
            return overlapping.some((b) => b.contractLineId === l.id && b.periodFrom <= ov.from && b.periodTo >= ov.to);
          });
        if (!exact && !coveredByEarlier) {
          issues.push({
            ...base,
            kind: 'partially_billed',
            severity: 'warning',
            message: `${label}: perioden ${periodLabel(P)} är delvis aviserad tidigare (till exempel efter byte av aviseringsintervall). Kontrollera och fakturera resten manuellt.`,
          });
        } else if (explicit || k.billingInterval === 'month' || P.from >= monthFrom) {
          alreadyBilled.push(P);
        }
      } else if (!explicit && k.billingInterval === 'quarter' && monthFrom !== addMonths(P.from, k.billingInAdvance ? 0 : 3) && k.startDate < P.from) {
        // Kvartalsavtal aviseras i kvartalets första månad (efterskott: månaden efter kvartalet).
        // Har det inte gjorts då aviseras det inte automatiskt mitt i kvartalet, så att inget dubbeldebiteras vid byte från ett annat system.
        if (active.length) {
          issues.push({
            ...base,
            kind: 'missing_previous',
            severity: 'warning',
            message: `${label}: ${periodLabel(P)} har inte aviserats i systemet. Gör en körning för ${monthLabel(addMonths(P.from, k.billingInAdvance ? 0 : 3))} om kvartalet ska debiteras härifrån.`,
          });
        }
      } else if (!active.length) {
        withoutLines.push(P);
      } else {
        for (const l of active) {
          const ov = overlap(l.validFrom, l.validTo, P)!;
          const net = periodAmount(l.amountOre, l.validFrom, l.validTo, P);
          if (net === 0) continue;
          const o = objOf(l.objectId);
          const partial = ov.from !== P.from || ov.to !== P.to;
          // På en samlad faktura står månaden på varje rad, så att det syns vad varje belopp avser
          const description = partial ? `${l.description} ${ov.from} – ${ov.to}` : combined ? `${l.description} ${periodLabel(P)}` : l.description;
          reg.push({
            lineKind: 'regular',
            contractId: k.id,
            contractLineId: l.id,
            objectId: l.objectId,
            propertyId: o?.propertyId ?? firstObj?.propertyId ?? null,
            costCenterId: o?.costCenterId ?? firstObj?.costCenterId ?? null,
            article: l.article,
            description,
            periodFrom: ov.from,
            periodTo: ov.to,
            unitPriceOre: net,
            netOre: net,
            vatRateBp: l.vatRateBp,
            vatOre: vatFor(net, l.vatRateBp),
          });
          // Kontroll: objektet ska ingå i avtalet hela den aviserade tiden
          if (l.objectId) {
            if (!o) {
              issues.push({ ...base, objectId: l.objectId, kind: 'vacant_billed', severity: 'blocking', message: `${label}: raden "${l.description}" gäller ett objekt som inte ingår i avtalet.` });
            } else if (o.validFrom > ov.from || (o.validTo && o.validTo < ov.to)) {
              issues.push({ ...base, objectId: o.objectId, kind: 'vacant_billed', severity: 'blocking', message: `${label}: ${o.objectNr} ingår inte i avtalet hela perioden ${ov.from} – ${ov.to} men debiteras.` });
            } else if (!o.active) {
              issues.push({ ...base, objectId: o.objectId, kind: 'vacant_billed', severity: 'blocking', message: `${label}: ${o.objectNr} är inaktiverat men debiteras.` });
            }
          }
          // Kontroll: moms mot objektets momsstatus och avtalstyp
          if (o && l.vatRateBp > 0 && RESIDENTIAL_TYPES.has(o.type)) {
            issues.push({ ...base, objectId: o.objectId, kind: 'vat_mismatch', severity: 'blocking', message: `${label}: ${o.objectNr} är en bostad men raden "${l.description}" har moms.` });
          } else if (o && ['rent', 'parking', 'storage'].includes(l.article)) {
            const liable = vatLiable(o.objectId, ov);
            if (liable === false && l.vatRateBp > 0) {
              issues.push({ ...base, objectId: o.objectId, kind: 'vat_mismatch', severity: 'warning', message: `${label}: "${l.description}" har moms men ${o.objectNr} är inte momspliktigt.` });
            } else if (liable === true && l.vatRateBp === 0 && k.type !== 'residential') {
              issues.push({ ...base, objectId: o.objectId, kind: 'vat_mismatch', severity: 'warning', message: `${label}: ${o.objectNr} är momspliktigt men "${l.description}" saknar moms.` });
            }
          }
          if (l.vatRateBp > 0 && k.customerKind === 'person') {
            issues.push({ ...base, kind: 'vat_mismatch', severity: 'warning', message: `${label}: hyresgästen är en privatperson men "${l.description}" har moms. Frivillig skattskyldighet förutsätter en momsregistrerad hyresgäst.` });
          }
        }
      }
      if (reg.length) regular.push({ P, lines: reg });
    }
    // Såld fastighet: hyran efter försäljningsdagen tillhör köparen
    const lastDay = regular.flatMap((g) => g.lines.map((l) => l.periodTo ?? '')).sort().at(-1);
    const sold = kObjects.find((o) => o.soldDate && lastDay && o.soldDate <= lastDay);
    if (sold) {
      issues.push({ ...base, objectId: sold.objectId, kind: 'sold_property', severity: 'warning', message: `${label}: ${sold.propertyName} är såld ${sold.soldDate} men avtalet aviseras till ${lastDay}. Avsluta avtalet per försäljningsdagen om hyran ska gå till köparen.` });
    }
    // Samma kontroll nämns en gång per avtal, med alla berörda perioder
    const listed = (ps: Period[]) => ps.map((p) => periodLabel(p)).join(', ');
    if (alreadyBilled.length) {
      issues.push({ ...base, kind: 'already_billed', severity: 'info', message: `${label}: ${listed(alreadyBilled)} är redan ${alreadyBilled.length > 1 ? 'aviserade' : 'aviserad'} och tas inte med igen.` });
    }
    if (withoutLines.length) {
      issues.push({ ...base, kind: 'no_lines', severity: 'warning', message: `${label}: avtalet saknar hyresrader för ${listed(withoutLines)} och aviseras inte för ${withoutLines.length > 1 ? 'de månaderna' : 'perioden'}.` });
    }

    // Föregående period ska vara aviserad
    const P0 = periods[0];
    if (!contractEnded && k.startDate <= lastP.to) {
      const prev = previousPeriod(P0, interval);
      const hasHistory = regularBilled.length > 0;
      const prevActive = k.startDate <= prev.to && kLines.some((l) => overlap(l.validFrom, l.validTo, prev));
      if (prevActive && prev.from >= lookback) {
        const prevBilled = regularBilled.some((b) => b.periodFrom <= prev.to && b.periodTo >= prev.from);
        if (!prevBilled && hasHistory) {
          issues.push({ ...base, kind: 'missing_previous', severity: 'warning', message: `${label}: föregående period ${periodLabel(prev)} har inte aviserats. Gör en körning för ${monthLabel(prev.from)} om den ska debiteras.` });
        } else if (!prevBilled && !hasHistory && regular.length) {
          issues.push({ ...base, kind: 'first_billing', severity: 'info', message: `${label}: första aviseringen i systemet. Perioder före ${periodLabel(P0)} tas inte med automatiskt.` });
        }
      }
    }

    // 2. Retroaktiva justeringar för perioder som redan aviserats
    const extra: NewLine[] = [];
    const sources = new Map<string, BilledRow[]>();
    const billedPeriods: Period[] = [];
    for (const b of regularBilled) {
      if (b.invPeriodFrom && b.invPeriodTo && b.invPeriodTo >= lookback) billedPeriods.push({ from: b.invPeriodFrom, to: b.invPeriodTo });
    }
    for (const Q of mergeOverlapping(billedPeriods)) {
      if (Q.from < billedFrom) continue;
      const within = kBilled.filter((b) => b.periodFrom >= Q.from && b.periodTo <= Q.to);
      const lineIds = new Set([...kLines.filter((l) => overlap(l.validFrom, l.validTo, Q)).map((l) => l.id), ...within.map((b) => b.contractLineId)]);
      for (const lineId of lineIds) {
        const l = kLines.find((x) => x.id === lineId);
        const expected = l ? periodAmount(l.amountOre, l.validFrom, l.validTo, Q) : 0;
        const done = within.filter((b) => b.contractLineId === lineId).reduce((s, b) => s + b.netOre, 0);
        const diff = expected - done;
        if (diff === 0) continue;
        const ref = within.find((b) => b.contractLineId === lineId);
        if (kWaived.some((b) => b.contractLineId === lineId && b.periodFrom <= Q.to && b.periodTo >= Q.from)) {
          issues.push({
            ...base,
            kind: 'credited_period',
            severity: 'warning',
            message: `${label}: ${periodLabel(Q)} har krediterats tidigare och justeras nu igen (${fmtKr(diff)} för "${l?.description ?? ref?.description}"). Kontrollera att hyresgästen inte krediteras två gånger.`,
          });
        }
        const ov = (l && overlap(l.validFrom, l.validTo, Q)) ?? Q;
        // Vid avdrag: raderna som debiterades, senaste perioden först. Behövs om beloppet blir en kreditfaktura.
        if (diff < 0) {
          sources.set(
            `${lineId}:${ov.from}`,
            within.filter((b) => b.contractLineId === lineId && b.netOre > 0 && !b.creditsLineId).sort((a, b) => b.periodFrom.localeCompare(a.periodFrom)),
          );
        }
        const vatRate = l?.vatRateBp ?? ref?.vatRateBp ?? 0;
        const objectId = l?.objectId ?? ref?.objectId ?? null;
        const o = objOf(objectId);
        extra.push({
          lineKind: 'retroactive',
          contractId: k.id,
          contractLineId: lineId,
          objectId,
          propertyId: o?.propertyId ?? firstObj?.propertyId ?? null,
          costCenterId: o?.costCenterId ?? firstObj?.costCenterId ?? null,
          article: l?.article ?? ref?.article ?? 'other',
          description: `Justering ${periodLabel(Q)}: ${l?.description ?? ref?.description ?? 'borttagen rad'}`,
          periodFrom: ov.from,
          periodTo: ov.to,
          unitPriceOre: diff,
          netOre: diff,
          vatRateBp: vatRate,
          vatOre: vatFor(diff, vatRate),
        });
      }
    }

    // 3. Extra debiteringar
    for (const ch of chargesBy.get(k.id) ?? []) {
      const o = objOf(ch.objectId);
      extra.push({
        lineKind: 'charge',
        contractId: k.id,
        contractChargeId: ch.id,
        objectId: ch.objectId,
        propertyId: o?.propertyId ?? firstObj?.propertyId ?? null,
        costCenterId: o?.costCenterId ?? firstObj?.costCenterId ?? null,
        article: ch.article,
        description: ch.description,
        unitPriceOre: ch.amountOre,
        netOre: ch.amountOre,
        vatRateBp: ch.vatRateBp,
        vatOre: vatFor(ch.amountOre, ch.vatRateBp),
      });
    }

    // Avierna för avtalet. Justeringar och extra debiteringar följer med den första.
    let groups: { P: Period | null; lines: NewLine[]; creditsId?: string }[];
    if (combined && regular.length) {
      groups = [{ P: { from: regular[0].P.from, to: regular[regular.length - 1].P.to }, lines: regular.flatMap((g) => g.lines) }];
    } else {
      groups = regular.map((g) => ({ P: g.P, lines: [...g.lines] }));
    }
    if (extra.length) {
      if (groups.length) groups[0].lines.push(...extra);
      else groups.push({ P: null, lines: extra });
    }
    if (!groups.length) continue;
    // Kvartalsavtal: justeringar och tillägg väntar till nästa kvartalsavi, så länge avtalet löper
    if (!explicit && !regular.length && !contractEnded && k.billingInterval === 'quarter') {
      issues.push({ ...base, kind: 'postponed', severity: 'info', message: `${label}: justeringar och extra debiteringar följer med nästa kvartalsavi.` });
      continue;
    }

    // Negativt belopp (till exempel en utflyttning efter betald period) blir kreditfakturor, en per avi som
    // krediteras, så att ingen avi krediteras med mer än den är på. Det som ska debiteras får en egen avi.
    const charged = kBilled.filter((b) => b.lineKind !== 'credit').sort((a, b) => b.periodFrom.localeCompare(a.periodFrom));
    if (charged.length) {
      groups = groups.flatMap((g) => {
        if (g.lines.reduce((s, l) => s + l.netOre + l.vatOre, 0) >= 0) return [g];
        const positive = g.lines.filter((l) => l.netOre > 0);
        const credits = splitCredits(g.lines.filter((l) => l.netOre < 0), sources, kAll, invoiceLeft, charged[0].invoiceId);
        return [...(positive.length ? [{ P: g.P, lines: positive }] : []), ...credits.map((c) => ({ P: null, ...c }))];
      });
    }

    for (const group of groups) {
      const out = group.lines;
      const P = group.P ?? P0;
      const hasRegular = out.some((l) => l.lineKind === 'regular');
      const kindOrder = (x: NewLine) => ['regular', 'charge', 'retroactive'].indexOf(x.lineKind);
      out.sort((a, b) => {
        if (kindOrder(a) !== kindOrder(b)) return kindOrder(a) - kindOrder(b);
        if (explicit && a.lineKind === 'regular') {
          const ma = monthStart(a.periodFrom!);
          const mb = monthStart(b.periodFrom!);
          if (ma !== mb) return ma.localeCompare(mb);
        }
        const oa = objOf(a.objectId ?? null)?.objectNr ?? '';
        const ob = objOf(b.objectId ?? null)?.objectNr ?? '';
        if (oa !== ob) return oa.localeCompare(ob, 'sv');
        return orderOf(a.article) - orderOf(b.article);
      });

      const net = out.reduce((s, l) => s + l.netOre, 0);
      const vat = out.reduce((s, l) => s + l.vatOre, 0);
      if (net + vat === 0) {
        issues.push({ ...base, kind: 'zero_total', severity: 'info', message: `${label}: avin ${hasRegular ? `för ${periodLabel(P)} ` : ''}blir 0 kr och skapas inte.` });
        continue;
      }

      const creditsId = group.creditsId ?? null;
      const kind = creditsId ? 'credit_note' : 'rent_notice';
      if (creditsId) issues.push({ ...base, kind: 'credit_note', severity: 'info', message: `${label}: beloppet blir negativt och skapas som en kreditfaktura.` });

      // Förfallodag. Vid separata månadsavier förfaller varje följande avi en månad senare.
      const offset = explicit && !combined && group.P ? monthsBetween(P0.from, group.P.from) : 0;
      const { billTo, deliveryMethod, termsDays } = await billToFor(client, k.customerId);
      let due: string;
      if (kind === 'credit_note') due = run.invoiceDate;
      else if (run.dueDate) due = offset ? bankDayOnOrAfter(addMonths(run.dueDate, offset)) : run.dueDate;
      else if (run.paymentTermsDays != null) due = bankDayOnOrAfter(addMonths(addDays(run.invoiceDate, run.paymentTermsDays), offset));
      else if (k.paymentTermsDays !== null) due = bankDayOnOrAfter(addMonths(addDays(run.invoiceDate, k.paymentTermsDays), offset));
      else if (k.billingInAdvance && hasRegular) due = lastBankDayBefore(P.from);
      else due = bankDayOnOrAfter(addMonths(addDays(run.invoiceDate, termsDays), offset));
      if (due < run.invoiceDate) {
        due = bankDayOnOrAfter(addDays(run.invoiceDate, 10));
        issues.push({ ...base, kind: 'late', severity: 'info', message: `${label}: ${hasRegular ? periodLabel(P) : 'perioden'} har redan börjat. Förfallodagen sätts till ${due}.` });
      }

      const inv = (
        await client.query(
          `insert into invoice (company_id, kind, customer_id, contract_id, billing_run_id, invoice_date, due_date,
                                period_from, period_to, bill_to, delivery_method, credits_invoice_id, credit_reason)
           values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13) returning id`,
          [
            run.companyId,
            kind,
            k.customerId,
            k.id,
            run.id,
            run.invoiceDate,
            due,
            hasRegular ? P.from : null,
            hasRegular ? P.to : null,
            JSON.stringify(billTo),
            deliveryMethod,
            creditsId,
            creditsId ? 'Justering av tidigare aviserad hyra' : null,
          ],
        )
      ).rows[0];
      await insertLines(client, run.companyId, inv.id, out);
      const sums = creditsId ? await recalcCreditNote(client, inv.id, creditsId) : await recalcInvoice(client, inv.id);
      invoiceCount += 1;
      total += sums.totalOre;
      fp.push(`${k.id}:${creditsId ?? group.P?.from ?? ''}:${out.map((l) => `${l.contractLineId ?? l.contractChargeId}/${l.periodFrom}/${l.netOre}/${l.vatOre}`).join(',')}:${due}`);

      // Kontroller på hela avin
      for (let n = firstIssue; n < issues.length; n++) issues[n].invoiceKey ??= inv.id;
      if (sums.totalOre < 0 && kind !== 'credit_note') {
        issues.push({ ...base, invoiceKey: inv.id, kind: 'negative_total', severity: 'blocking', message: `${label}: avin blir negativ (${(sums.totalOre / 100).toLocaleString('sv-SE')} kr). Gör en kreditfaktura i stället, eller ta bort avtalet ur körningen.` });
      }
      const prev = prevBy.get(k.id);
      const regularNet = out.filter((l) => l.lineKind === 'regular').reduce((s, l) => s + l.netOre, 0);
      if (prev && hasRegular && prev.netOre > 0) {
        const sameLength = monthCount(prev) === monthCount(P);
        const diff = regularNet - prev.netOre;
        if (sameLength && Math.abs(diff) > 10_000 && Math.abs(diff) / prev.netOre > 0.1) {
          issues.push({
            ...base,
            invoiceKey: inv.id,
            kind: 'deviating_amount',
            severity: 'warning',
            message: `${label}: hyran för ${periodLabel(P)} är ${fmtKr(regularNet)}, ${diff > 0 ? 'högre' : 'lägre'} än förra avin (${fmtKr(prev.netOre)} för ${periodLabel({ from: prev.periodFrom, to: prev.periodTo })}).`,
          });
        }
      }
      // Adresskontrollen behövs bara en gång per avtal
      if (group !== groups[0]) continue;
      const ch = resolveChannel(deliveryMethod, billTo);
      if (ch.channel === 'post' && (!billTo.addressLine || !billTo.postalCode || !billTo.city)) {
        issues.push({ ...base, invoiceKey: inv.id, kind: 'missing_address', severity: 'blocking', message: `${label}: avin ska skickas med brev men hyresgästen saknar fullständig adress.` });
      } else if (deliveryMethod === 'email' && ch.channel !== 'email') {
        issues.push({ ...base, invoiceKey: inv.id, kind: 'missing_email', severity: 'warning', message: `${label}: hyresgästen saknar e-post. Avin skickas med brev.` });
      } else if (deliveryMethod === 'e_invoice' && ch.channel !== 'e_invoice') {
        issues.push({ ...base, invoiceKey: inv.id, kind: 'missing_peppol', severity: 'warning', message: `${label}: hyresgästen saknar Peppol-id. Avin skickas med ${ch.channel === 'email' ? 'e-post' : 'brev'}.` });
      }
    }
  }

  // Objekt som används men vars avtal fortfarande är utkast
  const drafts = (
    await client.query(
      `select k.id, k.contract_nr as "contractNr", k.customer_id as "customerId", c.name as "customerName", k.start_date::text as "startDate",
              string_agg(o.object_nr, ', ' order by o.object_nr) as objects
       from contract k join customer c on c.id = k.customer_id
       join contract_object x on x.contract_id = k.id join rental_object o on o.id = x.object_id
       where k.company_id = $1 and k.status = 'draft' and k.start_date <= $4 and $5::int = 1 and $6::int = 1 and ${scope}
       group by k.id, c.name`,
      [run.companyId, run.propertyIds, run.objectIds, monthTo, 1, 1, run.customerIds ?? null],
    )
  ).rows;
  for (const d of drafts) {
    issues.push({
      contractId: d.id,
      customerId: d.customerId,
      kind: 'draft_contract',
      severity: 'warning',
      message: `Avtal ${d.contractNr} (${d.customerName}) för ${d.objects} började ${d.startDate} men är fortfarande ett utkast och aviseras inte. Aktivera avtalet om hyresgästen har flyttat in.`,
    });
  }

  if (issues.length) {
    await client.query(
      `insert into billing_run_issue (company_id, billing_run_id, kind, severity, contract_id, object_id, customer_id, invoice_id, message)
       select $1, $2, x.kind, x.severity, x."contractId", x."objectId", x."customerId", x."invoiceKey", x.message
       from jsonb_to_recordset($3::jsonb) as x(kind text, severity text, "contractId" uuid, "objectId" uuid, "customerId" uuid, "invoiceKey" uuid, message text)`,
      [run.companyId, run.id, JSON.stringify(issues)],
    );
  }

  const fingerprint = createHash('sha256').update(fp.sort().join('\n')).digest('hex');
  await client.query('update billing_run set generated_at = now(), fingerprint = $2 where id = $1', [run.id, fingerprint]);
  return { invoices: invoiceCount, totalOre: total, fingerprint };
}

/**
 * Delar upp avdrag på de avier som debiterade beloppet. Varken en rad eller en avi krediteras med mer än
 * det som är kvar på den: har en avi redan fått ett avdrag för en annan månad hamnar resten på den avi där
 * beloppet finns kvar. Det som inte får plats någonstans (perioden är redan krediterad för hand) läggs på
 * den senaste avin, med en varning i körningen.
 */
function splitCredits(
  lines: NewLine[],
  sources: Map<string, BilledRow[]>,
  billed: BilledRow[],
  invoiceLeft: Map<string, number>,
  fallback: string,
): { creditsId: string; lines: NewLine[] }[] {
  const lineLeft = new Map<string, number>();
  const remaining = (b: BilledRow) =>
    lineLeft.get(b.id) ?? b.netOre + billed.filter((x) => x.creditsLineId === b.id).reduce((s, x) => s + x.netOre, 0);
  const byInvoice = new Map<string, NewLine[]>();
  const add = (invoiceId: string, l: NewLine) => byInvoice.set(invoiceId, [...(byInvoice.get(invoiceId) ?? []), l]);
  const originals = billed.filter((b) => b.netOre > 0 && !b.creditsLineId).sort((a, b) => b.periodFrom.localeCompare(a.periodFrom));
  for (const l of lines) {
    let net = -l.netOre;
    let vat = -l.vatOre;
    const own = sources.get(`${l.contractLineId}:${l.periodFrom}`) ?? [];
    const rest = originals.filter((b) => !own.includes(b) && b.vatRateBp === l.vatRateBp);
    for (const b of [...own, ...rest.filter((b) => b.contractLineId === l.contractLineId), ...rest.filter((b) => b.contractLineId !== l.contractLineId)]) {
      const take = Math.min(net, remaining(b), invoiceLeft.get(b.invoiceId) ?? 0);
      if (take <= 0) continue;
      lineLeft.set(b.id, remaining(b) - take);
      invoiceLeft.set(b.invoiceId, invoiceLeft.get(b.invoiceId)! - take);
      const takeVat = take === net ? vat : vatFor(take, l.vatRateBp);
      // Raden behåller perioden som justeras, så att nästa körning ser att den är justerad
      const period = own.includes(b) ? { periodFrom: b.periodFrom, periodTo: b.periodTo } : {};
      add(b.invoiceId, { ...l, ...period, unitPriceOre: -take, netOre: -take, vatOre: -takeVat, creditsLineId: b.id });
      net -= take;
      vat -= takeVat;
    }
    if (net > 0) add(fallback, { ...l, unitPriceOre: -net, netOre: -net, vatOre: -vat });
  }
  return [...byInvoice].map(([creditsId, out]) => ({ creditsId, lines: out }));
}

/**
 * Slår ihop perioder som överlappar varandra, till exempel februari som ligger inuti en samlad
 * faktura för januari–mars. Annars räknas en ändring i februari en gång per faktura.
 */
export function mergeOverlapping(periods: Period[]): Period[] {
  const out: Period[] = [];
  for (const p of [...periods].sort((a, b) => a.from.localeCompare(b.from) || a.to.localeCompare(b.to))) {
    const last = out[out.length - 1];
    if (last && p.from <= last.to) {
      if (p.to > last.to) last.to = p.to;
    } else out.push({ ...p });
  }
  return out;
}

function monthsBetween(a: string, b: string): number {
  const [y1, m1] = a.split('-').map(Number);
  const [y2, m2] = b.split('-').map(Number);
  return (y2 - y1) * 12 + (m2 - m1);
}

function monthCount(p: { from?: string; to?: string; periodFrom?: string; periodTo?: string }): number {
  const from = p.from ?? p.periodFrom!;
  const to = p.to ?? p.periodTo!;
  const [y1, m1] = from.split('-').map(Number);
  const [y2, m2] = to.split('-').map(Number);
  return (y2 - y1) * 12 + (m2 - m1) + 1;
}

function fmtKr(ore: number): string {
  return `${Math.round(ore / 100).toLocaleString('sv-SE')} kr`;
}
