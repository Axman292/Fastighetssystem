-- =====================================================================
-- 0033 Uppgifter (att göra-listor) för vaktmästare och förvaltare.
--
--  * En uppgift är en sak som ska göras, en gång eller återkommande:
--    "Byt batterier i Salto-låsen" var 10:e månad, "Kontrollera soprummet"
--    varje vecka. Den kan ligga på en fastighet (och ett objekt) eller
--    vara allmän, och tilldelas en användare.
--  * När uppgiften bockas av sparas en rad i task_completion med datum,
--    vem, anteckning och ifylld checklista. Återkommande uppgifter får
--    nästa datum: utfört datum plus intervallet (eller planerat datum plus
--    intervallet om schemat ska hålla fasta dagar).
--  * Ny roll Fastighetsskötare: ser bara sina egna uppgifter och de
--    felanmälningar som tilldelats hen. Rollen saknar company.read, och
--    API:et stänger då alla vanliga sidor (ekonomi, hyresgäster, avtal ...).
-- =====================================================================

create table task (
  id                   uuid primary key default gen_random_uuid(),
  company_id           uuid not null references company(id),
  property_id          uuid,
  object_id            uuid,
  title                text not null check (length(title) between 1 and 200),
  description          text check (length(description) <= 5000),
  -- Var på fastigheten, till exempel "Entréer port 1–3"
  location             text check (length(location) <= 200),
  assignee_user_id     uuid references app_user(id),
  priority             text not null default 'normal' check (priority in ('normal', 'high')),
  -- Återkommande: var interval_count dag/vecka/månad/år. Tomt = engångsuppgift.
  interval_count       smallint check (interval_count between 1 and 366),
  interval_unit        text check (interval_unit in ('day', 'week', 'month', 'year')),
  -- done = nästa datum räknas från dagen den gjordes, due = från planerat datum (fasta dagar)
  schedule_from        text not null default 'done' check (schedule_from in ('done', 'due')),
  -- Nästa gång uppgiften ska göras. Tomt för en avklarad engångsuppgift eller utan datum.
  next_due             date,
  last_done            date,
  -- Dagar före datumet som uppgiften dyker upp i att göra-listan
  lead_days            smallint not null default 7 check (lead_days between 0 and 365),
  checklist            jsonb not null default '[]'::jsonb check (jsonb_typeof(checklist) = 'array'),
  -- Engångsuppgift som är gjord
  done                 boolean not null default false,
  active               boolean not null default true,
  created_at           timestamptz not null default now(),
  created_by           uuid,
  updated_at           timestamptz not null default now(),
  updated_by           uuid,
  unique (id, company_id),
  check ((interval_count is null) = (interval_unit is null)),
  check (not done or interval_count is null),
  foreign key (property_id, company_id) references property(id, company_id) on delete cascade,
  foreign key (object_id) references rental_object(id) on delete set null
);
create index on task (company_id, next_due);
create index on task (assignee_user_id) where active and not done;
create index on task (property_id);

create table task_completion (
  id            uuid primary key default gen_random_uuid(),
  company_id    uuid not null,
  task_id       uuid not null,
  -- Dagen arbetet gjordes
  done_date     date not null,
  -- Datumet uppgiften låg på när den bockades av
  due_date      date,
  done_by       uuid references app_user(id),
  note          text check (length(note) <= 2000),
  -- Ifylld checklista: [{ "text": ..., "done": true|false }]
  checklist     jsonb not null default '[]'::jsonb check (jsonb_typeof(checklist) = 'array'),
  -- Nästa datum som sattes när uppgiften bockades av
  next_due      date,
  created_at    timestamptz not null default now(),
  created_by    uuid,
  updated_at    timestamptz not null default now(),
  updated_by    uuid,
  unique (id, company_id),
  foreign key (task_id, company_id) references task(id, company_id) on delete cascade
);
create index on task_completion (task_id, done_date desc);

do $$
declare t text;
begin
  foreach t in array array['task', 'task_completion'] loop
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

-- Ny roll för vaktmästare och fastighetsskötare. Ingen company.read: rollen
-- når bara Mina uppgifter och Mitt konto.
insert into role (key, name, description) values
  ('caretaker', 'Fastighetsskötare', 'Vaktmästare: ser och bockar av sina egna uppgifter och felanmälningar. Ingen ekonomi eller personnummer.')
on conflict (key) do nothing;

insert into role_permission (role_id, permission)
select r.id, p from role r
cross join lateral unnest(case r.key
  when 'group_admin' then array['task.manage']
  when 'finance'     then array['task.manage']
  when 'manager'     then array['task.manage']
  when 'caretaker'   then array['task.own']
  else array[]::text[]
end) as p
on conflict do nothing;
