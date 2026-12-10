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
| QA-RACE-01 | Avisering | 5 samtidiga aviseringskörningar för samma period | Lokal | qa-local | 2026-12-10 | Auto-API, DB | 1 körning | 1 körning | PASS | `qa-samtidighet.test.ts` |
| QA-RACE-02 | Avisering | 5 samtidiga godkännanden av samma körning | Lokal | qa-local | 2026-12-10 | Auto-API, DB | 1 faktura per avtal och period, unika nummer och OCR | Som förväntat | PASS | samma |
| QA-RACE-03 | Bankfiler | Samma BgMax-fil uppladdad 5 gånger samtidigt, sedan bokad 5 gånger samtidigt | Lokal | qa-local | 2026-12-10 | Auto-API, DB | 1 fil, 1 betalning, saldo 0 | Som förväntat | PASS | samma |
| QA-RACE-04 | Betalningar | 3 samtidiga återbetalningar av samma överskott, 10 omgångar | Lokal | qa-local | 2026-12-10 | Auto-API, DB | Högst överskottet, inga 500 | Belopp rätt men 500 i 7 av 10 omgångar → BUG-003, rättat, nu 0 av 10 | FIXED | samma |
| QA-RACE-05 | Avtal | Två avtal på samma objekt och tid aktiveras samtidigt | Lokal | qa-local | 2026-12-10 | Auto-API, DB | Högst 1 aktivt | 1 aktivt | PASS | samma |
| QA-RACE-06 | Nycklar | Sista lediga nyckeln lämnas ut 5 gånger samtidigt | Lokal | qa-local | 2026-12-10 | Auto-API, DB | 1 utlämning | 1 utlämning | PASS | samma |
| QA-RACE-07 | Bokföring | 5 samtidiga SIE-exporter av samma period | Lokal | qa-local | 2026-12-10 | Auto-API, DB | Ingen händelse i två exporter | Inga dubbletter | PASS | samma |
| QA-RACE-08 | Inloggning | 20 samtidiga fel engångskoder på samma biljett | Lokal | qa-local | 2026-12-10 | Auto-API, DB | Högst 5 prövas | Högst 5 | PASS | `auth-security.test.ts` |
| QA-RACE-09 | Inloggning | Samma engångskod i två samtidiga inloggningar | Lokal | qa-local | 2026-12-10 | Auto-API | 1 session | Före rättning 2, efter 1 → BUG-006 | FIXED | samma |
| QA-RACE-10 | Inloggning | Samma länk för nytt lösenord två gånger samtidigt | Lokal | qa-local | 2026-12-10 | Auto-API | 1 lyckas | Före rättning 2, efter 1 → BUG-006 | FIXED | samma |
| QA-FIN-01 | Avisering | Hyra för delperioder mot oberoende facit, 5 000 slumpade fall 2027–2029 med skottår och årsskiften | Lokal | qa-local | 2026-12-10 | Auto, facitmodell | 0 öre skillnad | 0 öre skillnad | PASS | `qa-ekonomi.test.ts` |
| QA-FIN-02 | Avisering | Moms 25/12/6 % och öresavrundning, 20 000 slumpade belopp, positiva och negativa | Lokal | qa-local | 2026-12-10 | Auto, facitmodell | 0 öre skillnad | 0 öre skillnad | PASS | samma |
| QA-FIN-03 | Avisering | OCR enligt Bankgirot, 5 000 referenser, och att en ändrad siffra upptäcks | Lokal | qa-local | 2026-12-10 | Auto, facitmodell | Lika och upptäckt | Som förväntat | PASS | samma |
| QA-FIN-04 | Avisering | Bankdagar 2026–2030 mot handskriven helgdagskalender (förfallodagar) | Lokal | qa-local | 2026-12-10 | Auto, facitmodell | 0 avvikande dagar | 0 | PASS | samma |
| QA-FIN-05 | Avisering | Kvartalskörning med en avi per månad: bostad med två objekt från 17 jan, momspliktig lokal 10 feb–20 mar | Lokal | qa-local | 2026-12-10 | Auto-API, DB, facitmodell | Netto, moms och total exakt, obruten nummerserie, giltiga OCR | Som förväntat. Observera: avrundning sker per avi och rad, vilket kan skilja upp till 1 öre per avi mot att räkna hela kvartalet i ett svep. Det är korrekt när varje månad är en egen avi. | PASS | samma |
| QA-FIN-06 | Avisering | Samma kvartal kan inte aviseras igen | Lokal | qa-local | 2026-12-10 | Auto-API | Inga nya avier | Inga | PASS | samma |
| QA-FIN-07 | Reskontra | Delbetalning, överbetalning och full kreditering | Lokal | qa-local | 2026-12-10 | Auto-API, DB | Inga oförklarade negativa saldon | Överbetalning fördelas på nästa avi (rätt). Kreditering av delbetald faktura ger −1 000 kr på originalfakturan → BUG-004, rättat: saldo 0 och 1 000 kr tillgodo på kunden | FIXED | samma |
| QA-FIN-10 | Reskontra, bokföring | Kreditering av helt betald avi med två betalningar: tillgodo frigörs från senaste betalningen först, fördelas på nästa avi, egen bokföringshändelse, 2420 = ej fördelat | Lokal | qa-bug004 | 2026-12-10 | Auto-API, DB | Inga negativa saldon, 1510 = reskontra, 2420 = ej fördelat | Som förväntat | PASS | `qa-ekonomi.test.ts` |
| QA-FIN-11 | Avisering | Halvår (jul–dec 2027) och helår (2028) på en samlad faktura mot facit | Lokal | qa-bug004 | 2026-12-10 | Auto-API, DB, facitmodell | Netto, moms, avrundning till krona, en rad per månad och objekt, giltig OCR | Som förväntat. Halvår räknas från kalenderhalvåret: väljs april blir det jan–jun, och redan aviserade månader hoppas över. | PASS | `qa-ekonomi.test.ts` |
| QA-FIN-08 | Reskontra | Summan av saldon = fakturor (inkl. kreditfakturor) − fördelade betalningar | Lokal | qa-local | 2026-12-10 | DB | Lika | Lika | PASS | samma |
| QA-FIN-09 | Bokföring | SIE: varje verifikation balanserar, och kundfordran (151x) = reskontrans saldo | Lokal | qa-local | 2026-12-10 | DB | 0 obalanserade, lika | Som förväntat | PASS | samma |
| QA-SEC-01 | Alla | Oinloggad mot alla 441 endpoints (19 är medvetet publika) | Lokal | qa-local | 2026-12-10 | Auto-API | 401 på alla 422 skyddade | 401 på alla | PASS | `qa-behorighet.test.ts` |
| QA-SEC-02 | Alla | Läsbehörig mot alla skrivande endpoints | Lokal | qa-local | 2026-12-10 | Auto-API | Ingen skrivning lyckas | Ingen | PASS | samma |
| QA-SEC-03 | Alla | Felaktiga anrop (tomma, negativa belopp, ogiltiga datum, 10 000 tecken, SQL-injektionstext, fel id) mot alla endpoints som administratör | Lokal | qa-local | 2026-12-10 | Auto-API | Aldrig 500 | 4 endpoints gav 500 vid tom ändring → BUG-005, rättat | FIXED | samma |
| QA-PERF-01 | Alla | Lasttest 1–50 samtidiga användare, 2 års data för 298 objekt | Lokal | qa-local | 2026-12-10 | Auto-API, last | Inga fel, p95 under 2 s vid 10 användare | Före: p95 2,2 s med en användare och 5,6 s med 10 → BUG-010. Efter: 0,33 s och 0,79 s, 0 fel upp till 50 | FIXED | `PERFORMANCE_BENCHMARKS.md` |
| QA-PERF-02 | Alla | Hela API-sviten efter ny saldovy (migrering 0038) | Lokal | qa-local | 2026-12-10 | Auto-API | Alla gröna | 471 av 471 | PASS | `pnpm test` |
| QA-DATA-01 | Testdata | Seed-skript för QA-koncernen, två gånger i rad | Lokal | qa-local | 2026-12-10 | Script, DB | Samma resultat, andra körningen hoppar över | Som förväntat | PASS | `seed-qa.ts` |
| QA-DATA-02 | Avisering, reskontra | Integritet efter 24 månaders avisering och 5 407 betalningar: luckor i nummerserie, dubbla OCR, dubbla perioder, negativa saldon, avier efter avtalsslut, reskontraekvation | Lokal | qa-local | 2026-12-10 | DB | 0 avvikelser | 0 avvikelser | PASS | SQL-kontroller i QA_TEST_PLAN |
| QA-REC-01 | Drift | Säkerhetskopia av hela databasen med `pg_dump -Fc` (171 MB databas, 2 års data för QA-koncernen) | Lokal | qa-bug004 | 2026-12-10 | Script | Lyckas | 1,8 s, fil 13 MB | PASS | `pg_dump` |
| QA-REC-02 | Drift | Återläsning till tom databas med `pg_restore` och jämförelse | Lokal | qa-bug004 | 2026-12-10 | Script, DB | Samma data, regler och migreringar | 3,0 s. Radantal lika i alla 128 tabeller, kontrollsumma över fakturor lika, 116 RLS-regler och 217 triggrar lika, 37 migreringar registrerade | PASS | SQL-jämförelse |
| QA-REC-03 | Drift | API mot den återlästa databasen: inloggning, översikt, fakturasummering, kundfordran | Lokal | qa-bug004 | 2026-12-10 | Auto-API | Samma svar som originalet | Samma innehåll. Ordningen i "Att hantera" skilde sig → BUG-011, rättat | PASS | jämförelse av JSON |
| QA-BANK-01 | Bankfiler | Fil till bolag A med ett OCR som också finns i bolag B | Lokal | qa-bug004 | 2026-12-10 | Auto-API, DB | Bara bolag A:s fakturor kan matchas, B orörd | Som förväntat. Samma OCR finns i flera bolag → BUG-013 | PASS | `qa-bankfiler.test.ts` |
| QA-BANK-02 | Bankfiler | camt.054 med uttag (DBIT), samma transaktion två gånger i samma fil | Lokal | qa-bug004 | 2026-12-10 | Auto-API, DB | Uttag bokas inte, dubbletten upptäcks | 1 bokförd, 1 uttag kvar att hantera, 1 dubblett | PASS | samma |
| QA-BANK-03 | Bankfiler | Ny betalning med OCR för en redan betald faktura | Lokal | qa-bug004 | 2026-12-10 | Auto-API, DB | Ingen överbetalning, pengarna blir tillgodo | Saldo 0, hela beloppet ej fördelat | PASS | samma |
| QA-BANK-04 | Bankfiler | Betalning med OCR för en krediterad faktura | Lokal | qa-bug004 | 2026-12-10 | Auto-API, DB | Tillgodo, inga negativa saldon | Som förväntat | PASS | samma |
| QA-BANK-05 | Bankfiler | Fakturan betalas manuellt (Swish) mellan inläsning och bokföring | Lokal | qa-bug004 | 2026-12-10 | Auto-API, DB | Inte överbetald, överskottet blir tillgodo | Som förväntat | PASS | samma |
| QA-BANK-06 | Bankfiler | Tom fil, skräptext, binärfil, avbruten XML, XML med entitetsexpansion, negativt belopp, euro, BgMax utan slutpost | Lokal | qa-bug004 | 2026-12-10 | Auto-API | 400 med förklaring, under 5 s, aldrig 500 | 8 av 8 | PASS | samma |
| QA-BANK-07 | Bankfiler | camt-post med status PDNG (ej bokförd hos banken) | Lokal | qa-bug004 | 2026-12-10 | Auto | Läses inte in som betalning | Hoppas över | PASS | engångskontroll |
| QA-BANK-08 | Bankfiler | Testfil från Bankgirot | Lokal | qa-bug004 | 2026-12-10 | Auto-API | Märks och kan inte bokas som riktig | Märks men kan bokas → BUG-012 | PARTIAL | `qa-bankfiler.test.ts` |
| QA-BANK-09 | Reskontra | Efter alla filer: inbetalt = fördelat + ej fördelat + återbetalt, en betalning per bokförd transaktion | Lokal | qa-bug004 | 2026-12-10 | DB | Lika | Lika | PASS | samma |
| QA-MAIL-12 | E-post | All e-post går genom `deliverEmail` och spärren kontrolleras före varje sändväg | Lokal | qa-bug004 | 2026-12-10 | Statisk kontroll i test | Ingen annan fil skickar e-post | 0 andra vägar (12 moduler anropar `deliverEmail`) | PASS | `qa-epostvagar.test.ts` |
| QA-GDPR-01 | GDPR | Alla tabeller med personuppgifter om hyresgäster finns i gallring och registerutdrag | Lokal | qa-bug004 | 2026-12-10 | Auto, DB-schema | Inga luckor | Medgivanden för autogiro och nyckelkvittenser saknas fortfarande (SECURITY_REVIEW 8, plan A5). Testet larmar om fler tillkommer. | PARTIAL | `qa-gdpr-tackning.test.ts` |
| QA-PORTAL-01 | Mina sidor | Hyresgäst ser bara sitt eget (avier, PDF, avtal, nycklar, ärenden, meddelanden), personal och hyresgäst åtskilda, spärr och avstängning | Lokal | qa-bug004 | 2026-12-10 | Auto-API | Ingen åtkomst till annans data | 29 av 29 befintliga tester gröna | PASS | `mina-sidor.test.ts` |
| QA-E2E-A | Flöde | Scenario A ny hyresgäst, 9 steg från bolag till fastighetsekonomi | Lokal | qa-bug004 | 2026-12-10 | Auto-API, DB | Allt hänger ihop | Som förväntat | PASS | `qa-flode-hyresgast.test.ts` |
| QA-E2E-E | Flöde | Scenario E uppsägning, sista avi, nycklar, deposition, ny uthyrning | Lokal | qa-bug004 | 2026-12-10 | Auto-API, DB | Rätt slutdatum, inga avier efter, ingen dubbeluthyrning, historik kvar | Som förväntat | PASS | samma |
| QA-RACE-11 | Leverantörsfakturor | Samma fakturanummer registrerat 5 gånger samtidigt | Lokal | qa-bug004 | 2026-12-10 | Auto-API, DB | 1 faktura | 1 faktura, inga 500 (4 körningar) | PASS | `qa-samtidighet-2.test.ts` |
| QA-RACE-12 | Leverantörsfakturor | 5 samtidiga attester | Lokal | qa-bug004 | 2026-12-10 | Auto-API, DB | 1 attesthändelse | 1 | PASS | samma |
| QA-RACE-13 | Leverantörsfakturor | 5 samtidiga slutbetalningar | Lokal | qa-bug004 | 2026-12-10 | Auto-API, DB | Betald exakt en gång | 1 betalning | PASS | samma |
| QA-RACE-14 | Fakturor | Kreditering och två betalningar samtidigt, 3 omgångar | Lokal | qa-bug004 | 2026-12-10 | Auto-API, DB | Inga negativa saldon, inte överkrediterad, inbetalt = fördelat + ej fördelat | Som förväntat | PASS | samma |
| QA-RACE-15 | Hyresjustering | Samma justering startad 3 gånger samtidigt | Lokal | qa-bug004 | 2026-12-10 | Auto-API, DB | Hyran höjs en gång | En ny hyresrad och ett nytt objektpris | PASS | samma |
| QA-UI-01 | Alla | Klickroboten (Playwright, 36 flöden) mot QA-koncernen med 5 700 avier | Lokal | qa-bug004 | 2026-12-10 | Webbläsare | Alla gröna | 35 av 36. Uppgifter-flödet kräver demoanvändaren Valter som saknas i den lokala kopian (grönt i GitHub) | PASS | körlogg |
| QA-UI-02 | Alla | Alla 34 menysidor på dator och mobil: svar, JS-fel, sidbredd, laddtid | Lokal | qa-bug004 | 2026-12-10 | Webbläsare | 200, inga fel, ingen sidledsrullning, under 2 s | 68 av 68 utan fel. Avisering 2,0 s → BUG-015, rättat till 0,76 s | FIXED | `UX_IMPROVEMENTS.md`, skärmbilder |
| QA-SEC-04 | Inloggning | 20 samtidiga försök mot en gräns på 5 | Lokal | A2 | 2026-12-10 | Auto-API, DB | Exakt 5 släpps igenom | 5 släpps, 15 får 429 | PASS | `qa-a2-inloggning.test.ts` |
| QA-SEC-05 | Inloggning | Spärren gäller efter omstart och sparar inga e-post- eller IP-adresser i klartext | Lokal | A2 | 2026-12-10 | Auto-API, DB | Räknare i databasen, bara hash | Som förväntat | PASS | samma |
| QA-SEC-06 | Drift | Start i drift utan `AUTH_SECRET`, `APP_SECRET_KEY` eller `APP_URL` | Lokal | A2 | 2026-12-10 | Auto | Start vägras med förklaring; render.yaml har alla tre | Som förväntat | PASS | samma |
| QA-SEC-07 | Alla | Säkerhetsrubriker på sidor och API-svar | Lokal | A2 | 2026-12-10 | Auto-API, curl | CSP, X-Frame-Options, nosniff, Referrer-Policy, HSTS; ingen `X-Powered-By` | Som förväntat. Klickroboten 36 flöden och 34 menysidor utan CSP-blockering | PASS | samma, klickroboten |
| QA-SEC-08 | Användare | Inbjudningslänk när e-posten tillfälligt misslyckas | Lokal | A2 | 2026-12-10 | Auto-API, Simulerad (lokal port) | Länken visas inte | Visas inte; visas fortfarande i testläge | PASS | samma |
| QA-MAIL-10 | E-post | Regressionstest misslyckas utan rättningen | Lokal | 94ac0fa + test | 2026-12-10 | Auto-API | Testerna röda | 8 av 11 röda | PASS | körning mot gamla `delivery.ts` |

## Inte verifierat

- **Återläsning hos Neon eller UpCloud.** Provat bara lokalt. Dokument och bilagor ligger i databasen och följer med en databaskopia; utskickade .eml i testläge ligger på disk och följer inte med (de är bara kopior).

- **Riktig leverans av e-post.** Claude har inte skickat något riktigt e-postmeddelande. Claude saknar åtkomst till testmiljön (där Brevo-nyckeln finns) och till mottagarnas inkorgar.
- **Spärren i den driftsatta testmiljön.** Den aktiveras där när PR 1 är sammanslagen och Render har driftsatt (migrering 0036 körs vid start).
- **Schemalagda jobb** (avtalsbevakning, myndighetsbevakning, bankhämtningens avisering) använder samma `deliverEmail` och omfattas därför av spärren. Det är kontrollerat i koden men inte med ett eget test per jobb.
- **SMS** omfattas inte av e-postspärren. SMS går bara till `SMS_ALLOWLIST` i testmiljön.
