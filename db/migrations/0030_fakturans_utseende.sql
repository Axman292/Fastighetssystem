-- =====================================================================
-- 0030 Fakturans utseende per bolag.
--
-- Logotyp överst till vänster, accentfärg, kontaktuppgifter och ett
-- meddelande som skrivs på alla avier och fakturor. Gäller hyresavier,
-- fakturor, kreditfakturor, påminnelser, kontoutdrag och andra brev som
-- systemet skapar som PDF. Betalningsuppgifterna (bankgiro, OCR, belopp,
-- förfallodatum) ser alltid likadana ut och går inte att ändra bort.
--
-- Själva bilden ligger i en egen tabell så att den inte följer med varje
-- gång bolagslistan läses och inte kopieras in i ändringsloggen.
-- =====================================================================

alter table company
  -- 'company' = bolagets färg, 'none' = svartvit, en nyckel ur paletten eller en egen färg (#rrggbb)
  add column invoice_accent text not null default 'company' check (invoice_accent ~ '^(company|none|gron|terrakotta|skiffer|guld|rosa|petrol|oliv|grafit|#[0-9a-f]{6})$'),
  add column invoice_logo_size text not null default 'medium' check (invoice_logo_size in ('small', 'medium', 'large')),
  -- Bolagsnamnet skrivs under logotypen. Stängs av när namnet redan finns i logotypen.
  add column invoice_show_name boolean not null default true,
  add column invoice_phone text check (invoice_phone is null or char_length(invoice_phone) <= 40),
  add column invoice_website text check (invoice_website is null or char_length(invoice_website) <= 100),
  -- Skrivs på varje hyresavi och faktura som inte har ett eget meddelande
  add column invoice_message text check (invoice_message is null or char_length(invoice_message) <= 600),
  -- Filnamn och tid för logotypen, så att byten syns i ändringsloggen
  add column invoice_logo_name text,
  add column invoice_logo_updated_at timestamptz;

create table company_logo (
  company_id   uuid primary key references company(id),
  mime_type    text not null check (mime_type in ('image/png', 'image/jpeg')),
  width        integer not null check (width > 0),
  height       integer not null check (height > 0),
  content      bytea not null,
  updated_at   timestamptz not null default now()
);

grant select, insert, update, delete on company_logo to fastighet_app;
alter table company_logo enable row level security;
create policy company_isolation on company_logo
  using (company_id = any (app.allowed_companies()))
  with check (company_id = any (app.allowed_companies()));
