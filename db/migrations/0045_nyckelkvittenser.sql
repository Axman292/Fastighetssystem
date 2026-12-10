-- A9 Nycklar (SECURITY_REVIEW 20, 24, 25, 27)

-- 24: Kvittensen sparar mottagarens namn och nyckelns märkning när den skapas, så att en
-- underskriven kvittens inte ändras när kunden eller nyckelregistret ändras.
alter table key_receipt_line add column key_nr text, add column key_description text;
update key_receipt_line l set key_nr = k.key_nr, key_description = k.description from key_item k where k.id = l.key_id and l.key_nr is null;
update key_receipt r set recipient_name = coalesce(r.recipient_name, cu.name, su.name)
  from key_receipt r2
  left join customer cu on cu.id = r2.customer_id
  left join supplier su on su.id = r2.supplier_id
 where r2.id = r.id and r.recipient_name is null;

-- 25: Underskrivna kvittenser makuleras med orsak i stället för att raderas.
alter table key_receipt
  add column voided_at timestamptz,
  add column voided_by uuid references app_user(id),
  add column void_reason text,
  add constraint key_receipt_void_reason check (voided_at is null or length(trim(void_reason)) >= 3);

create or replace function app.check_key_receipt_delete() returns trigger language plpgsql as $$
begin
  if old.signed or old.voided_at is not null then
    raise exception 'En underskriven kvittens kan inte tas bort. Makulera den i stället.' using errcode = '23514';
  end if;
  return old;
end $$;
create trigger key_receipt_no_delete_signed before delete on key_receipt for each row execute function app.check_key_receipt_delete();

-- 25: Kvittensnummer återanvänds aldrig, inte heller när den senaste kvittensen tas bort.
create table key_receipt_counter (
  company_id uuid primary key references company(id),
  last_nr    integer not null
);
insert into key_receipt_counter (company_id, last_nr)
select company_id, max(receipt_nr) from key_receipt group by company_id;
alter table key_receipt_counter enable row level security;
create policy key_receipt_counter_company on key_receipt_counter
  using (company_id = any (app.allowed_companies())) with check (company_id = any (app.allowed_companies()));
grant select, insert, update on key_receipt_counter to fastighet_app;

-- 27: Egen läsbehörighet för nyckelregistret.
insert into role_permission (role_id, permission)
select r.id, 'key.read' from role r
where r.key in ('group_admin', 'finance', 'manager')
on conflict do nothing;
