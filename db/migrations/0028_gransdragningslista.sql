-- =====================================================================
-- 0028 Gränsdragningslista.
--
-- Vem som ansvarar för vad i lokalen eller lägenheten: hyresvärden eller
-- hyresgästen. Varje rad är en del (t.ex. "Innertak", "Varmvattenberedare")
-- under en rubrik (t.ex. "Byggnad och ytskikt", "VVS") med ansvar för
-- drift och skötsel respektive underhåll och byte, och en kommentar.
--
-- Bolaget har egna mallar som kan kopieras till ett avtal. Listan på avtalet
-- kan sedan ändras fritt och skrivs ut som bilaga till hyresavtalet.
-- =====================================================================

create table responsibility_template (
  id                 uuid primary key default gen_random_uuid(),
  company_id         uuid not null references company(id),
  name               text not null,
  -- Avtalstypen mallen föreslås för. Tomt = alla typer.
  contract_type      text check (contract_type in ('residential','commercial','parking','storage','other')),
  description        text,
  -- Förvald mall för avtalstypen. Högst en per typ och bolag.
  is_default         boolean not null default false,
  active             boolean not null default true,
  created_at         timestamptz not null default now(),
  created_by         uuid,
  updated_at         timestamptz not null default now(),
  updated_by         uuid,
  unique (id, company_id),
  unique (company_id, name),
  check (not is_default or contract_type is not null)
);

create unique index responsibility_template_one_default on responsibility_template (company_id, contract_type) where is_default;

create table responsibility_template_item (
  id                 uuid primary key default gen_random_uuid(),
  company_id         uuid not null,
  template_id        uuid not null,
  position           integer not null,
  category           text not null,
  item               text not null,
  -- landlord = hyresvärden, tenant = hyresgästen, tomt = ej aktuellt
  operation          text check (operation in ('landlord','tenant')),
  maintenance        text check (maintenance in ('landlord','tenant')),
  note               text,
  created_at         timestamptz not null default now(),
  created_by         uuid,
  updated_at         timestamptz not null default now(),
  updated_by         uuid,
  foreign key (template_id, company_id) references responsibility_template(id, company_id) on delete cascade
);

create table contract_responsibility (
  id                 uuid primary key default gen_random_uuid(),
  company_id         uuid not null,
  contract_id        uuid not null,
  position           integer not null,
  category           text not null,
  item               text not null,
  operation          text check (operation in ('landlord','tenant')),
  maintenance        text check (maintenance in ('landlord','tenant')),
  note               text,
  created_at         timestamptz not null default now(),
  created_by         uuid,
  updated_at         timestamptz not null default now(),
  updated_by         uuid,
  foreign key (contract_id, company_id) references contract(id, company_id) on delete cascade
);

create index on responsibility_template_item (template_id, position);
create index on contract_responsibility (contract_id, position);

do $$
declare t text;
begin
  foreach t in array array['responsibility_template','responsibility_template_item','contract_responsibility'] loop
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
