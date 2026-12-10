-- Spärren mot gissningsförsök (inloggning, glömt lösenord, Mina sidor, publika formulär)
-- räknas i databasen i stället för i minnet. Den gäller då även efter omstart och
-- delas mellan flera serverprocesser (SECURITY_REVIEW 13).
-- Nyckeln sparas som hash, så tabellen innehåller inga e-postadresser eller IP-adresser
-- i klartext. Rader äldre än ett dygn tas bort automatiskt.
create table rate_limit_hit (
  key_hash text not null,
  hit_at timestamptz not null default now()
);
create index rate_limit_hit_key_idx on rate_limit_hit (key_hash, hit_at);
create index rate_limit_hit_at_idx on rate_limit_hit (hit_at);
