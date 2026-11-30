# Klickroboten

Automatiska tester som startar en riktig webbläsare och klickar runt i systemet som en användare:
skapar fastigheter, hyresgäster och avtal, aktiverar, säger upp, återkallar och makulerar avtal,
kör avisering, registrerar betalningar och krediterar, öppnar alla sidor och provar alla "Ny …"-formulär.

Under varje test håller roboten utkik efter

- JavaScript-fel (sidan kraschar),
- serverfel (5xx) från API:et,
- **tysta fel**: en ändring som servern nekar utan att något felmeddelande syns på skärmen.

Roboten körs automatiskt i GitHub på varje pull request (jobbet *Klickrobot*). Blir den röd finns
skärmbilder och en rapport under *Artifacts* på körningen.

## Köra lokalt

Kräver ett startat system med påhittad testdata (aldrig riktiga hyresgäster, och aldrig mot testmiljön på Render):

```bash
pnpm build
node apps/api/dist/scripts/migrate.js && node apps/api/dist/scripts/seed.js
TEST_COMPANY_DATA=true node apps/api/dist/scripts/seed-test-company.js
node apps/api/dist/scripts/seed-demo.js
# starta API (port 4000) och webb (port 3000), sedan:
pnpm --filter e2e exec playwright install chromium
SEED_ADMIN_PASSWORD=... pnpm --filter e2e e2e
```

Testerna lägger upp egna fastigheter och hyresgäster med unika namn ("Robot …"), så de kan köras många gånger mot samma databas.
