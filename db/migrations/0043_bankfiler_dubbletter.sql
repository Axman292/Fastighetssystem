-- A4 Bankfiler (SECURITY_REVIEW 4 och 5)
--
-- Gemensamt externt id på betalningar. Samma inbetalning från banken eller samma
-- autogirodragning kan bara bokas en gång, oavsett vilken fil den kommer från.
--   bank:<bankens transaktionsreferens>          (BgMax-serie, camt AcctSvcrRef/TxId/NtryRef)
--   ag:<betalarnummer>:<referens>:<datum>:<öre>  (autogirodragning från Bankgirot)

alter table payment add column external_id text check (external_id is null or length(external_id) between 3 and 200);

create unique index payment_external_id_once on payment (company_id, external_id) where external_id is not null;

-- Befintliga bankbetalningar får sitt id i efterhand. Bankens referens är redan unik
-- per bolag genom indexet bank_transaction_once, så detta kan inte krocka.
update payment p
   set external_id = 'bank:' || t.bgc_serial
  from bank_transaction t
 where t.id = p.bank_transaction_id and t.bgc_serial is not null and p.external_id is null;
