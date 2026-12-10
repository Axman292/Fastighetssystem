-- A5 Personuppgifter (SECURITY_REVIEW 6 och 8)
--
-- Gallringen omfattar nu autogiromedgivanden, autogirofiler, inkassoärenden,
-- avbetalningsplaner och nyckelkvittenser.

-- Ett anonymiserat medgivande har inte kvar kontonummer eller personnummer.
alter table autogiro_mandate add column anonymized_at timestamptz;
alter table autogiro_mandate drop constraint autogiro_mandate_check;
alter table autogiro_mandate add constraint autogiro_mandate_check
  check (source = 'internet_bank' or anonymized_at is not null or (clearing_nr is not null and account_nr is not null and holder_id is not null));

-- Autogirofiler är underlag för betalningar och sparas lika länge som bokföringen.
-- Därefter töms innehållet (personnummer och kontonummer för alla i filen).
alter table autogiro_file add column purged_at timestamptz;

-- Egen rättighet för att ladda ner autogirofiler (personnummer och kontonummer för alla
-- betalare i filen). Koncernadministratör, ekonomi och revisor.
insert into role_permission (role_id, permission)
select r.id, 'bank_file.download' from role r
where r.key in ('group_admin', 'finance', 'auditor')
on conflict do nothing;
