# Testplan för kvalitetssäkring av TerraMetry

Påbörjad 2026-12-10 mot `main` commit `94ac0fa`. Hör ihop med `QA_TEST_RESULTS.md` (vad som faktiskt har körts), `BUG_REGISTER.md` (fel som hittats) och `SECURITY_REVIEW.md` (tidigare granskningar).

Det här dokumentet är också överlämningen mellan sessioner. Avsnittet **Läge och nästa steg** längst ned uppdateras efter varje fas.

## Statusvärden

| Status | Betyder |
|---|---|
| PASS | Testat och godkänt. Aldrig bara kodgranskning. |
| FAIL | Testat och underkänt. Fel i `BUG_REGISTER.md`. |
| PARTIAL | Delvis verifierat. Det som saknas står i kommentaren. |
| BLOCKED | Kunde inte köras. Orsaken står i kommentaren. |
| NOT TESTED | Ännu inte testat. |
| FIXED | Tidigare fel är rättat och omtestat. |

Testmetod anges som **Auto-API** (Vitest mot API och riktig PostgreSQL), **Auto-E2E** (Playwright i webbläsare), **Manuell**, **DB** (kontroll direkt i databasen), **Simulerad** (extern tjänst ersatt med atrapp) eller **Extern** (verifierat hos riktig leverantör eller bank).

## Testmiljöer

| Miljö | Åtkomst från Claudes molnmaskin | Används till |
|---|---|---|
| Lokal isolerad miljö: PostgreSQL 16 + API + webb i molnmaskinen | Ja | Alla automatiska tester, testkoncern, samtidighet, belastning och återställning. Tas bort när sessionen slutar. |
| GitHub Actions (CI) | Ja, via pull requests | Samma tester på varje PR. Klickroboten (Playwright) kör hela webben. |
| Delad testmiljö `fastighetssystem-test.onrender.com` (Render gratis + Neon) | **Nej.** Nätverksregeln i Claudes miljö stoppar `onrender.com` och `neon.tech` (HTTP 403 från proxyn, kontrollerat 2026-12-10). Ingen webbläsare är heller ansluten. | Inget live-test därifrån ännu. Kan öppnas om ägaren lägger till värdarna i miljöns nätverksinställningar. Belastningstest där kräver ägarens godkännande. |

Följd: allt som står som PASS i resultaten är kört lokalt eller i CI, inte i den driftsatta testmiljön, om inget annat sägs.

## Säkerhetsregler under testningen

1. **The More Hotels adress för digitala underlag får aldrig få e-post.** Ägaren bekräftade adressen 2026-12-10. Skyddet:
   - Adressen är spärrad i koden (`PERMANENT_BLOCKLIST` i `apps/api/src/billing/email-guard.ts`) och kan inte tas bort i appen eller i Render.
   - Spärrlistan kontrolleras i backend före varje e-post, i alla lägen och före tillåtelselistan. Den gäller mottagare, kopia och dold kopia. Mer kan spärras under Administration → Användare → E-postspärr (migrering 0036) eller med `EMAIL_BLOCKLIST`.
   - Namnspärr: en adress som är registrerad på en kund, kundkontakt eller ett bolag vars namn innehåller "more hotel" spärras också.
   - Kan spärren inte kontrolleras stoppas utskicket.
   - Spärren är testad med simulerad leverans. Inget riktigt meddelande har skickats till adressen.
   - Claude kan inte själv skicka riktig e-post: testmiljön (där Brevo-nyckeln finns) går inte att nå härifrån. Riktiga leveranstester får därför göras av ägaren efter att PR 67 är driftsatt.
2. Inga ändringar i befintliga data i den delade testmiljön. Den nås inte heller.
3. Inga riktiga betalningar, autogirodragningar, inkassoärenden eller SIE-inläsningar i Hogia.
4. Testdata märks med `QA` i namn och `.test`-domäner i e-post (reserverad toppdomän som aldrig levererar).
5. Belastningstester bara mot den lokala miljön.
6. Inga hemligheter eller riktiga personuppgifter i testdokumenten. Testpersonnummer är Skatteverkets testnummer eller ogiltiga.

## Inventering

Kodbasen 2026-12-10: 30 backendmoduler med **441 API-endpoints**, **86 webbsidor**, 36 migreringar, 37 testfiler med 432 API-tester och 27 Playwright-tester.

| Område | Modul (backend) | Endpoints | Webbsidor (urval) |
|---|---|---:|---|
| Grund | auth, users, companies, audit, dashboard | 15 + 17 + 8 + 1 + 1 | Inloggning, Mitt konto, Användare, Bolag, Revisionslogg, Översikt |
| Förvaltning | properties (fastigheter, objekt), vacancies, work-orders, tasks, compliance, keys | 28 + 14 + 29 + 20 + 21 + 13 | Fastigheter, Objekt, Lediga, Felanmälan/ärenden, Uppgifter, Myndighetskrav, Nycklar |
| Uthyrning | customers, contracts, rent-adjustments, responsibility, messages, portal | 7 + 41 + 5 + 11 + 12 + 29 | Hyresgäster, Avtal, Avtalsbevakning, Hyresjustering, Gränsdragning, Utskick, Mina sidor |
| Hyror och betalningar | billing, payments, autogiro, collection | 28 + 30 + 17 + 18 | Avisering, Fakturor, Inbetalningar, Autogiro, Påminnelser, Inkasso, Reskontra |
| Ekonomi | suppliers, economy, accounting, articles, register, reports | 21 + 4 + 8 + 7 + 5 + 2 | Leverantörer, Leverantörsfakturor, Fastighetsekonomi, Bokföring, Kontoplan, Artiklar, Rapporter |
| Administration | imports, gdpr | 19 + 9 | Importcentral, Dataskydd |

## Testmatris

Status per område. Detaljer per testfall står i `QA_TEST_RESULTS.md`.

| ID-serie | Område | Plan | Status |
|---|---|---|---|
| QA-MAIL | E-postspärr och utskick | Spärrlista i alla vägar, simulerad leverantör | Se resultat |
| QA-BASE | Befintlig testsvit | Typkontroll, 432 API-tester, bygge | Se resultat |
| QA-SEED | Syntetisk testkoncern | Återanvändbart seed-script, 3 bolag, 300 objekt, flera års fakturor | NOT TESTED |
| QA-E2E-A…L | Verksamhetsflöden A–L | API-tester per scenario, Playwright för de viktigaste | NOT TESTED |
| QA-FIN | Ekonomisk kontroll | Oberoende facitmodell för hyra, moms, delperiod, ränta, reskontra, SIE-balans | NOT TESTED |
| QA-BANK | Bankfiler och Autogiro | camt.054, BgMax, autogirofiler: dubbletter, fel, samtidighet | NOT TESTED |
| QA-SEC | Behörigheter och säkerhet | Behörighetsmatris per roll och endpoint, bolagsisolering, IDOR, rubriker | NOT TESTED |
| QA-RACE | Samtidighet | Parallella anrop och kontroll av databasens slutläge | NOT TESTED |
| QA-PERF | Prestanda | Mätning lokalt vid liten och medelstor datamängd | NOT TESTED |
| QA-REC | Återställning | pg_dump/restore av testdatabas, fel i externa tjänster | NOT TESTED |
| QA-UX | Användbarhet | Genomgång av sidor och sidomeny, skärmbilder | NOT TESTED |

## Läge och nästa steg

**2026-12-10, session 1**
- Klart: inventering, lokal miljö, baslinje (432/432 gröna), e-postspärr med 11 regressionstester (PR 1).
- Nästa: seed-script för testkoncernen, sedan ekonomiska kontrolltester och samtidighetstester mot den lokala miljön, sedan behörighetsmatrisen.
- Adressen för The More Hotels digitala underlag är bekräftad och spärrad i koden (PR 67).
- Väntar på ägaren: om Claude ska få nå testmiljön (nätverksinställning).

**2026-12-10, session 2**
- Klart: samtidighet, behörighetssvep, ekonomisk facit (PR 68), seed-skript `seed-qa.ts`, lastverktyg `apps/e2e/load/api-load.mjs`, prestandaåtgärder (BUG-010, migrering 0038). Nästa lediga migrering: 0039.
- Kör QA-koncernen: `cd apps/api && npx tsc -p tsconfig.build.json && DATABASE_URL=… SEED_ADMIN_PASSWORD=… OUTBOX_DIR=/tmp/qa-outbox node dist/scripts/seed-qa.js` (efter migrate, seed, seed-test-company). Skriptet vägrar köra om BREVO_API_KEY eller SMTP_HOST är satt.
- Nästa: BUG-004 enligt ägarens beslut (tillgodo på kunden), sedan flödestester A–L, bankfiler, Mina sidor, GDPR, återställning, UX.

**2026-12-10, session 3**
- Klart (gren `qa-bug004`, ovanpå PR 68): BUG-004 enligt ägarens beslut (kreditering av betald faktura gör det inbetalda till tillgodo, migrering 0039), bankfiler, e-postvägar, GDPR-täckning, flödestester A och E, samtidighet omgång 2, återställning, klickrobot och sidgenomgång, BUG-011 och 015–017 rättade. 504/504 API-tester gröna. Nästa lediga migrering: 0040.
- Slutrapport på svenska med betyg per område: Claude Doc "TerraMetry – slutrapport kvalitetssäkring".
- Kvar: BUG-002, 007, 012, 013, 018; A2 (säkerhetshuvuden, väntar på ägarens klartecken); A4, A5 (GDPR för autogiro och nycklar); retroaktiv hyresjustering mot facit; riktiga utskick i testmiljön; Hogia-jämförelse.
- E-postspärren respekterades hela tiden: inga riktiga e-post eller sms skickades under kvalitetssäkringen.

**2026-12-17, A7 och A8**
- A8: `qa-a8-testmanad.test.ts` kör en hel månad (avisering, Autogiro, camt.054, kreditering, påminnelse, ränta, SIE för december och januari) mot egen facit. Med `A8_UT=<mapp>` sparas SIE-filerna och `A8_facit.md` för inläsning i en testklient i Hogia.
- A7: `Dockerfile`, `deploy/produktion/` (compose med PostgreSQL och Caddy, `backup.sh`, `aterstall-prov.sh`, guiden `PRODUKTION.md`) och CI-jobbet "Produktionscontainer". Prövat lokalt i Docker, inte på en riktig server. Ingen server är köpt.
- Kvar för ägaren: välja och köpa server, läsa in SIE-filerna i en testklient i Hogia och jämföra med facit.
