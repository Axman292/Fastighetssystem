-- =====================================================================
-- 0031 Hyresgästportal (Mina sidor).
--
--  * Avstängd som standard. Slås på per bolag under Mina sidor.
--  * Hyresgästen loggar in med en engångslänk som skickas med e-post
--    (BankID kan läggas till senare). Inloggningen är helt skild från
--    personalens: egna konton, egna länkar och egna sessioner.
--  * Ett konto hör till exakt en hyresgäst (kund) i ett bolag. Allt som
--    visas på Mina sidor hämtas med kundens id och bolagets id, och
--    databasens radnivåsäkerhet släpper bara igenom det bolaget.
--  * Utskick kan publiceras på Mina sidor.
--  * Felanmälan från Mina sidor blir ett vanligt ärende med källan portal.
-- =====================================================================

create table portal_setting (
  company_id            uuid primary key references company(id),
  enabled               boolean not null default false,
  -- Text överst på hyresgästens startsida
  welcome_text          text check (length(welcome_text) <= 2000),
  allow_fault_reports   boolean not null default true,
  allow_contact_update  boolean not null default true,
  created_at            timestamptz not null default now(),
  created_by            uuid,
  updated_at            timestamptz not null default now(),
  updated_by            uuid
);

create table portal_account (
  id              uuid primary key default gen_random_uuid(),
  company_id      uuid not null references company(id),
  customer_id     uuid not null,
  -- Adressen som inloggningslänken skickas till, alltid med små bokstäver
  email           text not null check (email = lower(email) and length(email) between 3 and 200),
  -- invited = inbjuden men inte inloggad än, active = har loggat in, disabled = spärrad
  status          text not null default 'invited' check (status in ('invited', 'active', 'disabled')),
  invited_at      timestamptz,
  invited_by      uuid,
  last_login_at   timestamptz,
  created_at      timestamptz not null default now(),
  created_by      uuid,
  updated_at      timestamptz not null default now(),
  updated_by      uuid,
  unique (company_id, customer_id),
  unique (id, company_id),
  foreign key (customer_id, company_id) references customer(id, company_id) on delete cascade
);
create index on portal_account (email);

-- Engångslänkar för inloggning. Bara en hash av nyckeln sparas.
create table portal_token (
  id          uuid primary key default gen_random_uuid(),
  account_id  uuid not null references portal_account(id) on delete cascade,
  token_hash  text not null unique,
  purpose     text not null check (purpose in ('invite', 'login')),
  expires_at  timestamptz not null,
  used_at     timestamptz,
  created_at  timestamptz not null default now()
);
create index on portal_token (account_id);

create table portal_session (
  id            uuid primary key default gen_random_uuid(),
  account_id    uuid not null references portal_account(id) on delete cascade,
  token_hash    text not null unique,
  created_at    timestamptz not null default now(),
  expires_at    timestamptz not null,
  last_seen_at  timestamptz not null default now(),
  ip            text,
  user_agent    text
);
create index on portal_session (account_id);

-- portal_setting och portal_account hanteras av personalen med vanlig bolagsisolering.
-- portal_token och portal_session används bara av inloggningen (systemåtkomst).
-- Applikationsrollen får bara skapa inbjudningslänkar, aldrig läsa dem.
do $$
declare t text;
begin
  foreach t in array array['portal_setting', 'portal_account'] loop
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
grant insert on portal_token to fastighet_app;

-- ---------------------------------------------------------------------
-- Felanmälan från Mina sidor
-- ---------------------------------------------------------------------

alter table work_order drop constraint work_order_source_check;
alter table work_order add constraint work_order_source_check
  check (source in ('form', 'manual', 'phone', 'email', 'inspection', 'portal'));

-- ---------------------------------------------------------------------
-- Utskick som publiceras på Mina sidor
-- ---------------------------------------------------------------------

alter table message_campaign add column publish_portal boolean not null default false;

do $$
declare c text;
begin
  select conname into c from pg_constraint
  where conrelid = 'message_campaign'::regclass and contype = 'c'
    and pg_get_constraintdef(oid) ~ '^CHECK \(\(send_email OR send_sms\)\)$';
  if c is not null then execute format('alter table message_campaign drop constraint %I', c); end if;
end $$;
alter table message_campaign add constraint message_campaign_channel_check check (send_email or send_sms or publish_portal);
alter table message_campaign add constraint message_campaign_portal_check
  check (not publish_portal or (coalesce(subject, '') <> '' and coalesce(body, '') <> ''));

alter table message_recipient drop constraint message_recipient_channel_check;
alter table message_recipient add constraint message_recipient_channel_check check (channel in ('email', 'sms', 'portal'));

-- Hyresgästen har läst meddelandet på Mina sidor
alter table message_recipient add column read_at timestamptz;

-- ---------------------------------------------------------------------
-- Rättighet
-- ---------------------------------------------------------------------

insert into role_permission (role_id, permission)
select r.id, p from role r
cross join lateral unnest(case r.key
  when 'group_admin' then array['portal.manage']
  when 'finance'     then array['portal.manage']
  when 'manager'     then array['portal.manage']
  else array[]::text[]
end) as p
on conflict do nothing;
