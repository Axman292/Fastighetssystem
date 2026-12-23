#!/usr/bin/env bash
# Körs varje natt av Render (terrametry-drift-backup):
#   1. kopierar databasen, krypterar kopian och lägger den i Cloudflare R2 (EU), utanför Render,
#   2. hämtar tillbaka samma kopia och läser in den i en tillfällig databas inne i jobbet,
#   3. kontrollerar att innehållet finns och går ihop, och tar därefter bort kopior äldre än 35 dagar.
# Går något fel avslutas jobbet med fel, och Render mejlar.
set -euo pipefail
cd "$(dirname "$0")"

for v in BACKUP_DATABASE_URL BACKUP_PASSPHRASE R2_ENDPOINT R2_ACCESS_KEY_ID R2_SECRET_ACCESS_KEY R2_BUCKET; do
  [ -n "${!v:-}" ] || { echo "FEL: $v saknas under Environment. Ingen säkerhetskopia togs." >&2; exit 1; }
done

export RCLONE_CONFIG=/dev/null
export RCLONE_CONFIG_LAGER_TYPE=s3
export RCLONE_CONFIG_LAGER_PROVIDER="${R2_PROVIDER:-Cloudflare}"
export RCLONE_CONFIG_LAGER_REGION=auto
export RCLONE_CONFIG_LAGER_ENDPOINT="$R2_ENDPOINT"
export RCLONE_CONFIG_LAGER_ACCESS_KEY_ID="$R2_ACCESS_KEY_ID"
export RCLONE_CONFIG_LAGER_SECRET_ACCESS_KEY="$R2_SECRET_ACCESS_KEY"
# Nyckeln gäller bara en hink och får inte skapa nya
export RCLONE_CONFIG_LAGER_NO_CHECK_BUCKET=true
export BACKUP_REMOTE="lager:$R2_BUCKET"

work="$(mktemp -d)"
prov_pg="$(mktemp -d)"
cleanup() {
  gosu postgres pg_ctl -D "$prov_pg/data" -m immediate stop >/dev/null 2>&1 || true
  rm -rf "$work" "$prov_pg"
}
trap cleanup EXIT

export BACKUP_DIR="$work/kopia"
./produktion/backup.sh
name="$(basename "$(ls "$BACKUP_DIR"/*.gpg)")"

# Prova det som faktiskt ligger i lagringen, inte den lokala filen
mkdir "$work/hamtad"
rclone copy "$BACKUP_REMOTE/$name" "$work/hamtad/"
rclone copy "$BACKUP_REMOTE/$name.sha256" "$work/hamtad/"

chown postgres "$prov_pg"
gosu postgres initdb -D "$prov_pg/data" --auth=trust --encoding=UTF8 --locale=C.UTF-8 >/dev/null
gosu postgres pg_ctl -D "$prov_pg/data" -w -l "$prov_pg/logg" \
  -o "-c listen_addresses=127.0.0.1 -c port=5499 -c unix_socket_directories=$prov_pg" start >/dev/null
PROV_ADMIN_URL="postgres://postgres@127.0.0.1:5499/postgres" ./produktion/aterstall-prov.sh "$work/hamtad/$name"

rclone delete "$BACKUP_REMOTE" --include 'terrametry_*' --min-age "${BACKUP_KEEP_DAYS:-35}d"
echo "KLART: $name är sparad utanför Render och provläst."
