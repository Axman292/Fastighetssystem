# TerraMetry i produktion: steg för steg

Den här guiden sätter upp TerraMetry på en egen server, till exempel hos UpCloud i Stockholm.
Allt som behövs finns i den här mappen. Ingenting här köper eller skapar en server: det gör du själv
när ni bestämt er, eftersom det kostar pengar.

**Två miljöer, helt åtskilda:**

| | Testmiljö | Produktion |
|---|---|---|
| Var | Render (gratis) + Neon, Frankfurt | Egen server (t.ex. UpCloud Stockholm) |
| Data | Bara påhittade | Riktiga hyresgäster |
| Hemligheter | Under Environment i Render | Filen `.env` på servern |
| Uppdateras | Automatiskt vid varje ändring på `main` | När du kör uppdateringen (steg 7) |

Hemligheterna (lösenord och nycklar) är **olika** i de två miljöerna. Kopiera aldrig från testmiljön.
Skriv dem aldrig i chatten, i e-post eller i GitHub.

## Det som ingår

| Fil | Vad den gör |
|---|---|
| `../../Dockerfile` | Bygger TerraMetry (API och webb) till en container |
| `docker-compose.yml` | Startar TerraMetry, databasen (PostgreSQL 17) och Caddy, som ger https |
| `Caddyfile` | https-certifikat som förnyas automatiskt, säkerhetsrubriker, åtkomstlogg |
| `env.exempel` | Mall för hemligheterna och inställningarna i `.env` |
| `backup.sh` | Säkerhetskopia av databasen varje natt, krypterad, gamla tas bort efter 35 dagar |
| `aterstall-prov.sh` | Läser in en kopia i en tom provdatabas och kontrollerar att allt finns och går ihop |

Alla uppgifter, även uppladdade dokument, PDF:er och SIE-filer, ligger i databasen.
En databaskopia är därför en hel kopia av systemet.

## 1. Skaffa servern (kostar pengar: bara när ni bestämt er)

1. Skapa ett konto hos UpCloud och välj zonen **Stockholm (se-sto1)**.
2. Skapa en server: **Ubuntu 24.04**, minst **2 GB minne och 2 processorer** (räcker för koncernens bolag).
   Kontrollera priset på upcloud.com innan du godkänner. Det tidigare förslaget räknade med ungefär 300–500 kr i månaden.
3. Välj inloggning med **SSH-nyckel**, inte lösenord.
4. Slå på UpClouds egna ögonblicksbilder (backup) för servern, som ett extra skydd.

## 2. Peka domänen på servern

Hos den som har hand om terrametry.se: lägg en **A-post** för till exempel `app.terrametry.se`
som pekar på serverns IP-adress. Det tar oftast några minuter.

## 3. Förbered servern

Logga in på servern (UpCloud visar kommandot, ungefär `ssh root@<ip-adress>`) och kör:

```bash
apt update && apt upgrade -y
apt install -y docker.io docker-compose-v2 git gnupg unattended-upgrades ufw
# Bara ssh, http och https in. Databasen nås aldrig från internet.
ufw allow 22 && ufw allow 80 && ufw allow 443 && ufw --force enable
git clone https://github.com/Axman292/Fastighetssystem.git /opt/terrametry
```

## 4. Fyll i hemligheterna

```bash
cd /opt/terrametry/deploy/produktion
cp env.exempel .env
chmod 600 .env
openssl rand -hex 32   # kör tre gånger: ett värde var till POSTGRES_PASSWORD, AUTH_SECRET och APP_SECRET_KEY
nano .env
```

Fyll i `DOMAIN`, `APP_URL`, `PUBLIC_URL`, de tre slumpvärdena, `SEED_ADMIN_PASSWORD` och Brevo-uppgifterna.
Lägg också till en rad `BACKUP_PASSPHRASE=` med en lång lösenfras. **Spara lösenfrasen och `AUTH_SECRET`
på ett säkert ställe utanför servern** (t.ex. en lösenordshanterare): utan lösenfrasen går kopiorna inte att läsa.

Under parallellkörningen med Hogia står `EMAIL_ALLOWLIST_ONLY=true`, så att bara era egna adresser får riktig e-post.

## 5. Starta

```bash
cd /opt/terrametry/deploy/produktion
docker compose up -d --build
docker compose ps        # alla tre ska stå "running", app ska bli "healthy" inom någon minut
```

Öppna `https://app.terrametry.se`. Logga in som `admin@example.se` med `SEED_ADMIN_PASSWORD`. Gör sedan direkt:

1. Administration → Användare: bjud in dig själv med din riktiga adress och ge dig koncernadministratör.
2. Logga in som dig själv, slå på tvåstegsverifiering och spärra `admin@example.se`.

API:et vägrar starta om `AUTH_SECRET`, `APP_SECRET_KEY` eller `APP_URL` saknas, så ett glömt värde syns direkt
i `docker compose logs app`.

## 6. Säkerhetskopior och återställningsprov

Lägg in den nattliga kopian (kl. 02.15):

```bash
crontab -e
# lägg till raden:
15 2 * * * /opt/terrametry/deploy/produktion/backup.sh >> /var/log/terrametry-backup.log 2>&1
```

Kopiorna hamnar i `deploy/produktion/backup/`. För att också ha dem **utanför servern** (rekommenderas):
skapa en Object Storage-hink hos UpCloud, installera `rclone`, kör `rclone config` och sätt
`BACKUP_REMOTE=<namn>:<hink>` i `.env`.

**Återställningsprov, minst en gång i månaden** (rör aldrig den riktiga databasen):

```bash
cd /opt/terrametry/deploy/produktion
./aterstall-prov.sh backup/$(ls -t backup | grep -v sha256 | head -1)
```

Provet ska sluta med "Reskontran går ihop: JA" och "Återställningsprovet lyckades".

**Om något gått riktigt fel** och databasen måste läsas tillbaka: be om hjälp först. Kort version:
stoppa appen (`docker compose stop app`), läs in kopian i databasen `terrametry` med `pg_restore --clean`,
starta appen igen.

## 7. Uppdatera till en ny version

```bash
cd /opt/terrametry/deploy/produktion
./backup.sh                         # alltid en färsk kopia först
git -C /opt/terrametry pull
docker compose up -d --build        # databasen uppdateras automatiskt vid start
docker compose ps
```

Gå tillbaka till förra versionen: `git -C /opt/terrametry checkout <förra versionen>` och `docker compose up -d --build`.
Har uppdateringen ändrat databasen behövs dessutom kopian från första raden.

## 8. Övervakning och loggar

- **Är den uppe?** Containern kontrollerar sig själv var 30:e sekund via `/api/health` (webb → API → databas)
  och startas om automatiskt om den stannar. Lägg dessutom upp en gratis extern bevakning (t.ex. UptimeRobot)
  mot `https://app.terrametry.se/api/health` som mejlar dig om den slutar svara.
- **Loggar:** `docker compose logs --tail 200 app` (fel och varningar), `docker compose logs db`.
  Loggarna roteras automatiskt (högst 200 MB för appen). Åtkomstloggen ligger i Caddys datavolym.
- **Säkerhetskopiorna:** `tail /var/log/terrametry-backup.log` ska visa "OK" för varje natt.
- **Disk:** `df -h /` bör ha minst 20 % ledigt.
- **Säkerhetsuppdateringar** av Ubuntu installeras automatiskt (`unattended-upgrades`).

## Alternativ: betald Render i Frankfurt

Samma `Dockerfile` fungerar på Render (tjänst av typen Docker). Databasen blir då Renders egen PostgreSQL
eller Neon med daglig backup. Hemligheterna läggs under Environment i en **ny** Render-tjänst, inte i testmiljöns.
`backup.sh` och `aterstall-prov.sh` kan köras från valfri dator med `BACKUP_DATABASE_URL` respektive
`PROV_ADMIN_URL` (se kommentarerna i skripten).

## Prövat innan leverans (lokalt, december 2026)

- Containern byggd från `Dockerfile` och startad med en tom PostgreSQL 17: databasen migrerades, `/api/health` svarade,
  inloggningen fungerade och API:et vägrade starta utan hemligheterna.
- `backup.sh` och `aterstall-prov.sh` körda mot en testdatabas med en hel testmånad: kopian krypterades,
  lästes tillbaka och reskontran gick ihop.
- Ingenting är prövat på en riktig server ännu. Det görs i steg 1–6 när servern finns.
