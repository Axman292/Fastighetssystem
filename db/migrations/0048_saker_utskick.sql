-- Säkra utskick (granskning 2026-12, G-05). Ett utskick reserveras och sparas som 'sending'
-- innan mejlet lämnar systemet. Avbryts servern mitt i ett utskick syns det då att det är
-- osäkert om mejlet kom fram, i stället för att samma avi skickas en gång till.
alter table invoice_delivery drop constraint invoice_delivery_status_check,
  add constraint invoice_delivery_status_check check (status in ('queued','sending','sent','test','failed')),
  add column claimed_at timestamptz;
alter table reminder drop constraint reminder_status_check,
  add constraint reminder_status_check check (status in ('queued','sending','sent','test','failed','printed')),
  add column claimed_at timestamptz;
alter table message_recipient drop constraint message_recipient_status_check,
  add constraint message_recipient_status_check check (status in ('queued','sending','sent','test','failed','skipped')),
  add column claimed_at timestamptz;

create index on invoice_delivery (claimed_at) where status = 'sending';
create index on reminder (claimed_at) where status = 'sending';
create index on message_recipient (claimed_at) where status = 'sending';

-- Avtalets slutdatum före en uppsägning, så att en återkallad uppsägning av ett tidsbestämt
-- avtal inte gör det till ett avtal tills vidare (granskning 2026-12, G-16).
alter table contract add column end_date_before_termination date;
