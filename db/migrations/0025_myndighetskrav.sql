-- =====================================================================
-- 0025 Myndighetskrav och egenkontroll.
--
--  * Krav per fastighet (och ev. byggnad): OVK, brandskydd (SBA), hiss,
--    cisterner, elrevision, radon, energideklaration med flera. Varje krav
--    har intervall, nästa datum, ansvarig, utförare och en checklista.
--    Kraven skapas fritt eller från färdiga mallar i koden.
--  * Utförda kontroller (besiktningar) med resultat, ifylld checklista,
--    anmärkningar som ska åtgärdas, signering och protokoll som dokument.
--  * Påminnelser räknas fram ur datumen vid varje anrop. E-post-
--    sammanfattningen har egna inställningar och mottagare per bolag.
-- =====================================================================

create table compliance_item (
  id                   uuid primary key default gen_random_uuid(),
  company_id           uuid not null references company(id),
  property_id          uuid not null,
  building_id          uuid,
  -- Mallen kravet skapades från (se apps/api/src/compliance/templates.ts)
  template_key         text,
  name                 text not null check (length(name) between 1 and 200),
  category             text not null default 'other'
                       check (category in ('ventilation', 'fire', 'elevator', 'tank', 'electric', 'radon', 'energy', 'playground',
                                           'refrigerant', 'water', 'doors', 'waste', 'other')),
  -- external = besiktning av extern/certifierad kontrollant, self = egenkontroll
  kind                 text not null default 'external' check (kind in ('external', 'self')),
  description          text check (length(description) <= 5000),
  -- Månader mellan kontrollerna. Tomt = engångskrav.
  interval_months      smallint check (interval_months between 1 and 240),
  -- Dagar före nästa datum som påminnelsen dyker upp
  lead_days            smallint not null default 60 check (lead_days between 1 and 730),
  next_due             date,
  last_done            date,
  responsible_user_id  uuid references app_user(id),
  supplier_id          uuid,
  -- Punkterna som ska kontrolleras, som en lista med texter
  checklist            jsonb not null default '[]'::jsonb check (jsonb_typeof(checklist) = 'array'),
  active               boolean not null default true,
  notes                text check (length(notes) <= 5000),
  created_at           timestamptz not null default now(),
  created_by           uuid,
  updated_at           timestamptz not null default now(),
  updated_by           uuid,
  unique (id, company_id),
  foreign key (property_id, company_id) references property(id, company_id) on delete cascade,
  foreign key (building_id, company_id) references building(id, company_id) on delete set null (building_id),
  foreign key (supplier_id, company_id) references supplier(id, company_id)
);
create index on compliance_item (company_id, next_due);
create index on compliance_item (property_id);
-- Samma mall bara en gång per fastighet och byggnad
create unique index compliance_item_template_once on compliance_item (property_id, coalesce(building_id, '00000000-0000-0000-0000-000000000000'::uuid), template_key)
  where template_key is not null;

create table compliance_inspection (
  id                   uuid primary key default gen_random_uuid(),
  company_id           uuid not null,
  item_id              uuid not null,
  performed_date       date not null,
  -- Kontrollant eller firma i fritext, och/eller leverantör
  performed_by         text check (length(performed_by) <= 200),
  supplier_id          uuid,
  -- approved = godkänd, remarks = godkänd med anmärkningar, failed = underkänd
  result               text not null check (result in ('approved', 'remarks', 'failed')),
  summary              text check (length(summary) <= 5000),
  -- Ifylld checklista: [{ "text": ..., "status": "ok" | "remark" | "na", "note": ... }]
  checklist            jsonb not null default '[]'::jsonb check (jsonb_typeof(checklist) = 'array'),
  -- Anmärkningar ska vara åtgärdade senast
  remedy_due           date,
  remedied_at          date,
  remedied_note        text check (length(remedied_note) <= 2000),
  -- Nästa datum som sattes på kravet när kontrollen registrerades
  next_due             date,
  signed_by            uuid references app_user(id),
  signed_at            timestamptz,
  created_at           timestamptz not null default now(),
  created_by           uuid,
  updated_at           timestamptz not null default now(),
  updated_by           uuid,
  unique (id, company_id),
  check (result = 'approved' or remedy_due is not null or remedied_at is not null),
  foreign key (item_id, company_id) references compliance_item(id, company_id) on delete cascade,
  foreign key (supplier_id, company_id) references supplier(id, company_id)
);
create index on compliance_inspection (item_id, performed_date desc);
create index on compliance_inspection (company_id) where result <> 'approved' and remedied_at is null;

-- Inställningar per bolag: standardframförhållning och e-postsammanfattning
create table compliance_setting (
  company_id          uuid primary key references company(id),
  id                  uuid not null unique default gen_random_uuid(),
  default_lead_days   smallint not null default 60 check (default_lead_days between 1 and 730),
  digest_enabled      boolean not null default false,
  digest_frequency    text not null default 'weekly' check (digest_frequency in ('daily', 'weekly')),
  digest_weekday      smallint not null default 1 check (digest_weekday between 1 and 7), -- 1 = måndag
  last_digest_at      timestamptz,
  last_digest_note    text,
  created_at          timestamptz not null default now(),
  created_by          uuid,
  updated_at          timestamptz not null default now(),
  updated_by          uuid
);

create table compliance_alert_recipient (
  id          uuid not null unique default gen_random_uuid(),
  company_id  uuid not null references company(id),
  user_id     uuid not null references app_user(id) on delete cascade,
  created_at  timestamptz not null default now(),
  created_by  uuid,
  primary key (company_id, user_id)
);

-- Protokoll och intyg sparas som dokument på kravet eller på kontrollen
alter table document drop constraint document_entity_type_check;
alter table document add constraint document_entity_type_check
  check (entity_type in ('property', 'rental_object', 'customer', 'contract', 'supplier', 'supplier_invoice', 'work_order',
                         'compliance_item', 'compliance_inspection'));

-- Dokumenten tas bort med kravet eller kontrollen (även när fastigheten tas bort)
create or replace function app.compliance_documents_cleanup() returns trigger
language plpgsql as $$
begin
  delete from document where entity_type = tg_table_name and entity_id = old.id and company_id = old.company_id;
  return old;
end $$;
create trigger compliance_item_documents after delete on compliance_item
  for each row execute function app.compliance_documents_cleanup();
create trigger compliance_inspection_documents after delete on compliance_inspection
  for each row execute function app.compliance_documents_cleanup();

do $$
declare t text;
begin
  foreach t in array array['compliance_item', 'compliance_inspection', 'compliance_setting', 'compliance_alert_recipient'] loop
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
  when 'group_admin' then array['compliance.manage']
  when 'finance'     then array['compliance.manage']
  when 'manager'     then array['compliance.manage']
  else array[]::text[]
end) as p
on conflict do nothing;
