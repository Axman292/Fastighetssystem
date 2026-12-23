# Driften på Render (Frankfurt)

Den riktiga driften av TerraMetry, vald av ägaren i december 2026. Här finns riktiga hyresgäster.

| | Testmiljö | Drift |
|---|---|---|
| Fil | `render.yaml` i roten | `deploy/render/render.yaml` |
| Adress | fastighetssystem-test.onrender.com | app.terrametry.se |
| Databas | Neon, gratis | Render PostgreSQL 17, nås bara inifrån Render |
| Data | Bara påhittade | Riktiga |
| Uppdateras | Automatiskt vid varje sammanslagning till `main` | Bara för hand |

Hemligheter skrivs aldrig i chatten, i e-post eller i GitHub, och är aldrig samma i de två miljöerna.

## Skydd som är på från start

- **Utskicksspärr.** `EMAIL_ALLOWLIST_ONLY=true`: bara adresserna i `EMAIL_ALLOWLIST` får e-post. Inga SMS (`SMS_PROVIDER` saknas).
  API:et startar inte om värdet saknas eller är felstavat.
- **Inga påhittade data.** `MILJO=drift` stoppar starten om `DEMO_DATA` eller `TEST_COMPANY_DATA` är på.
- **Tvåstegsverifiering** krävs för alla användare, och den första administratören är en riktig adress.
- **Banken** hämtas inte automatiskt (`BANK_FETCH=off`).

## Sätta upp

1. Skapa hinken `terrametry-backup` i Cloudflare R2 med jurisdiktion **EU**, och en nyckel med *Object Read & Write* för bara den hinken.
   Adressen (`R2_ENDPOINT`) ska vara EU-varianten: `https://<konto-id>.eu.r2.cloudflarestorage.com`.
2. Render: **New → Blueprint**, välj repot, gren `main`, **Blueprint Path** `deploy/render/render.yaml`. Fyll i hemligheterna.
3. Blueprintens **Settings → Auto Sync: No**.
4. DNS för terrametry.se: `CNAME app` → tjänstens onrender.com-adress.
5. Kör **Trigger Run** på `terrametry-drift-backup`. Loggen ska sluta med "är sparad utanför Render och provläst".
6. Spara `AUTH_SECRET`, `APP_SECRET_KEY` och `BACKUP_PASSPHRASE` i lösenordshanteraren.

## Uppdatera

1. Ändringen slås ihop till `main` och provas i testmiljön.
2. Kör **Trigger Run** på backupjobbet, så att en färsk kopia finns.
3. `terrametry-drift` → **Manual Deploy → Deploy latest commit**. Databasen migreras vid start. Misslyckas starten ligger den gamla versionen kvar.
4. Har något under `deploy/` ändrats: gör samma sak på `terrametry-drift-backup`, och **Manual Sync** på blueprinten om `render.yaml` ändrats.

Gå tillbaka: **Manual Deploy → Deploy a specific commit**. Har databasen ändrats behövs också en återläsning.

## Säkerhetskopior

1. **Render** sparar databasen löpande och kan återställa till valfri tidpunkt de senaste 3 dagarna (7 med Pro):
   databasen → **Recovery → Restore database**. Det skapar en ny databas; den gamla rörs inte.
2. **Varje natt** kör `backup-jobb.sh`: krypterad kopia till R2, hämtas tillbaka, läses in i en tillfällig databas och kontrolleras.
   Kopiorna sparas i 35 dagar. Misslyckas jobbet mejlar Render (kräver att felnotiser är på under **Integrations → Notifications**).

Läsa tillbaka en kopia från R2: ladda ned filen, `gpg -d fil.gpg > kopia.dump`, skapa rollen `fastighet_app` om den saknas och kör
`pg_restore --no-owner --exit-on-error` mot en **tom** databas. Peka sedan om `DATABASE_URL`.

## Prövat och inte prövat

Prövat lokalt 2026-12-23 mot PostgreSQL 17 med en ägare som inte är superanvändare: start med tom databas, vägran vid demodata och
saknad administratör, inloggning, och hela backupjobbet mot en S3-kopia (även fel hink och tom databas, som ger fel).
Inte prövat: själva Render, Cloudflare R2 och DNS. Det görs när kontona finns. Kontrollera då också att inloggningsloggen visar
besökarens egen IP-adress och inte Renders, eftersom spärren mot gissade lösenord räknar per adress.
