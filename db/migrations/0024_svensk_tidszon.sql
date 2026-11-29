-- "I dag" i databasen (current_date, now()::date) ska vara dagens datum i Sverige, inte i UTC.
-- Annars tror databasen mellan midnatt och klockan 01 (vintertid) eller 02 (sommartid) att det är gårdagen.
-- Sätts som standard för databasen; API:et sätter också tidszonen på varje anslutning.
do $$
begin
  execute format('alter database %I set timezone to %L', current_database(), 'Europe/Stockholm');
exception when insufficient_privilege then
  raise notice 'Kunde inte sätta tidszon på databasen (saknar behörighet). API:et sätter den per anslutning.';
end $$;
