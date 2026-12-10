-- A10 Myndighetskrav (SECURITY_REVIEW 26): underskrivna kontroller och deras protokoll
-- kan inte raderas. En felregistrerad underskriven kontroll makuleras med orsak och
-- finns kvar i historiken. Kontrollhistoriken raderas inte heller med fastigheten.

alter table compliance_inspection
  add column voided_at   timestamptz,
  add column voided_by   uuid references app_user(id),
  add column void_reason text,
  add constraint compliance_inspection_void_reason check (voided_at is null or length(trim(coalesce(void_reason, ''))) > 0);

-- Kontroller följer inte längre med när ett krav eller en fastighet tas bort.
-- (Ett krav med kontroller kan redan i dag inte tas bort i appen; nu stoppar databasen också.)
alter table compliance_inspection drop constraint compliance_inspection_item_id_company_id_fkey;
alter table compliance_inspection add constraint compliance_inspection_item_id_company_id_fkey
  foreign key (item_id, company_id) references compliance_item(id, company_id) on delete restrict;

create function app.check_compliance_inspection_delete() returns trigger language plpgsql as $$
begin
  if old.signed_at is not null then
    raise exception 'En underskriven kontroll kan inte tas bort. Makulera den i stället, så finns den kvar i historiken.'
      using errcode = '23514';
  end if;
  return old;
end $$;
create trigger compliance_inspection_no_delete_signed before delete on compliance_inspection
  for each row execute function app.check_compliance_inspection_delete();

-- Protokoll och intyg på en underskriven kontroll får inte raderas.
create function app.check_compliance_document_delete() returns trigger language plpgsql as $$
begin
  if old.entity_type = 'compliance_inspection'
     and exists (select 1 from compliance_inspection x where x.id = old.entity_id and x.signed_at is not null) then
    raise exception 'Dokument på en underskriven kontroll kan inte tas bort.' using errcode = '23514';
  end if;
  return old;
end $$;
create trigger document_no_delete_signed_inspection before delete on document
  for each row when (old.entity_type = 'compliance_inspection')
  execute function app.check_compliance_document_delete();

-- Makulerade kontroller räknas inte i anmärkningar att åtgärda
drop index if exists compliance_inspection_company_id_idx;
create index compliance_inspection_open_remarks_idx on compliance_inspection (company_id)
  where result <> 'approved' and remedied_at is null and voided_at is null;
