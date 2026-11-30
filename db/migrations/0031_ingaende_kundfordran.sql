-- =====================================================================
-- 0031 Ingående kundfordran från det tidigare systemet.
--
-- När obetalda avier läses in från Hogia DinHyresvärd (eller ett annat
-- system) finns de redan i det gamla systemets bokföring och momsredovisning.
-- De ska därför kunna betalas, påminnas och visas i reskontran här, men
-- aldrig bokföras en gång till eller räknas som ny avisering eller moms.
--
-- legacy = true på en faktura: avin kommer från det tidigare systemet.
-- legacy = true på en betalning: den del av en avi som redan var betald i
-- det tidigare systemet, eller ett tillgodohavande som fanns där. Senare
-- betalningar som kommer in hit på en sådan avi är vanliga betalningar och
-- bokförs som vanligt (bank mot kundfordran).
-- =====================================================================

alter table invoice add column legacy boolean not null default false;
alter table payment add column legacy boolean not null default false;

comment on column invoice.legacy is 'Inläst från tidigare system som ingående kundfordran. Bokförs inte och räknas inte i aviseringsjournal eller moms.';
comment on column payment.legacy is 'Betalning eller tillgodohavande från tidigare system. Bokförs inte.';
