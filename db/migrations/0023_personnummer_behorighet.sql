-- Personnummer visas bara för roller som behöver dem. Attestant och läsbehörig ser dem maskerade
-- (ÅÅÅÅMMDD-****). Organisationsnummer visas för alla.
insert into role_permission (role_id, permission)
select r.id, 'customer.personal_id.read' from role r
where r.key in ('group_admin', 'finance', 'manager', 'auditor')
on conflict do nothing;
