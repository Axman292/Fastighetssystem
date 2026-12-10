-- =====================================================================
-- 0041 Avsändarnamn i e-post per bolag.
--
-- Avier, fakturor och påminnelser skickas från en gemensam adress
-- (MAIL_FROM, till exempel avier@terrametry.se). Namnet som syns i
-- mottagarens inkorg är bolagets namn, eller det namn som anges här.
-- Tomt = bolagets namn. Svaren går till bolagets fakturamejl.
-- =====================================================================

alter table company
  add column email_sender_name text check (email_sender_name is null or char_length(email_sender_name) between 1 and 70);
