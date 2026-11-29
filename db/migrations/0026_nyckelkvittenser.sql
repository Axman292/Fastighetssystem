-- =====================================================================
-- 0026 Nyckelkvittenser.
--
-- Nyckelregister per fastighet (och objekt): nycklar, taggar, kort och
-- fjärrkontroller med märkning, nyckelsystem och hur många exemplar som
-- finns. En kvittens lämnar ut ett eller flera exemplar till en hyresgäst,
-- en hantverkare (leverantör) eller någon annan, med datum. Återlämnade
-- och borttappade exemplar registreras mot kvittensen. Ett borttappat
-- exemplar räknas bort från antalet som finns.
--
-- Hur många som är ute och lediga räknas fram ur kvittenserna.
-- =====================================================================

create table key_item (
  id                 uuid primary key default gen_random_uuid(),
  company_id         uuid not null references company(id),
  property_id        uuid not null,
  object_id          uuid,                              -- tomt = gemensam nyckel (port, tvättstuga, förråd)
  key_nr             text not null,                     -- märkning på nyckeln eller taggens nummer
  kind               text not null default 'key' check (kind in ('key','tag','card','remote','other')),
  key_system         text,                              -- nyckel- eller låssystem, t.ex. "ASSA d12 system 4711"
  description        text,                              -- vad den går till
  total_count        integer not null default 1 check (total_count between 0 and 10000),
  notes              text,
  active             boolean not null default true,
  created_at         timestamptz not null default now(),
  created_by         uuid,
  updated_at         timestamptz not null default now(),
  updated_by         uuid,
  unique (id, company_id),
  unique (company_id, property_id, key_nr),
  foreign key (property_id, company_id) references property(id, company_id),
  foreign key (object_id, company_id) references rental_object(id, company_id)
);

create table key_receipt (
  id                 uuid primary key default gen_random_uuid(),
  company_id         uuid not null references company(id),
  receipt_nr         integer not null,
  recipient_kind     text not null check (recipient_kind in ('tenant','contractor','other')),
  customer_id        uuid,
  supplier_id        uuid,
  recipient_name     text,                              -- för "annan" (t.ex. egen personal)
  recipient_phone    text,
  property_id        uuid not null,
  object_id          uuid,
  contract_id        uuid,
  handed_out_on      date not null,
  due_back_on        date,                              -- för hantverkare och lån
  signed             boolean not null default false,    -- påskriven kvittens finns
  note               text,
  created_at         timestamptz not null default now(),
  created_by         uuid,
  updated_at         timestamptz not null default now(),
  updated_by         uuid,
  unique (company_id, receipt_nr),
  unique (id, company_id),
  check (recipient_kind <> 'tenant' or customer_id is not null),
  check (recipient_kind <> 'contractor' or supplier_id is not null),
  check (recipient_kind <> 'other' or recipient_name is not null),
  check (due_back_on is null or due_back_on >= handed_out_on),
  foreign key (customer_id, company_id) references customer(id, company_id),
  foreign key (supplier_id, company_id) references supplier(id, company_id),
  foreign key (property_id, company_id) references property(id, company_id),
  foreign key (object_id, company_id) references rental_object(id, company_id),
  foreign key (contract_id, company_id) references contract(id, company_id) on delete set null (contract_id)
);

create table key_receipt_line (
  id                 uuid primary key default gen_random_uuid(),
  company_id         uuid not null,
  receipt_id         uuid not null,
  key_id             uuid not null,
  count              integer not null check (count between 1 and 1000),
  created_at         timestamptz not null default now(),
  created_by         uuid,
  updated_at         timestamptz not null default now(),
  updated_by         uuid,
  unique (receipt_id, key_id),
  unique (id, company_id),
  foreign key (receipt_id, company_id) references key_receipt(id, company_id) on delete cascade,
  foreign key (key_id, company_id) references key_item(id, company_id)
);

-- Återlämnade eller borttappade exemplar på en kvittensrad
create table key_return (
  id                 uuid primary key default gen_random_uuid(),
  company_id         uuid not null,
  line_id            uuid not null,
  kind               text not null check (kind in ('returned','lost')),
  count              integer not null check (count between 1 and 1000),
  occurred_on        date not null,
  note               text,
  created_at         timestamptz not null default now(),
  created_by         uuid,
  updated_at         timestamptz not null default now(),
  updated_by         uuid,
  foreign key (line_id, company_id) references key_receipt_line(id, company_id) on delete cascade
);

create index on key_item (property_id);
create index on key_item (object_id);
create index on key_receipt (customer_id);
create index on key_receipt (supplier_id);
create index on key_receipt (object_id);
create index on key_receipt_line (key_id);
create index on key_return (line_id);

do $$
declare t text;
begin
  foreach t in array array['key_item','key_receipt','key_receipt_line','key_return'] loop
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

insert into role_permission (role_id, permission)
select r.id, p from role r
cross join lateral unnest(case r.key
  when 'group_admin' then array['key.manage']
  when 'finance'     then array['key.manage']
  when 'manager'     then array['key.manage']
  else array[]::text[]
end) as p
on conflict do nothing;
