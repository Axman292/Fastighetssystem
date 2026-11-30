-- =====================================================================
-- 0029 Färg och kortnamn per bolag.
--
-- Gör det lätt att se vilket bolag man arbetar i: bolagsväljaren, en färgad
-- list överst på varje sida och bolagsmärket visar bolagets färg och kortnamn.
-- Färgen är en nyckel ur en fast palett (värdena finns i webbens globals.css,
-- med egna nyanser för ljust och mörkt läge).
-- =====================================================================

alter table company
  add column short_name text check (short_name is null or char_length(short_name) between 1 and 20),
  add column color text check (color is null or color in
    ('gron', 'terrakotta', 'skiffer', 'guld', 'rosa', 'petrol', 'oliv', 'grafit'));

-- Befintliga bolag får var sin färg i namnordning inom koncernen.
with ordered as (
  select id, row_number() over (partition by group_id order by name) - 1 as n from company
)
update company c
   set color = (array['gron', 'terrakotta', 'skiffer', 'guld', 'rosa', 'petrol', 'oliv', 'grafit'])[(o.n % 8) + 1]
  from ordered o
 where o.id = c.id;

-- Kortnamn som används i vardagen för koncernens bolag. Kan ändras under Bolag.
update company set short_name = 'PDF' where short_name is null and name ilike 'P Dahlqvist Förvaltning%';
update company set short_name = 'Hemporten' where short_name is null and name ilike '%Hemporten%';
update company set short_name = 'Hardebergabanan' where short_name is null and name ilike '%Hardebergabanan%';
update company set short_name = 'PD Development' where short_name is null and name ilike 'P Dahlqvist Development%';
update company set short_name = 'More Västra Hamnen' where short_name is null and name ilike 'The More Hotel Västra Hamnen%';
update company set short_name = 'More Hotel' where short_name is null and name ilike 'The More Hotel AB%';
