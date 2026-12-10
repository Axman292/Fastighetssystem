-- =====================================================================
-- 0038 Snabbare fakturasaldo (QA fas 9, prestanda).
--
-- Vyn invoice_balance räknade betalt och krediterat med korrelerade
-- delfrågor som upprepades för varje kolumn som använde dem. En fråga som
-- läste balance_ore fyra gånger gjorde då 16 delfrågor per faktura.
-- Med 5 700 fakturor tog reskontrans summering 1,1 s och startsidan 2,1 s.
--
-- Nu räknas betalt och krediterat en gång per faktura med LATERAL, som
-- fortfarande använder index när en enskild faktura eller kund läses.
-- Samma kolumner och samma resultat; bara beräkningssättet ändras.
-- =====================================================================

create or replace view invoice_balance with (security_invoker = true) as
select i.id as invoice_id,
       i.company_id,
       i.total_ore,
       coalesce(p.s, 0)::bigint as paid_ore,
       coalesce(c.s, 0)::bigint as credited_ore,
       case when i.kind = 'credit_note' or i.status <> 'issued' then 0
            else i.total_ore - coalesce(p.s, 0) - coalesce(c.s, 0) end::bigint as balance_ore
from invoice i
left join lateral (select sum(a.amount_ore) as s from payment_allocation a where a.invoice_id = i.id) p on true
left join lateral (select -sum(x.total_ore) as s from invoice x where x.credits_invoice_id = i.id and x.status = 'issued') c on true;

-- Startsidans diagram filtrerar på datum.
create index if not exists payment_company_payment_date_idx on payment (company_id, payment_date);
