-- =====================================================================
-- 0027 Spärrar i databasen mot överbetalning och överkreditering.
--
-- Programmet låser kundens reskontra när betalningar fördelas och fakturor
-- krediteras. Reglerna här är ett andra skydd som gäller oavsett vilken kod
-- som skriver. Båda låser fakturaraden, så två samtidiga transaktioner
-- kontrolleras efter varandra och inte mot samma gamla saldo.
-- =====================================================================

-- En faktura får inte få mer betalning fördelad än vad som är kvar efter kreditering.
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
  select coalesce(sum(amount_ore), 0) into v_paid from payment_allocation where invoice_id = v_invoice;
  select coalesce(-sum(total_ore), 0) into v_credited from invoice where credits_invoice_id = v_invoice and status = 'issued';
  if v_paid > v_total - v_credited then
    raise exception 'Fakturan blir överbetald: % öre fördelat men bara % öre att betala', v_paid, greatest(v_total - v_credited, 0)
      using errcode = '23514';
  end if;
  return null;
end $$;

create constraint trigger payment_allocation_invoice_limit after insert or update on payment_allocation
  deferrable initially immediate for each row execute function app.check_invoice_not_overpaid();

-- En fakturarad får inte krediteras med mer än radens belopp.
-- Kontrolleras när transaktionen avslutas, då kreditfakturan är utfärdad.
create or replace function app.check_line_not_overcredited() returns trigger
language plpgsql as $$
declare
  v_orig bigint;
  v_credited bigint;
begin
  if new.credits_line_id is null then return null; end if;
  select l.net_ore into v_orig
  from invoice_line l join invoice i on i.id = l.invoice_id
  where l.id = new.credits_line_id
  for update of i;
  if v_orig is null then return null; end if;
  select coalesce(-sum(x.net_ore), 0) into v_credited
  from invoice_line x join invoice xi on xi.id = x.invoice_id
  where x.credits_line_id = new.credits_line_id and (xi.status = 'issued' or xi.id = new.invoice_id);
  if (v_orig >= 0 and (v_credited > v_orig or v_credited < 0)) or (v_orig < 0 and (v_credited < v_orig or v_credited > 0)) then
    raise exception 'Raden krediteras med mer än sitt belopp: % öre krediterat av % öre', abs(v_credited), abs(v_orig)
      using errcode = '23514';
  end if;
  return null;
end $$;

create constraint trigger invoice_line_credit_limit after insert or update on invoice_line
  deferrable initially deferred for each row execute function app.check_line_not_overcredited();
