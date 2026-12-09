-- =====================================================================
-- 0035 Förhandlingsordning och förhandlingsklausul.
--
--  * property_negotiation: fastigheten omfattas av en förhandlingsordning
--    med Hyresgästföreningen, tecknad av bolaget själv eller via
--    Fastighetsägarna (t.ex. Fastighetsägarna Syd). En rad per fastighet.
--  * contract_negotiation_clause: bostadsavtalets förhandlingsklausul enligt
--    hyresförhandlingslagen (1978:304). Hämtas från fastigheten när ett
--    bostadsavtal skapas men sparas som en egen kopia, så att ett befintligt
--    avtal inte ändras om fastighetens uppgifter ändras senare.
--  * Ett bostadsavtal kan ha förhandlingsklausul eller indexklausul, inte båda.
-- =====================================================================

create table property_negotiation (
  property_id      uuid primary key,
  company_id       uuid not null,
  -- Den som tecknat förhandlingsordningen på hyresvärdens sida.
  landlord_party   text not null check (length(trim(landlord_party)) > 0),
  -- Hyresgästorganisationen, t.ex. Hyresgästföreningen Region Syd.
  tenant_party     text not null check (length(trim(tenant_party)) > 0),
  agreement_date   date,
  note             text,
  created_at       timestamptz not null default now(),
  created_by       uuid,
  updated_at       timestamptz not null default now(),
  updated_by       uuid,
  foreign key (property_id, company_id) references property(id, company_id) on delete cascade
);

create table contract_negotiation_clause (
  contract_id      uuid primary key,
  company_id       uuid not null,
  landlord_party   text not null check (length(trim(landlord_party)) > 0),
  tenant_party     text not null check (length(trim(tenant_party)) > 0),
  agreement_date   date,
  created_at       timestamptz not null default now(),
  created_by       uuid,
  updated_at       timestamptz not null default now(),
  updated_by       uuid,
  foreign key (contract_id, company_id) references contract(id, company_id) on delete cascade
);

do $$
declare t text;
begin
  foreach t in array array['property_negotiation','contract_negotiation_clause'] loop
    execute format('grant select, insert, update, delete on %I to fastighet_app', t);
    execute format('alter table %I enable row level security', t);
    execute format($p$create policy company_isolation on %I
                    using (company_id = any (app.allowed_companies()))
                    with check (company_id = any (app.allowed_companies()))$p$, t);
    execute format('create trigger %I_stamp before insert or update on %I
                    for each row execute function app.stamp()', t, t);
    execute format('create trigger %I_audit after insert or update or delete on %I
                    for each row execute function app.audit()', t, t);
  end loop;
end $$;

-- Förhandlingsklausul och indexklausul utesluter varandra.
create or replace function app.check_rent_clause() returns trigger
language plpgsql as $$
begin
  if tg_table_name = 'contract_negotiation_clause' then
    if exists (select 1 from contract_index_clause where contract_id = new.contract_id) then
      raise exception 'Avtalet har en indexklausul. Ta bort den innan förhandlingsklausul läggs till.' using errcode = '23514';
    end if;
  elsif exists (select 1 from contract_negotiation_clause where contract_id = new.contract_id) then
    raise exception 'Avtalet har en förhandlingsklausul. Ta bort den innan indexklausul läggs till.' using errcode = '23514';
  end if;
  return new;
end $$;

create trigger contract_negotiation_clause_exclusive before insert on contract_negotiation_clause
  for each row execute function app.check_rent_clause();
create trigger contract_index_clause_exclusive before insert on contract_index_clause
  for each row execute function app.check_rent_clause();
