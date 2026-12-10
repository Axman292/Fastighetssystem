# Testresultat

Resultat från kvalitetssäkringen. Plan och statusvärden i `QA_TEST_PLAN.md`. Fel i `BUG_REGISTER.md`.

Miljö "Lokal" = isolerad PostgreSQL 16 och API i Claudes molnmaskin, `TZ=Europe/Stockholm`, påhittade data. Ingenting här är kört mot den driftsatta testmiljön på Render.

| Test-ID | Modul | Funktion | Miljö | Commit | Datum | Metod | Förväntat | Faktiskt | Status | Bevis |
|---|---|---|---|---|---|---|---|---|---|---|
| QA-BASE-01 | Alla | Typkontroll | Lokal | 94ac0fa | 2026-12-10 | Auto | Inga fel | Inga fel | PASS | `pnpm typecheck` |
| QA-BASE-02 | Alla | Befintliga API-tester | Lokal | 94ac0fa | 2026-12-10 | Auto-API | Alla gröna | 432 av 432 | PASS | `pnpm test`, 37 filer |
| QA-MAIL-01 | E-post | Spärrad adress i olika skrivsätt (versaler, mellanslag, visningsnamn, flera i samma fält) när den samtidigt står i tillåtelselistan | Lokal | PR 1 | 2026-12-10 | Auto-API, Simulerad | Inget anrop till Brevo, status "Spärrad" | 0 anrop, 5 av 5 spärrade | PASS | `test/epostspar.test.ts` |
| QA-MAIL-02 | E-post | Spärrad adress i kopia och dold kopia | Lokal | PR 1 | 2026-12-10 | Auto-API, Simulerad | Hela meddelandet stoppas | Stoppat | PASS | samma |
| QA-MAIL-03 | E-post | Domänspärr i serverns inställningar (EMAIL_BLOCKLIST), även i testläge, ingen .eml sparas | Lokal | PR 1 | 2026-12-10 | Auto-API | Stoppat, ingen fil | Stoppat, ingen fil | PASS | samma |
| QA-MAIL-04 | E-post | Namnspärr: adress på kontaktperson hos kund "The More Hotel …" som inte står på någon lista | Lokal | PR 1 | 2026-12-10 | Auto-API, DB | Stoppat | Stoppat | PASS | samma |
| QA-MAIL-05 | E-post | Spärrkontrollen kan inte nå databasen | Lokal | PR 1 | 2026-12-10 | Auto-API | Stoppat (fail closed) | Stoppat | PASS | samma |
| QA-MAIL-06 | Utskick | Förhandsgranskning, massutskick och två nya försök med hotellet och dess kontakt i urvalet | Lokal | PR 1 | 2026-12-10 | Auto-API, Simulerad | Förhandsgranskningen visar spärren, inget skickas till hotellet, godkänd mottagare får exakt ett | Som förväntat | PASS | samma |
| QA-MAIL-07 | Utskick | Provutskick till spärrad adress | Lokal | PR 1 | 2026-12-10 | Auto-API | Stoppat | Stoppat | PASS | samma |
| QA-MAIL-08 | Fakturor | Skicka faktura till hotellet tre gånger, till angiven spärrad adress och till kontaktens adress | Lokal | PR 1 | 2026-12-10 | Auto-API, Simulerad | 0 anrop, leveranser "test" med "Spärrad:" | Som förväntat | PASS | samma |
| QA-MAIL-09 | Administration | Spärrlistan: lägga till, ogiltig adress, logg | Lokal | PR 1 | 2026-12-10 | Auto-API | 201, 400, händelse i inloggningsloggen | Som förväntat | PASS | samma |
| QA-MAIL-11 | E-post | Den bekräftade adressen för The More Hotels digitala underlag, i tre skrivsätt, som mottagare och dold kopia, när den står i tillåtelselistan | Lokal | PR 1 | 2026-12-10 | Auto-API, Simulerad | Alltid stoppad | 0 anrop till Brevo | PASS | samma |
| QA-MAIL-10 | E-post | Regressionstest misslyckas utan rättningen | Lokal | 94ac0fa + test | 2026-12-10 | Auto-API | Testerna röda | 8 av 11 röda | PASS | körning mot gamla `delivery.ts` |

## Inte verifierat

- **Riktig leverans av e-post.** Claude har inte skickat något riktigt e-postmeddelande. Claude saknar åtkomst till testmiljön (där Brevo-nyckeln finns) och till mottagarnas inkorgar.
- **Spärren i den driftsatta testmiljön.** Den aktiveras där när PR 1 är sammanslagen och Render har driftsatt (migrering 0036 körs vid start).
- **Schemalagda jobb** (avtalsbevakning, myndighetsbevakning, bankhämtningens avisering) använder samma `deliverEmail` och omfattas därför av spärren. Det är kontrollerat i koden men inte med ett eget test per jobb.
- **SMS** omfattas inte av e-postspärren. SMS går bara till `SMS_ALLOWLIST` i testmiljön.
