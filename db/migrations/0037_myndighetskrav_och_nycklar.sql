-- =====================================================================
-- 0037 Myndighetskrav: ursprungligt bevakningsdatum (SECURITY_REVIEW 22),
--      och spärr mot fler återlämnade nycklar än utlämnade (19).
--
-- När den enda kontrollen på ett krav togs bort behölls kravets nästa datum,
-- som redan hade flyttats fram av den borttagna kontrollen. En lagstadgad
-- kontroll (t.ex. OVK) kunde då se ut att vara gjord fast den inte var det.
--
-- initial_next_due sparar kravets bevakningsdatum så länge kravet saknar
-- kontroller, och återställs när den sista kontrollen tas bort.
-- =====================================================================

alter table compliance_item add column initial_next_due date;

-- Krav utan kontroller: nuvarande datum är det ursprungliga.
-- Krav med kontroller: det ursprungliga datumet är okänt och lämnas tomt. Tas den sista
-- kontrollen bort blir kravet då förfallet i dag, så att det syns i stället för att glömmas.
update compliance_item i set initial_next_due = i.next_due
 where not exists (select 1 from compliance_inspection c where c.item_id = i.id);

create or replace function app.compliance_initial_due() returns trigger
language plpgsql as $$
begin
  if not exists (select 1 from compliance_inspection where item_id = new.id) then
    new.initial_next_due := new.next_due;
  end if;
  return new;
end $$;

create trigger compliance_item_initial_due before insert or update of next_due on compliance_item
  for each row execute function app.compliance_initial_due();

-- =====================================================================
-- Nyckelregistret (SECURITY_REVIEW 19): återlämnat och borttappat får aldrig
-- överstiga det utlämnade antalet på kvittensraden, även vid fel i koden.
-- =====================================================================

create or replace function app.check_key_return_limit() returns trigger
language plpgsql as $$
declare
  v_out integer;
  v_back integer;
begin
  select count into v_out from key_receipt_line where id = new.line_id for update;
  select coalesce(sum(count), 0) into v_back from key_return where line_id = new.line_id;
  if v_back > v_out then
    raise exception 'Fler nycklar återlämnade eller borttappade (%) än utlämnade (%)', v_back, v_out using errcode = '23514';
  end if;
  return null;
end $$;

create constraint trigger key_return_limit after insert or update on key_return
  deferrable initially immediate for each row execute function app.check_key_return_limit();
