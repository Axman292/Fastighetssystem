-- =====================================================================
-- 0039 Kredit på betald faktura blir tillgodo på kunden (BUG-004).
--
-- Krediterades en faktura som redan var helt eller delvis betald fick
-- fakturan ett negativt saldo, t.ex. −1 000 kr. Ägaren beslutade
-- 2026-12-10: fakturan ska få saldo 0, och det kunden betalat ska ligga
-- kvar som ett tillgodo (ej fördelat belopp på betalningen) som kvittas
-- mot nästa avi eller betalas tillbaka.
--
-- Det görs med en "frigörande" rad i payment_allocation med negativt
-- belopp, kopplad till kreditfakturan. Raden skapas när krediteringen
-- görs, så historiken visar att fakturan var betald fram till dess
-- (rätt för dröjsmålsränta) och bokföringen får en egen händelse:
-- D kundfordran / K förskott från kunder, samma dag som krediteringen.
--
-- Befintliga fakturor med negativt saldo ändras inte här.
-- =====================================================================

alter table payment_allocation drop constraint if exists payment_allocation_amount_ore_check;

alter table payment_allocation
  add column released_by_credit_id uuid,
  add constraint payment_allocation_release_credit_fkey
    foreign key (released_by_credit_id, company_id) references invoice(id, company_id),
  -- Positivt belopp = vanlig fördelning. Negativt belopp = frigjort av en kreditering.
  add constraint payment_allocation_amount_sign check (
    (amount_ore > 0 and released_by_credit_id is null) or (amount_ore < 0 and released_by_credit_id is not null)
  );

create index payment_allocation_released_by_credit_idx on payment_allocation (released_by_credit_id)
  where released_by_credit_id is not null;

-- Samma kontroll som i 0027, men en frigörande rad hoppas över.
create or replace function app.check_invoice_not_overpaid() returns trigger
language plpgsql as $$
declare
  v_invoice uuid := new.invoice_id;
  v_total bigint;
  v_kind text;
  v_paid bigint;
  v_credited bigint;
begin
  select total_ore, kind into v_total, v_kind from invoice where id = v_invoice for update;
  if v_total is null or v_kind = 'credit_note' then return null; end if;
  -- Ökar inte beloppet (t.ex. en rättning nedåt) behövs ingen kontroll
  if tg_op = 'UPDATE' and new.amount_ore <= old.amount_ore and new.invoice_id = old.invoice_id then return null; end if;
  -- En frigörande rad (negativt belopp) minskar det betalda och kan aldrig överbetala
  if new.amount_ore < 0 then return null; end if;
  select coalesce(sum(amount_ore), 0) into v_paid from payment_allocation where invoice_id = v_invoice;
  select coalesce(-sum(total_ore), 0) into v_credited from invoice where credits_invoice_id = v_invoice and status = 'issued';
  if v_paid > v_total - v_credited then
    raise exception 'Fakturan blir överbetald: % öre fördelat men bara % öre att betala', v_paid, greatest(v_total - v_credited, 0)
      using errcode = '23514';
  end if;
  return null;
end $$;

-- En betalning kan aldrig frigöras från en faktura med mer än som fördelats på den.
create or replace function app.check_allocation_release() returns trigger
language plpgsql as $$
declare
  v_net bigint;
begin
  if new.amount_ore > 0 then return null; end if;
  select coalesce(sum(amount_ore), 0) into v_net
  from payment_allocation where payment_id = new.payment_id and invoice_id = new.invoice_id;
  if v_net < 0 then
    raise exception 'Mer frigjort än fördelat på fakturan' using errcode = '23514';
  end if;
  return null;
end $$;

create constraint trigger payment_allocation_release_limit after insert or update on payment_allocation
  deferrable initially immediate for each row execute function app.check_allocation_release();
