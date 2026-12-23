import { BadRequestException, ConflictException } from '@nestjs/common';
import type { PoolClient } from 'pg';

/** Kvar att betala på en utfärdad faktura (ej kreditfaktura). */
export async function invoiceBalance(client: PoolClient, invoiceId: string): Promise<{ balance: number; customerId: string; kind: string; status: string }> {
  const { rows } = await client.query(
    `select b.balance_ore::float as balance, i.customer_id as "customerId", i.kind, i.status
     from invoice i join invoice_balance b on b.invoice_id = i.id where i.id = $1`,
    [invoiceId],
  );
  if (!rows[0]) throw new BadRequestException('Fakturan finns inte i valt bolag');
  return rows[0];
}

export async function unallocated(client: PoolClient, paymentId: string): Promise<{ unallocated: number; customerId: string }> {
  const { rows } = await client.query(
    `select unallocated_ore::float as unallocated, customer_id as "customerId" from payment_balance where payment_id = $1`,
    [paymentId],
  );
  if (!rows[0]) throw new BadRequestException('Betalningen finns inte i valt bolag');
  return rows[0];
}

/**
 * Låser kundens reskontra till transaktionens slut. Allt som ändrar fakturors saldo
 * (betalning, fördelning, kreditering) tar låset först, så att två samtidiga anrop
 * inte räknar från samma saldo och fakturan blir överbetald eller överkrediterad.
 */
export async function lockCustomerLedger(client: PoolClient, customerId: string): Promise<void> {
  await client.query(`select pg_advisory_xact_lock(hashtext('ledger:' || $1))`, [customerId]);
}

/** Låser reskontran för kunden som fakturan tillhör. */
export async function lockInvoiceLedger(client: PoolClient, invoiceId: string): Promise<void> {
  const { rows } = await client.query('select customer_id from invoice where id = $1', [invoiceId]);
  if (rows[0]) await lockCustomerLedger(client, rows[0].customer_id);
}

/**
 * Stoppar ett dubbelklick eller ett anrop som skickas om: exakt samma betalning (belopp, dag och referens) på samma kund inom
 * några sekunder. Två riktiga lika stora betalningar samma dag går att registrera efter en kort väntan.
 */
export async function rejectDoubleClick(client: PoolClient, customerId: string, amountOre: number, date: string, reference: string | null): Promise<void> {
  await lockCustomerLedger(client, customerId);
  const { rowCount } = await client.query(
    `select 1 from payment where customer_id = $1 and amount_ore = $2 and payment_date = $3 and bank_transaction_id is null and reference is not distinct from $4
       and created_at > clock_timestamp() - interval '5 seconds' limit 1`,
    [customerId, amountOre, date, reference],
  );
  if (rowCount) {
    throw new ConflictException('Exakt samma betalning registrerades nyss. Är det verkligen två betalningar, vänta några sekunder och registrera den igen.');
  }
}

async function allocate(client: PoolClient, companyId: string, paymentId: string, invoiceId: string, amount: number) {
  if (amount <= 0) return;
  await client.query(`insert into payment_allocation (company_id, payment_id, invoice_id, amount_ore) values ($1, $2, $3, $4)`, [
    companyId,
    paymentId,
    invoiceId,
    amount,
  ]);
}

/**
 * Efter en kreditering: har fakturan fått negativt saldo (kunden hade redan betalat mer än
 * det som nu är kvar att betala) frigörs överskottet från fakturan. Det blir ej fördelat på
 * betalningen, alltså ett tillgodo på kunden som kan fördelas på nästa avi eller betalas
 * tillbaka. Senaste fördelningen frigörs först. Anroparen har låst kundens reskontra.
 */
export async function releaseOverpayment(client: PoolClient, companyId: string, invoiceId: string, creditId: string): Promise<number> {
  const { balance } = await invoiceBalance(client, invoiceId);
  let excess = -balance;
  if (excess <= 0) return 0;
  const { rows } = await client.query(
    `select a.payment_id as "paymentId", sum(a.amount_ore)::float as net, max(a.created_at) as last
     from payment_allocation a where a.invoice_id = $1
     group by a.payment_id having sum(a.amount_ore) > 0 order by last desc`,
    [invoiceId],
  );
  for (const r of rows as { paymentId: string; net: number }[]) {
    if (excess <= 0) break;
    const take = Math.min(excess, r.net);
    await client.query(
      `insert into payment_allocation (company_id, payment_id, invoice_id, amount_ore, released_by_credit_id) values ($1, $2, $3, $4, $5)`,
      [companyId, r.paymentId, invoiceId, -take, creditId],
    );
    excess -= take;
  }
  return -balance - excess;
}

/** Öppna fakturor för kunden, äldst förfallodag först. */
async function openInvoices(client: PoolClient, customerId: string, except: string[] = []): Promise<{ id: string; balance: number }[]> {
  const { rows } = await client.query(
    `select i.id, b.balance_ore::float as balance
     from invoice i join invoice_balance b on b.invoice_id = i.id
     where i.customer_id = $1 and i.status = 'issued' and i.kind <> 'credit_note' and b.balance_ore > 0 and not (i.id = any($2::uuid[]))
     order by i.due_date, i.invoice_nr`,
    [customerId, except],
  );
  return rows;
}

/** Påminnelseavgifter som hör till fakturan och ännu inte är betalda. */
async function openFeeInvoices(client: PoolClient, invoiceId: string): Promise<{ id: string; balance: number }[]> {
  const { rows } = await client.query(
    `select f.id, b.balance_ore::float as balance
     from reminder r join invoice f on f.id = r.fee_invoice_id join invoice_balance b on b.invoice_id = f.id
     where r.invoice_id = $1 and b.balance_ore > 0 order by r.level`,
    [invoiceId],
  );
  return rows;
}

/** Övriga öppna fakturor i samma aktiva avbetalningsplan som fakturan, äldst först. */
export async function openPlanInvoices(client: PoolClient, invoiceId: string): Promise<{ id: string; balance: number }[]> {
  const { rows } = await client.query(
    `select i.id, b.balance_ore::float as balance
     from payment_plan_invoice me
     join payment_plan pp on pp.id = me.plan_id and pp.status = 'active'
     join payment_plan_invoice pi on pi.plan_id = me.plan_id and pi.active and pi.invoice_id <> me.invoice_id
     join invoice i on i.id = pi.invoice_id join invoice_balance b on b.invoice_id = i.id
     where me.invoice_id = $1 and me.active and b.balance_ore > 0
     order by i.due_date, i.invoice_nr`,
    [invoiceId],
  );
  return rows;
}

/**
 * Fördelar en betalning.
 *  * Med faktura: först fakturan, sedan dess påminnelseavgifter. Överskott ligger kvar ej fördelat.
 *  * Utan faktura: kundens öppna fakturor, äldst först.
 * Returnerar fördelningen per faktura.
 */
export async function allocatePayment(
  client: PoolClient,
  companyId: string,
  paymentId: string,
  opts: { invoiceId?: string | null; amount?: number | null } = {},
): Promise<{ invoiceId: string; amountOre: number }[]> {
  await lockCustomerLedger(client, (await unallocated(client, paymentId)).customerId);
  // Läses om efter låset, så att saldon från samtidiga anrop är med
  const p = await unallocated(client, paymentId);
  let left = Math.min(p.unallocated, opts.amount ?? Number.POSITIVE_INFINITY);
  if (left <= 0) throw new ConflictException('Betalningen är redan helt fördelad');
  const out: { invoiceId: string; amountOre: number }[] = [];
  const take = async (invoiceId: string, balance: number) => {
    const a = Math.min(left, balance);
    if (a <= 0) return;
    await allocate(client, companyId, paymentId, invoiceId, a);
    out.push({ invoiceId, amountOre: a });
    left -= a;
  };
  if (opts.invoiceId) {
    const inv = await invoiceBalance(client, opts.invoiceId);
    if (inv.customerId !== p.customerId) throw new BadRequestException('Fakturan tillhör en annan kund');
    if (inv.status !== 'issued' || inv.kind === 'credit_note') throw new BadRequestException('Betalningar fördelas på utfärdade fakturor');
    if (inv.balance <= 0 && opts.amount) throw new ConflictException('Fakturan är redan betald');
    await take(opts.invoiceId, inv.balance);
    if (opts.amount == null) {
      for (const f of await openFeeInvoices(client, opts.invoiceId)) if (left > 0) await take(f.id, f.balance);
      // Avbetalningsplan: resten går till planens övriga fakturor, äldst först
      for (const pi of await openPlanInvoices(client, opts.invoiceId)) if (left > 0) await take(pi.id, pi.balance);
    }
  } else {
    for (const inv of await openInvoices(client, p.customerId)) if (left > 0) await take(inv.id, inv.balance);
  }
  return out;
}

export interface MatchResult {
  /** matched bokförs med filen. unmatched med kund ifylld är ett förslag som ska bekräftas. */
  status: 'matched' | 'unmatched';
  rule: 'ocr' | 'invoice_nr' | 'name_amount' | null;
  customerId: string | null;
  invoiceId: string | null;
  note: string | null;
}

/** Ord i ett namn utan versaler och accenter, för att jämföra inbetalarens namn med kundens. */
function nameWords(name: string | null | undefined): Set<string> {
  return new Set(
    (name ?? '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((w) => w.length >= 3 && !['och', 'ab', 'hb', 'kb'].includes(w)),
  );
}

export function namesMatch(a: string | null | undefined, b: string | null | undefined): boolean {
  const wa = nameWords(a);
  return [...nameWords(b)].some((w) => wa.has(w));
}

/**
 * Strängare jämförelse för automatisk bokning: alla ord i kundens namn finns hos
 * inbetalaren, eller inbetalaren har minst två ord och alla finns i kundens namn.
 * "Anna Andersson" och "ANDERSSON ANNA" stämmer, "Erik Andersson" gör det inte.
 */
export function namesMatchStrict(payer: string | null | undefined, customer: string | null | undefined): boolean {
  const wp = nameWords(payer);
  const wc = nameWords(customer);
  if (!wp.size || !wc.size) return false;
  if ([...wc].every((w) => wp.has(w))) return true;
  return wp.size >= 2 && [...wp].every((w) => wc.has(w));
}

/**
 * Hittar fakturan för en inbetalning:
 *  1. OCR-nummer (bokförs direkt),
 *  2. fakturanummer i referensen när inbetalarens namn stämmer med kunden (bokförs direkt),
 *  3. annars ett förslag: kund vars namn stämmer med inbetalaren och som har en obetald
 *     faktura på exakt beloppet. Förslag bokförs först när någon bekräftat dem.
 */
export async function matchPayment(
  client: PoolClient,
  companyId: string,
  reference: string | null,
  payerName?: string | null,
  amountOre?: number,
): Promise<MatchResult> {
  const none: MatchResult = { status: 'unmatched', rule: null, customerId: null, invoiceId: null, note: null };
  const ref = (reference ?? '').replace(/\s/g, '');
  let note = ref ? `Ingen faktura med OCR eller fakturanummer ${ref}.` : 'Betalningen saknar OCR-nummer.';
  if (ref) {
    const byOcr = await client.query(
      `select id, customer_id, kind from invoice where company_id = $1 and status = 'issued' and ocr = $2`,
      [companyId, ref.replace(/^0+/, '')],
    );
    if (byOcr.rows[0]) return { status: 'matched', rule: 'ocr', customerId: byOcr.rows[0].customer_id, invoiceId: byOcr.rows[0].id, note: null };
    const nr = ref.match(/\d{3,12}/)?.[0];
    if (nr) {
      const byNr = await client.query(
        `select i.id, i.customer_id, c.name from invoice i join customer c on c.id = i.customer_id
         where i.company_id = $1 and i.status = 'issued' and i.kind <> 'credit_note' and i.invoice_nr = $2`,
        [companyId, Number(nr)],
      );
      // Ett tal i en fritext kan vara t.ex. ett lägenhetsnummer. Matcha bara om inbetalaren heter som kunden,
      // både för- och efternamn. Stämmer bara en del av namnet blir det ett förslag som ska bekräftas.
      if (byNr.rows[0] && namesMatchStrict(payerName, byNr.rows[0].name)) {
        return {
          status: 'matched',
          rule: 'invoice_nr',
          customerId: byNr.rows[0].customer_id,
          invoiceId: byNr.rows[0].id,
          note: `Matchad på fakturanummer ${nr} och inbetalarens namn eftersom OCR saknas. Kontrollera.`,
        };
      }
      if (byNr.rows[0] && namesMatch(payerName, byNr.rows[0].name)) {
        return {
          ...none,
          rule: 'invoice_nr',
          customerId: byNr.rows[0].customer_id,
          invoiceId: byNr.rows[0].id,
          note: `Referensen innehåller fakturanummer ${nr} för ${byNr.rows[0].name}, men bara en del av namnet stämmer med inbetalaren. Bekräfta förslaget.`,
        };
      }
      if (byNr.rows[0]) note = `Referensen innehåller ${nr}, som är fakturanummer för ${byNr.rows[0].name}, men inbetalaren heter något annat.`;
    }
  }
  if (!payerName) return { ...none, note: `${note} Välj kund.` };

  // Förslag på namn och belopp bland kundens obetalda fakturor
  const { rows } = await client.query(
    `select i.id, i.customer_id, i.invoice_nr::float as nr, c.name, b.balance_ore::float as balance
     from invoice i join customer c on c.id = i.customer_id join invoice_balance b on b.invoice_id = i.id
     where i.company_id = $1 and i.status = 'issued' and i.kind <> 'credit_note' and b.balance_ore > 0
     order by i.due_date, i.invoice_nr`,
    [companyId],
  );
  const named = rows.filter((r) => namesMatch(payerName, r.name));
  const customers = new Set(named.map((r) => r.customer_id));
  const exact = named.filter((r) => r.balance === amountOre);
  const exactCustomers = new Set(exact.map((r) => r.customer_id));
  if (exactCustomers.size === 1) {
    const r = exact[0];
    const more = exact.length > 1 ? ` Kunden har ${exact.length} obetalda fakturor på samma belopp, den äldsta föreslås.` : '';
    return {
      ...none,
      rule: 'name_amount',
      customerId: r.customer_id,
      invoiceId: r.id,
      note: `${note} Förslag: ${r.name}, faktura ${r.nr}. Namn och belopp stämmer.${more} Bekräfta förslaget.`,
    };
  }
  if (exactCustomers.size > 1) return { ...none, note: `${note} Flera kunder med liknande namn har en obetald faktura på beloppet. Välj kund.` };
  if (customers.size === 1) {
    const r = named[0];
    return {
      ...none,
      rule: 'name_amount',
      customerId: r.customer_id,
      invoiceId: null,
      note: `${note} Förslag: ${r.name}. Namnet stämmer men inte beloppet, så det fördelas på äldsta obetalda fakturor. Bekräfta förslaget.`,
    };
  }
  return { ...none, note: `${note} Välj kund.` };
}

export const TEST_FILE_MESSAGE = 'Filen är en testfil från Bankgirot och kan inte bokföras. Ta bort den när du är klar med testet.';

/** Bokför en matchad banktransaktion som betalning och fördelar den. */
export async function bookTransaction(client: PoolClient, companyId: string, txId: string): Promise<string> {
  const { rows } = await client.query(
    `select t.id, t.kind, t.status, t.amount_ore::float as amount, t.payment_date::text as date, t.reference, t.customer_id, t.invoice_id, t.payer_name,
            t.bgc_serial, f.test_file
     from bank_transaction t join bank_file f on f.id = t.bank_file_id where t.id = $1 for update of t`,
    [txId],
  );
  const tx = rows[0];
  if (!tx) throw new BadRequestException('Transaktionen finns inte i valt bolag');
  if (tx.test_file) throw new ConflictException(TEST_FILE_MESSAGE);
  if (tx.status !== 'matched' || !tx.customer_id) throw new ConflictException('Transaktionen är inte matchad mot en kund');
  const p = await client.query(
    `insert into payment (company_id, customer_id, amount_ore, payment_date, method, reference, note, bank_transaction_id, external_id)
     values ($1, $2, $3, $4, 'bankgiro', $5, $6, $7, $8)
     on conflict (company_id, external_id) where external_id is not null do nothing returning id`,
    [companyId, tx.customer_id, tx.amount, tx.date, tx.reference, tx.payer_name ? `Inbetalare: ${tx.payer_name}` : null, tx.id, tx.bgc_serial ? `bank:${tx.bgc_serial}` : null],
  );
  if (!p.rows[0]) throw new ConflictException('Betalningen är redan bokförd. Banken har skickat samma transaktion tidigare.');
  const paymentId = p.rows[0].id;
  if (tx.invoice_id) {
    const inv = await invoiceBalance(client, tx.invoice_id);
    if (inv.balance > 0 || (await openFeeInvoices(client, tx.invoice_id)).length || (await openPlanInvoices(client, tx.invoice_id)).length)
      await allocatePayment(client, companyId, paymentId, { invoiceId: tx.invoice_id });
  } else if ((await openInvoices(client, tx.customer_id)).length) {
    await allocatePayment(client, companyId, paymentId);
  }
  await client.query(`update bank_transaction set status = 'booked' where id = $1`, [tx.id]);
  return paymentId;
}
