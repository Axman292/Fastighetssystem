#!/usr/bin/env bash
# Säkerhetskopia av TerraMetrys databas. Alla uppgifter, även uppladdade dokument, PDF:er och
# SIE-filer, ligger i databasen, så en databaskopia är en hel kopia av systemet.
#
# Körs varje natt av cron på servern (se PRODUKTION.md):
#   15 2 * * *  /opt/terrametry/deploy/produktion/backup.sh >> /var/log/terrametry-backup.log 2>&1
#
# Kopiorna krypteras med en lösenfras (BACKUP_PASSPHRASE i .env) innan de sparas, och kan
# dessutom skickas till en lagring utanför servern med rclone (BACKUP_REMOTE, t.ex. upcloud-s3:terrametry-backup).
#
# Lokalt (utan Docker), för prov: BACKUP_DATABASE_URL=postgres://... BACKUP_DIR=/tmp/b ./backup.sh
set -euo pipefail
cd "$(dirname "$0")"
[ -f .env ] && set -a && . ./.env && set +a

DIR="${BACKUP_DIR:-$(pwd)/backup}"
KEEP_DAYS="${BACKUP_KEEP_DAYS:-35}"
STAMP="$(date +%Y-%m-%d_%H%M)"
FILE="$DIR/terrametry_$STAMP.dump"
mkdir -p "$DIR"
chmod 700 "$DIR"

if [ -n "${BACKUP_DATABASE_URL:-}" ]; then
  pg_dump --format=custom --no-owner --dbname="$BACKUP_DATABASE_URL" --file="$FILE"
else
  docker compose exec -T db pg_dump --format=custom --no-owner -U terrametry terrametry > "$FILE"
fi

# En kopia som inte går att läsa är ingen kopia: kontrollera innehållsförteckningen
if [ -n "${BACKUP_DATABASE_URL:-}" ]; then
  pg_restore --list "$FILE" > /dev/null
else
  docker compose exec -T db pg_restore --list < "$FILE" > /dev/null
fi
if [ "$(stat -c %s "$FILE")" -lt 10000 ]; then
  echo "$(date -Is) FEL: kopian $FILE är misstänkt liten" >&2
  exit 1
fi

if [ -n "${BACKUP_PASSPHRASE:-}" ]; then
  gpg --batch --yes --pinentry-mode loopback --passphrase "$BACKUP_PASSPHRASE" --symmetric --cipher-algo AES256 -o "$FILE.gpg" "$FILE"
  rm -f "$FILE"
  FILE="$FILE.gpg"
else
  echo "$(date -Is) VARNING: BACKUP_PASSPHRASE saknas i .env, kopian sparas okrypterad" >&2
fi
# Bara filnamnet i kontrollsumman, så att den går att kontrollera även när kopian flyttats
(cd "$DIR" && sha256sum "$(basename "$FILE")") > "$FILE.sha256"

if [ -n "${BACKUP_REMOTE:-}" ]; then
  rclone copy "$FILE" "$BACKUP_REMOTE/"
  rclone copy "$FILE.sha256" "$BACKUP_REMOTE/"
fi

# Gamla kopior tas bort lokalt (lagringen utanför servern har sin egen regel)
find "$DIR" -name 'terrametry_*' -mtime +"$KEEP_DAYS" -delete
echo "$(date -Is) OK: $FILE ($(du -h "$FILE" | cut -f1))"
