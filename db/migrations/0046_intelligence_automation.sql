-- =====================================================================
-- 0046 TerraMetry Intelligence och Automation Foundation.
--
-- En gemensam grund för AI och regelbaserad automation som alla moduler
-- (Property i dag, Accounting, Finance, Treasury, Hospitality, Projects,
-- Assets och Group senare) kopplar in sig på.
--
--  * intelligence_control: koncernens nödstopp, AI-budget per månad och om
--    riktiga verksamhetsdata får skickas till en AI-leverantör (av som standard).
--  * automation_setting: en automation eller AI-funktion per bolag med
--    autonominivå 0–5, schema, ansvarig och krav på godkännande. Saknas raden
--    är funktionen avstängd.
--  * automation_run: körningshistorik och jobbkö i ett. Idempotensnyckeln gör
--    att samma arbete aldrig körs två gånger, attempts/next_attempt_at sköter
--    återförsök.
--  * domain_event: händelser som moduler publicerar i samma transaktion som
--    ändringen ("inbetalning omatchad"). En dispatcher startar automationer.
--  * ai_suggestion: AI:ns förslag som väntar på en människa, med underlaget
--    som gällde när förslaget skapades så att det kan kontrolleras på nytt.
--  * ai_call: varje AI-anrop med reserverad och faktisk kostnad. Kostnaden
--    reserveras innan anropet i app.reserve_ai_budget(), som låser koncernens
--    rad, så att taket håller även vid samtidiga anrop och återförsök.
-- =====================================================================

create table intelligence_control (
  group_id              uuid primary key references company_group(id),
  -- Nödstopp: ingen automation och inget AI-anrop körs när det är på.
  paused                boolean not null default false,
  paused_at             timestamptz,
  paused_by             uuid references app_user(id),
  pause_reason          text check (length(pause_reason) <= 500),
  -- Månadstak för AI-kostnad i öre (500 kr).
  monthly_budget_ore    bigint not null default 50000 check (monthly_budget_ore between 0 and 100000000),
  -- Får riktiga verksamhetsdata skickas till en extern AI-leverantör? Sätts först
  -- när EU-kontrollen (Bedrock, biträdesavtal, maskering) är godkänd.
  real_data_approved    boolean not null default false,
  real_data_approved_at timestamptz,
  real_data_approved_by uuid references app_user(id),
  created_by            uuid,
  updated_at            timestamptz not null default now(),
  updated_by            uuid
);

create table automation_setting (
  id                    uuid primary key default gen_random_uuid(),
  company_id            uuid not null references company(id),
  -- Mallens nyckel i koden, till exempel 'morning_round' eller 'ai_payment_match'
  automation_key        text not null check (automation_key ~ '^[a-z][a-z0-9_]{1,60}$'),
  -- 0 avstängd, 1 läsning och övervakning, 2 rekommendationer, 3 förberedelse,
  -- 4 utförande efter godkännande, 5 kontrollerad automatisering av interna uppgifter
  autonomy              smallint not null default 0 check (autonomy between 0 and 5),
  -- Schema: klockslag och veckodagar (1 = måndag). Tomt = körs bara vid händelse eller manuellt.
  schedule_time         time,
  schedule_days         smallint[] not null default '{1,2,3,4,5}'
                        check (schedule_days <@ '{1,2,3,4,5,6,7}'::smallint[]),
  responsible_user_id   uuid references app_user(id),
  -- Kräver godkännande även när nivån skulle tillåta mer
  require_approval      boolean not null default true,
  config                jsonb not null default '{}'::jsonb check (jsonb_typeof(config) = 'object'),
  last_scheduled_for    date,
  created_at            timestamptz not null default now(),
  created_by            uuid,
  updated_at            timestamptz not null default now(),
  updated_by            uuid,
  unique (company_id, automation_key)
);

create table automation_run (
  id                    uuid primary key default gen_random_uuid(),
  company_id            uuid not null references company(id),
  automation_key        text not null,
  trigger               text not null check (trigger in ('schedule', 'manual', 'event', 'test')),
  -- Samma nyckel körs aldrig två gånger, till exempel 'schedule:2026-12-18' eller 'event:<id>'
  idempotency_key       text not null check (length(idempotency_key) between 1 and 200),
  status                text not null default 'queued'
                        check (status in ('queued', 'running', 'succeeded', 'failed', 'skipped', 'cancelled')),
  attempts              smallint not null default 0,
  max_attempts          smallint not null default 3 check (max_attempts between 1 and 10),
  next_attempt_at       timestamptz not null default now(),
  started_at            timestamptz,
  finished_at           timestamptz,
  error                 text check (length(error) <= 2000),
  -- Sammanfattning som visas i körningshistoriken
  summary               text check (length(summary) <= 1000),
  result                jsonb,
  items_created         integer not null default 0,
  minutes_saved         numeric(8,1) not null default 0,
  ai_cost_ore           bigint not null default 0,
  created_at            timestamptz not null default now(),
  created_by            uuid,
  unique (id, company_id),
  unique (company_id, automation_key, idempotency_key)
);
create index on automation_run (status, next_attempt_at) where status in ('queued', 'running');
create index on automation_run (company_id, automation_key, created_at desc);

create table domain_event (
  id                    uuid primary key default gen_random_uuid(),
  company_id            uuid not null references company(id),
  -- Till exempel 'payment.unmatched', 'supplier_invoice.registered'
  type                  text not null check (type ~ '^[a-z_]+\.[a-z_]+$'),
  subject_type          text check (length(subject_type) <= 60),
  subject_id            uuid,
  payload               jsonb not null default '{}'::jsonb,
  occurred_at           timestamptz not null default now(),
  processed_at          timestamptz,
  created_by            uuid
);
create index on domain_event (occurred_at) where processed_at is null;
create index on domain_event (company_id, type, occurred_at desc);

create table ai_call (
  id                    uuid primary key default gen_random_uuid(),
  group_id              uuid not null references company_group(id),
  company_id            uuid not null references company(id),
  feature               text not null,
  provider              text not null,
  model                 text,
  status                text not null default 'reserved'
                        check (status in ('reserved', 'succeeded', 'failed', 'blocked')),
  reserved_ore          bigint not null default 0 check (reserved_ore >= 0),
  -- Faktisk kostnad när den är känd. Så länge den saknas räknas reservationen.
  cost_ore              bigint check (cost_ore >= 0),
  input_tokens          integer,
  output_tokens         integer,
  -- Antal uppgifter som maskerades innan anropet (personnummer, konton ...)
  masked_items          integer not null default 0,
  run_id                uuid,
  error                 text check (length(error) <= 1000),
  created_at            timestamptz not null default now(),
  created_by            uuid,
  settled_at            timestamptz
);
create index on ai_call (group_id, created_at);
create index on ai_call (company_id, feature, created_at desc);

create table ai_suggestion (
  id                    uuid primary key default gen_random_uuid(),
  company_id            uuid not null references company(id),
  feature               text not null,
  -- Vad förslaget gäller, till exempel ('bank_transaction', id)
  subject_type          text not null,
  subject_id            uuid not null,
  status                text not null default 'proposed'
                        check (status in ('proposed', 'approved', 'modified', 'rejected', 'stale', 'failed')),
  title                 text not null check (length(title) between 1 and 300),
  -- Själva förslaget, i det format funktionen behöver för att genomföra det
  proposal              jsonb not null,
  -- Konkret underlag som visas för användaren (exakt belopp, tidigare konteringar, alternativ)
  evidence              jsonb not null default '[]'::jsonb check (jsonb_typeof(evidence) = 'array'),
  -- Det som gällde när förslaget skapades och som kontrolleras på nytt vid godkännande
  basis                 jsonb not null default '{}'::jsonb,
  source                text not null default 'rule' check (source in ('rule', 'ai')),
  run_id                uuid,
  ai_call_id            uuid references ai_call(id),
  decided_by            uuid references app_user(id),
  decided_at            timestamptz,
  decision_note         text check (length(decision_note) <= 1000),
  -- Vad som faktiskt genomfördes (eller varför det stoppades)
  outcome               jsonb,
  created_at            timestamptz not null default now(),
  created_by            uuid,
  updated_at            timestamptz not null default now(),
  updated_by            uuid,
  unique (id, company_id)
);
-- Högst ett öppet förslag per funktion och sak
create unique index ai_suggestion_open on ai_suggestion (company_id, feature, subject_type, subject_id) where status = 'proposed';
create index on ai_suggestion (company_id, status, created_at desc);

-- ---------------------------------------------------------------------
-- Radnivåsäkerhet
-- ---------------------------------------------------------------------
do $$
declare t text;
begin
  foreach t in array array['automation_setting', 'automation_run', 'domain_event', 'ai_suggestion'] loop
    execute format('grant select, insert, update on %I to fastighet_app', t);
    execute format('alter table %I enable row level security', t);
    execute format($p$create policy company_isolation on %I
                    using (company_id = any (app.allowed_companies()))
                    with check (company_id = any (app.allowed_companies()))$p$, t);
  end loop;
end $$;
grant delete on automation_setting to fastighet_app;

-- Kostnader: läses per bolag, skrivs bara via funktionerna nedan.
grant select on ai_call to fastighet_app;
alter table ai_call enable row level security;
create policy company_isolation on ai_call for select using (company_id = any (app.allowed_companies()));

grant select, insert, update on intelligence_control to fastighet_app;
alter table intelligence_control enable row level security;
create policy group_isolation on intelligence_control
  using (group_id = app.current_group_id()) with check (group_id = app.current_group_id());

create trigger automation_setting_stamp before insert or update on automation_setting
  for each row execute function app.stamp();
create trigger automation_setting_audit after insert or update or delete on automation_setting
  for each row execute function app.audit();
create trigger ai_suggestion_stamp before insert or update on ai_suggestion
  for each row execute function app.stamp();
create trigger ai_suggestion_audit after insert or update or delete on ai_suggestion
  for each row execute function app.audit();
create trigger intelligence_control_stamp before insert or update on intelligence_control
  for each row execute function app.stamp();

insert into intelligence_control (group_id) select id from company_group on conflict do nothing;

-- ---------------------------------------------------------------------
-- Kostnadsskydd
-- ---------------------------------------------------------------------
-- Reserverar kostnad för ett AI-anrop. Låser koncernens rad så att samtidiga
-- anrop köar, räknar månadens kostnad (faktisk kostnad, annars reservationen
-- för anrop som inte är avräknade) och nekar om taket skulle passeras.
-- Returnerar anropets id, eller null om budgeten inte räcker eller nödstoppet är på.
create or replace function app.reserve_ai_budget(p_company uuid, p_feature text, p_provider text, p_estimate bigint, p_run uuid)
returns uuid
language plpgsql security definer set search_path = public, app as $$
declare
  v_group uuid;
  v_ctl intelligence_control;
  v_used bigint;
  v_id uuid;
begin
  if not (p_company = any (app.allowed_companies())) then
    raise exception 'Bolaget ingår inte i anropet';
  end if;
  select group_id into v_group from company where id = p_company;
  insert into intelligence_control (group_id) values (v_group) on conflict do nothing;
  select * into v_ctl from intelligence_control where group_id = v_group for update;
  if v_ctl.paused then
    return null;
  end if;
  select coalesce(sum(coalesce(cost_ore, reserved_ore)), 0) into v_used
  from ai_call
  where group_id = v_group
    and created_at >= date_trunc('month', now())
    and status in ('reserved', 'succeeded', 'failed');
  if v_used + p_estimate > v_ctl.monthly_budget_ore then
    insert into ai_call (group_id, company_id, feature, provider, status, reserved_ore, cost_ore, run_id, error, created_by, settled_at)
    values (v_group, p_company, p_feature, p_provider, 'blocked', 0, 0, p_run, 'Månadens AI-budget räcker inte', app.current_user_id(), now());
    return null;
  end if;
  insert into ai_call (group_id, company_id, feature, provider, status, reserved_ore, run_id, created_by)
  values (v_group, p_company, p_feature, p_provider, 'reserved', p_estimate, p_run, app.current_user_id())
  returning id into v_id;
  return v_id;
end $$;

-- Avräknar ett anrop. Vid fel utan känd kostnad står reservationen kvar som kostnad,
-- eftersom leverantören kan ha debiterat anropet ändå.
create or replace function app.settle_ai_call(p_id uuid, p_status text, p_cost bigint, p_model text,
                                              p_input integer, p_output integer, p_masked integer, p_error text)
returns void
language plpgsql security definer set search_path = public, app as $$
begin
  if p_status not in ('succeeded', 'failed') then
    raise exception 'Ogiltig status';
  end if;
  update ai_call
     set status = p_status,
         cost_ore = coalesce(p_cost, reserved_ore),
         model = p_model,
         input_tokens = p_input,
         output_tokens = p_output,
         masked_items = coalesce(p_masked, 0),
         error = left(p_error, 1000),
         settled_at = now()
   where id = p_id and status = 'reserved' and company_id = any (app.allowed_companies());
end $$;

revoke all on function app.reserve_ai_budget(uuid, text, text, bigint, uuid) from public;
revoke all on function app.settle_ai_call(uuid, text, bigint, text, integer, integer, integer, text) from public;
grant execute on function app.reserve_ai_budget(uuid, text, text, bigint, uuid) to fastighet_app;
grant execute on function app.settle_ai_call(uuid, text, bigint, text, integer, integer, integer, text) to fastighet_app;

-- ---------------------------------------------------------------------
-- Behörigheter
-- ---------------------------------------------------------------------
-- automation.read: se Automation Center, körningshistorik, AI-logg och kostnader.
-- automation.manage: slå på och av, schema, nivå, ansvarig, köra manuellt, nödstopp.
insert into role_permission (role_id, permission)
select r.id, p from role r
cross join lateral unnest(case r.key
  when 'group_admin' then array['automation.read', 'automation.manage']
  when 'finance'     then array['automation.read', 'automation.manage']
  when 'manager'     then array['automation.read']
  when 'auditor'     then array['automation.read']
  else array[]::text[]
end) as p
on conflict do nothing;
