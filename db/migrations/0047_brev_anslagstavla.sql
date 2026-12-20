-- =====================================================================
-- 0047 Meddelanden: brev och anslagstavla.
--
--  * letter: ett brevutskick, till exempel "Information om stambyte".
--    Brev skickas inte av systemet. De skrivs ut som PDF (ett brev per
--    hyresgäst, med adress för fönsterkuvert) och postas av bolaget.
--  * letter_recipient: varje hyresgäst i brevutskicket med adressen och
--    den text som faktiskt hamnade i brevet. Det är brevloggen som visas
--    på hyresgästen. Raderna tas bort när hyresgästen anonymiseras.
--  * notice: anslag på anslagstavlan. Ett anslag gäller hela bolaget eller
--    en fastighet och syns för hyresgästerna på Mina sidor mellan
--    publiceringsdatum och sista dag.
--
-- Rättighet: message.send (samma som Utskick) för att skapa och ändra.
-- =====================================================================

create table letter (
  id              uuid primary key default gen_random_uuid(),
  company_id      uuid not null references company(id),
  letter_nr       integer not null,
  name            text not null,
  subject         text not null,                 -- rubriken i brevet
  body            text not null,
  criteria        jsonb not null default '{}',
  template_id     uuid references message_template(id) on delete set null,
  recipient_count integer not null default 0,
  printed_at      timestamptz,                   -- första gången PDF:en hämtades
  created_at      timestamptz not null default now(),
  created_by      uuid,
  updated_at      timestamptz not null default now(),
  updated_by      uuid,
  unique (company_id, letter_nr),
  unique (id, company_id),
  check (length(trim(subject)) > 0 and length(trim(body)) > 0)
);

create table letter_recipient (
  id             uuid primary key default gen_random_uuid(),
  company_id     uuid not null,
  letter_id      uuid not null,
  customer_id    uuid references customer(id) on delete cascade,
  customer_nr    integer,
  customer_name  text not null,
  address        jsonb not null default '{}',      -- careOf, addressLine, postalCode, city, country
  missing_address boolean not null default false,
  subject        text not null,
  body           text not null,
  created_at     timestamptz not null default now(),
  foreign key (letter_id, company_id) references letter(id, company_id) on delete cascade
);

create table notice (
  id             uuid primary key default gen_random_uuid(),
  company_id     uuid not null references company(id),
  property_id    uuid references property(id) on delete cascade,   -- null = alla fastigheter i bolaget
  title          text not null,
  body           text not null,
  pinned         boolean not null default false,
  publish_from   date not null default current_date,
  publish_until  date,
  created_at     timestamptz not null default now(),
  created_by     uuid,
  updated_at     timestamptz not null default now(),
  updated_by     uuid,
  check (length(trim(title)) > 0 and length(trim(body)) > 0),
  check (publish_until is null or publish_until >= publish_from)
);

create index on letter (company_id, created_at desc);
create index on letter_recipient (letter_id);
create index on letter_recipient (customer_id, created_at desc);
create index on notice (company_id, publish_from desc);

do $$
declare t text;
begin
  foreach t in array array['letter','letter_recipient','notice'] loop
    execute format('grant select, insert, update, delete on %I to fastighet_app', t);
    execute format('alter table %I enable row level security', t);
    execute format($p$create policy company_isolation on %I
                    using (company_id = any (app.allowed_companies()))
                    with check (company_id = any (app.allowed_companies()))$p$, t);
  end loop;
  foreach t in array array['letter','notice'] loop
    execute format('create trigger %I_audit after insert or update or delete on %I
                    for each row execute function app.audit()', t, t);
    execute format('create trigger %I_stamp before insert or update on %I
                    for each row execute function app.stamp()', t, t);
  end loop;
end $$;
