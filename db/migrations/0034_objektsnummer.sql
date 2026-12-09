-- =====================================================================
-- 0034 Logiska objektsnummer.
--
--  * Objektsnummer kan bytas i ett svep (Objekt → Byt objektsnummer),
--    till exempel 10022 → BANK-1001 och 10030 → BANK-P01.
--  * Varje byte sparas i rental_object_nr_history av en trigger, både vid
--    massbyte och när ett nummer ändras på objektets sida. Det gamla numret
--    visas som "Tidigare nr", går att söka på och används av importen så att
--    filer från Hogia med de gamla numren fortfarande hittar rätt objekt.
--  * property.short_code är fastighetens kortnamn i numren (BANK, FINN).
--  * Unikheten för objektsnummer blir uppskjutbar så att två objekt kan
--    byta nummer med varandra i samma transaktion.
-- =====================================================================

alter table property add column short_code text
  check (short_code ~ '^[A-Z0-9ÅÄÖ]{1,10}$');

alter table rental_object drop constraint rental_object_company_id_object_nr_key;
alter table rental_object add constraint rental_object_company_id_object_nr_key
  unique (company_id, object_nr) deferrable initially immediate;

create table rental_object_nr_history (
  id             uuid primary key default gen_random_uuid(),
  company_id     uuid not null,
  object_id      uuid not null,
  old_nr         text not null,
  new_nr         text not null,
  changed_at     timestamptz not null default now(),
  changed_by     uuid,
  foreign key (object_id, company_id) references rental_object(id, company_id) on delete cascade
);
create index on rental_object_nr_history (object_id, changed_at desc);
create index on rental_object_nr_history (company_id, old_nr);

grant select, insert on rental_object_nr_history to fastighet_app;
alter table rental_object_nr_history enable row level security;
create policy company_isolation on rental_object_nr_history
  using (company_id = any (app.allowed_companies()))
  with check (company_id = any (app.allowed_companies()));

create or replace function app.log_object_nr() returns trigger
language plpgsql as $$
begin
  insert into rental_object_nr_history (company_id, object_id, old_nr, new_nr, changed_by)
  values (new.company_id, new.id, old.object_nr, new.object_nr, app.current_user_id());
  return new;
end $$;

create trigger rental_object_nr_log after update of object_nr on rental_object
  for each row when (old.object_nr is distinct from new.object_nr)
  execute function app.log_object_nr();
