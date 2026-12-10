-- A3 Bokföring och ränta (SECURITY_REVIEW 9, 10 och 23).

-- ---------------------------------------------------------------------
-- 1. Fördelning "vid betalningen" sparas i stället för tvåminutersregeln (23)
-- ---------------------------------------------------------------------
-- Bokföringen räknade en fördelning till betalningen om den skapades inom 2 minuter från
-- betalningen. Nu sparas det på raden: sant när fördelningen görs i samma databastransaktion
-- som betalningen registreras (samma anrop). En fördelning som görs för hand senare blir
-- alltid en egen händelse (förskott mot kundfordran), hur snabbt det än går.
alter table payment_allocation add column at_payment boolean not null default false;

-- Befintliga rader får dagens regel, så att redan exporterade händelser inte ändras.
update payment_allocation a set at_payment = true
from payment p
where p.id = a.payment_id and a.created_at <= p.created_at + interval '2 minutes';

-- now() är samma under hela transaktionen, så betalning och fördelning i samma anrop har samma tid.
create function app.set_allocation_at_payment() returns trigger language plpgsql as $$
begin
  new.at_payment := exists (select 1 from payment p where p.id = new.payment_id and p.created_at = now());
  return new;
end $$;
create trigger payment_allocation_at_payment before insert on payment_allocation
  for each row execute function app.set_allocation_at_payment();

-- ---------------------------------------------------------------------
-- 2. SIE-export: nedladdad och inläst i Hogia (9)
-- ---------------------------------------------------------------------
-- En export som markerats som inläst i bokföringen kan inte ångras, bara rättas med nästa export.
alter table sie_export
  add column downloaded_at timestamptz,
  add column imported_at   timestamptz,
  add column imported_by   uuid;

-- En gjord export ändras fortfarande aldrig (migrering 0010). Bara de tre nya markeringarna får sättas,
-- och en markering som inläst kan inte tas bort.
grant update (downloaded_at, imported_at, imported_by) on sie_export to fastighet_app;

create function app.check_sie_export_update() returns trigger language plpgsql as $$
begin
  if old.imported_at is not null and new.imported_at is distinct from old.imported_at then
    raise exception 'Markeringen som inläst i bokföringen kan inte ändras' using errcode = '23514';
  end if;
  return new;
end $$;
create trigger sie_export_imported_fixed before update on sie_export
  for each row execute function app.check_sie_export_update();

create function app.check_sie_export_delete() returns trigger language plpgsql as $$
begin
  if old.imported_at is not null then
    raise exception 'Exporten är markerad som inläst i bokföringen och kan inte ångras. Ändringar kommer som rättelser i nästa export.'
      using errcode = '23514';
  end if;
  return old;
end $$;
create trigger sie_export_no_delete_imported before delete on sie_export
  for each row execute function app.check_sie_export_delete();

-- ---------------------------------------------------------------------
-- 3. Påminnelseavgift bara när den är avtalad (10)
-- ---------------------------------------------------------------------
-- Enligt lagen om ersättning för inkassokostnader får påminnelseavgift bara tas ut om den är
-- avtalad i förväg. Nya bolag börjar utan; bolag som redan har en avgift behåller sitt beteende.
alter table company add column reminder_fee_agreed boolean not null default false;
update company set reminder_fee_agreed = true where reminder_fee_ore > 0;

-- ---------------------------------------------------------------------
-- 4. Referensräntan gick inte att spara (BUG-019)
-- ---------------------------------------------------------------------
-- reference_rate har ingen id-kolumn (nyckeln är valid_from), så revisionsloggen fick inget
-- row_id och varje ny eller ändrad referensränta stoppades. Samma funktion som i 0004, men
-- valid_from används som id och ett tabellnamn som sista utväg, så att en tabell utan id aldrig
-- kan stoppa en ändring igen.
create or replace function app.audit() returns trigger
language plpgsql security definer set search_path = public, app as $$
declare
  v_old jsonb := case when tg_op <> 'INSERT' then to_jsonb(old) end;
  v_new jsonb := case when tg_op <> 'DELETE' then to_jsonb(new) end;
  v_rec jsonb := coalesce(v_new, v_old);
  v_company uuid;
begin
  v_company := coalesce((v_rec ->> 'company_id')::uuid,
                        case when tg_table_name = 'company' then (v_rec ->> 'id')::uuid end);
  v_old := v_old - 'password_hash';
  v_new := v_new - 'password_hash';
  insert into audit_log (user_id, company_id, table_name, row_id, action, before, after, request_id)
  values (app.current_user_id(), v_company, tg_table_name,
          coalesce(v_rec ->> 'id', v_rec ->> 'contract_id', v_rec ->> 'property_id', v_rec ->> 'company_id',
                   v_rec ->> 'valid_from', tg_table_name),
          lower(tg_op), v_old, v_new, nullif(current_setting('app.request_id', true), ''));
  return null;
end $$;
