-- =====================================================================
-- 0022 Avisering av flera månader: kvartal, halvår, år eller egen period.
--
-- En körning kan nu avisera en vald period i stället för en månad.
-- Avierna skapas antingen som en avi per månad (separate) eller som en
-- samlad faktura för hela perioden med en rad per månad (combined).
-- Vanliga månadskörningar fungerar som tidigare (period_kind = 'month').
-- =====================================================================

alter table billing_run
  add column period_kind        text not null default 'month'
    check (period_kind in ('month','quarter','half_year','year','custom')),
  add column period_from        date,                    -- vald period; null = månadskörning enligt avtalens intervall
  add column period_to          date,
  add column invoice_mode       text not null default 'separate'
    check (invoice_mode in ('separate','combined')),
  add column payment_terms_days integer check (payment_terms_days between 0 and 365), -- null = enligt avtal och kund
  add column customer_ids       uuid[],                  -- null = alla hyresgäster
  add column auto_send          boolean not null default false, -- godkänn och skicka direkt om inga fel eller varningar
  add column auto_result        text,                    -- varför en automatisk körning stannade för granskning
  add constraint billing_run_period_check check (
    (period_kind = 'month' and period_from is null and period_to is null)
    or (period_kind <> 'month' and period_from is not null and period_to is not null
        and extract(day from period_from) = 1
        and period_to = (date_trunc('month', period_to) + interval '1 month - 1 day')::date
        and period_to >= period_from
        and period_to < period_from + interval '24 months')
  );
