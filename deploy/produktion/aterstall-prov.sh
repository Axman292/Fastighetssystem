#!/usr/bin/env bash
# Återställningsprov: läser in en säkerhetskopia i en TOM provdatabas och kontrollerar att den
# fungerar. Rör aldrig den riktiga databasen. Kör minst en gång i månaden (se PRODUKTION.md).
#
#   ./aterstall-prov.sh backup/terrametry_2027-01-31_0215.dump[.gpg]
#
# Lokalt (utan Docker): PROV_ADMIN_URL=postgres://postgres@localhost:5432/postgres ./aterstall-prov.sh fil
set -euo pipefail
cd "$(dirname "$0")"
[ -f .env ] && set -a && . ./.env && set +a

SRC="${1:?Ange säkerhetskopian som ska provas}"
PROV="terrametry_aterstallningsprov"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

if [ -f "$SRC.sha256" ]; then (cd "$(dirname "$SRC")" && sha256sum --check --quiet "$(basename "$SRC").sha256"); fi
DUMP="$SRC"
if [[ "$SRC" == *.gpg ]]; then
  gpg --batch --quiet --pinentry-mode loopback --passphrase "${BACKUP_PASSPHRASE:?BACKUP_PASSPHRASE saknas}" -d -o "$TMP/prov.dump" "$SRC"
  DUMP="$TMP/prov.dump"
fi

if [ -n "${PROV_ADMIN_URL:-}" ]; then
  psqlp() { psql "$PROV_ADMIN_URL" -v ON_ERROR_STOP=1 -qAt "$@"; }
  psqlx() { psql "${PROV_ADMIN_URL%/*}/$PROV" -v ON_ERROR_STOP=1 -qAt "$@"; }
  restore() { pg_restore --no-owner --exit-on-error --dbname="${PROV_ADMIN_URL%/*}/$PROV" "$DUMP"; }
else
  psqlp() { docker compose exec -T db psql -U terrametry -d postgres -v ON_ERROR_STOP=1 -qAt "$@"; }
  psqlx() { docker compose exec -T db psql -U terrametry -d "$PROV" -v ON_ERROR_STOP=1 -qAt "$@"; }
  restore() { docker compose exec -T db pg_restore --no-owner --exit-on-error -U terrametry -d "$PROV" < "$DUMP"; }
fi

psqlp -c "drop database if exists $PROV with (force)"
# Roller finns per server, inte per databas: provdatabasen behöver appens roll för behörigheterna
psqlp -c "do \$\$ begin if not exists (select 1 from pg_roles where rolname = 'fastighet_app') then create role fastighet_app nologin; end if; end \$\$"
psqlp -c "create database $PROV"
restore

echo "Återställd kopia: $SRC"
BOLAG="$(psqlx -c 'select count(*) from company')"
RESULTAT="$(psqlx -F ' ' <<'SQL'
select 'Senaste migrering:', max(name) from schema_migrations;
select 'Bolag:', count(*) from company;
select 'Hyresgäster:', count(*) from customer;
select 'Avtal:', count(*) from contract;
select 'Fakturor:', count(*), 'senaste fakturadatum', coalesce(max(invoice_date)::text, '-') from invoice;
select 'Inbetalningar:', count(*), 'senaste', coalesce(max(payment_date)::text, '-') from payment;
select 'Dokument:', count(*), 'MB', round(coalesce(sum(length(content)), 0) / 1048576.0, 1) from document_content;
-- Pengarna ska gå ihop även i kopian: reskontran = fakturor − fördelade betalningar
select case when (select coalesce(sum(balance_ore),0) from invoice_balance)
              = (select coalesce(sum(total_ore),0) from invoice where status = 'issued')
                - (select coalesce(sum(amount_ore),0) from payment_allocation)
            then 'Reskontran går ihop: JA' else 'Reskontran går ihop: NEJ (undersök!)' end;
SQL
)"
echo "$RESULTAT"
psqlp -c "drop database $PROV with (force)"
if [ "$BOLAG" -lt 1 ]; then
  echo "$(date -Is) FEL: kopian innehåller inga bolag." >&2
  exit 1
fi
if ! grep -q "Reskontran går ihop: JA" <<< "$RESULTAT"; then
  echo "$(date -Is) FEL: kopian gick att läsa in, men reskontran går inte ihop." >&2
  exit 1
fi
echo "$(date -Is) Återställningsprovet lyckades. Provdatabasen är borttagen."
