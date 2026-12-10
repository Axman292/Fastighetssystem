-- =====================================================================
-- 0036 Spärrlista för e-post.
--
-- Adresser och domäner som aldrig får ta emot e-post från systemet, oavsett
-- tillåtelselistan i testmiljön (EMAIL_ALLOWLIST). Kontrolleras i backend före
-- varje utskick (apps/api/src/billing/email-guard.ts), även kopia, dold kopia,
-- massutskick, nya försök och schemalagda jobb.
--
-- Gäller hela installationen (inte per bolag), eftersom en spärr ska gälla
-- alla bolag. Bara koncernadministratören kan ändra listan.
-- =====================================================================

create table email_blocklist (
  id          uuid primary key default gen_random_uuid(),
  -- Exakt adress (namn@domän.se) eller hel domän (@domän.se), alltid i gemener.
  pattern     text not null unique
              check (pattern = lower(trim(pattern)) and length(pattern) between 4 and 200
                     and pattern ~ '^[^@\s]*@[^@\s]+\.[^@\s]+$'),
  reason      text check (length(reason) <= 300),
  created_at  timestamptz not null default now(),
  created_by  uuid
);

-- Appens roll får läsa listan. Ändringar görs med systemanslutningen efter kontroll av koncernadmin.
grant select on email_blocklist to fastighet_app;
