# Säkerhets- och korrekthetsgranskning

Senast uppdaterad: 2026-12-10 (kvalitetssäkringen, se `BUG_REGISTER.md`). Runda 2 gjordes mot `main` commit `ee718c0`.

Underlag:
1. Claudes granskning av commit `8a9b833`. Den kördes med migreringar och alla tester mot en riktig PostgreSQL.
2. ChatGPTs oberoende statiska granskning av samma commit.
3. Kontroll av varje fynd mot `174e5d3`. Två fynd är återskapade med ett test mot API:t.
4. ChatGPTs andra granskning (commit `ee718c0`), kontrollerad mot samma commit. Två nya fynd är återskapade med test (19 och 22). Se avsnittet "Runda 2".

Statusvärden: **Bekräftat**, **Delvis bekräftat**, **Motbevisat**, **Redan åtgärdat**, **Kräver verifiering**.
Allvar: **Kritisk**, **Hög**, **Medel**, **Låg**.

## Översikt

| # | Fynd | Källa | Status | Allvar | Åtgärd |
|---|---|---|---|---|---|
| 1 | Kända hål i beroenden (Next.js m.fl.) | Båda | **Åtgärdat (PR #38, QA, A6)**, exceljs kvar | Kritisk → Låg | A6 |
| 2 | Överkreditering av faktura | ChatGPT | **Åtgärdat (A1)** | Hög | A1 |
| 3 | Samtidiga betalningar överbetalar faktura | Båda | **Åtgärdat (A1)** | Hög | A1 |
| 4 | Dublettskydd och matchning vid bankimport | ChatGPT | **Åtgärdat (A4)**, migrering 0043 | Medel | A4 |
| 5 | Dubbelregistrering Autogiro och bankimport | ChatGPT | **Åtgärdat i koden (A4)**, verifieras med riktiga filer | Medel | A4 |
| 6 | För generösa läsbehörigheter | Båda | **Åtgärdat (PR #38, A5)** | Medel | A5 |
| 7 | Engångskoder, tvåsteg och klartextfallback | Båda | **Åtgärdat (A2)**: atomära koder och länkar (QA), start vägras i drift utan `AUTH_SECRET` | Medel | A2 |
| 8 | GDPR täcker inte senare moduler | ChatGPT | **Åtgärdat (A5)**, migrering 0044 | Medel | A5 |
| 9 | SIE-export kan ångras efter import i Hogia | ChatGPT | **Åtgärdat (A3)** | Medel | A3 |
| 10 | Referensränta och rätt till påminnelseavgift | Båda | **Åtgärdat (A3)**. Kvar: granskning av redovisningskunnig | Medel | A3 |
| 11 | Säkerhetsrubriker saknas | Claude | **Åtgärdat (A2)** | Medel | A2 |
| 12 | Lösenordslänk byggs från Host om APP_URL saknas | Claude | **Åtgärdat (A2)**: start vägras i drift utan `APP_URL` | Medel | A2 |
| 13 | Spärr mot gissningsförsök ligger i minnet | Claude | **Åtgärdat (A2)**: räknare i databasen. Kvar: kontrollera IP i inloggningsloggen på Render | Medel | A2 |
| 14 | "I dag" räknades i UTC | Claude | Redan åtgärdat (PR #38) | – | – |
| 15 | Lösenordslänk visades för den som skickade den | Claude | Redan åtgärdat (PR #38) | – | – |
| 16 | Ingen CI, rött test på main | Claude | Redan åtgärdat (PR #38) | – | – |
| 17 | Avrundning av negativa belopp (kredit) | Claude | **Åtgärdat (A1)** | Låg | A1 |
| 18 | Lösenordslänk visas för koncernadmin när e-post misslyckas | ChatGPT r2 | **Åtgärdat (A2)**: bara i testläge | Låg | A2 |
| 19 | Dubblerade rader vid nyckelåterlämning | ChatGPT r2 | **Åtgärdat (QA 2026-12-10)** | Medel | A9 |
| 20 | Nyckel kontrolleras inte mot objekt och avtal | ChatGPT r2 | **Åtgärdat (A9)** | Låg | A9 |
| 21 | Samtidiga kontroller på samma krav | ChatGPT r2 | **Åtgärdat (QA 2026-12-10)**, lås på kravet | Låg | A10 |
| 22 | Fel nästa datum när enda kontrollen tas bort | ChatGPT r2 | **Åtgärdat (QA 2026-12-10)**, migrering 0037 | Hög | A10 |
| 23 | Tvåminutersregel i bokföringen av betalningar | ChatGPT r2 | **Åtgärdat (A3)** | Medel | A3 |
| 24 | Nyckelkvittenser visar dagens kunduppgifter | ChatGPT r2 | **Åtgärdat (A9)**, migrering 0045 | Låg | A9 |
| 25 | Underskrivna nyckelkvittenser kan raderas | ChatGPT r2 | **Åtgärdat (A9)**, migrering 0045 | Medel | A9 |
| 26 | Kontrollprotokoll och dokument kan raderas | ChatGPT r2 | **Åtgärdat (A10)**, migrering 0042 | Medel | A10 |
| 27 | Läsbehörighet i nyckelregistret | ChatGPT r2 | **Åtgärdat (A9)** | Låg | A9 |
| 28 | Dokumentuppladdning upp till 200 MB per anrop | ChatGPT r2 | **Åtgärdat (A10)** | Medel | A10 |

Åtgärdsnumren (A1–A10) finns i `PRODUCTION_READINESS.md`.

---

## 1. Kända säkerhetshål i beroenden

- **Risk:** Next.js 15.5.4 hade ett publicerat hål för fjärrkörning av kod (React Server Components). Testmiljön ligger öppen på internet.
- **Berörd kod:** `apps/web/package.json`, `apps/api/package.json`, `pnpm-workspace.yaml`.
- **Grundorsak:** Beroenden låstes vid bygget och har inte bevakats.
- **Befintliga skydd nu:** PR #38 uppdaterade till next 15.5.29, react 19.1.10, fast-xml-parser 4.5.7, nodemailer 10.6.1 och drizzle-orm 0.45.4. Dependabot är på, och CI stoppar kritiska hål (`pnpm audit --audit-level critical`). `pnpm audit --prod` visar nu 1 hög (zod 3, rättat först i zod 4) och 1 låg (fast-xml-parser, rättat i 5.x).
- **Åtgärd:** Byt till zod 4 och fast-xml-parser 5 i egen PR. Rotera hemligheter i testmiljön (Brevo-nyckel, Neon-lösenord, `SEED_ADMIN_PASSWORD`), eftersom miljön var sårbar 2026-11-26 till 2026-11-29. Den har bara påhittade data, och `APP_SECRET_KEY` skyddar ännu ingen riktig banknyckel.
- **Regressionstester:** Hela sviten och bygget i CI.
- **Kvarstående risk:** Låg. Zod-hålet kräver mycket stora anrop. Gränser för anropsstorlek (se 13) minskar det.
- **Status:** Åtgärdat. fast-xml-parser 5 i QA (BUG-017), zod 4.6.7 i A6 (BUG-018). `pnpm audit --prod` visar nu bara unzipper och glob via exceljs, som inte går att utnyttja här (se BUG-018). Hemligheterna i testmiljön roteras av ägaren.

## 2. Överkreditering av faktura

- **Risk:** En faktura kan krediteras med mer än sitt belopp. Kundreskontran visar då ett tillgodo som inte finns, och bokföringen får för stor kreditering.
- **Berörd kod:** `apps/api/src/billing/invoices.controller.ts`, `credit()` (rad 346–410).
- **Grundorsak:** (a) Varje rad i begäran jämförs med radens kvarvarande belopp, men samma `lineId` kan förekomma flera gånger. (b) Fakturan låses inte, så två samtidiga krediteringar utgår från samma kvarvarande belopp. (c) Databasen har ingen regel om att summan av krediteringar per rad högst får vara radens belopp.
- **Återskapat:** Test mot API:t. En faktura på 93 750 kr (netto 75 000 kr) krediterades med två rader à 50 000 kr för samma fakturarad. Svaret blev 201, kreditfakturan blev −125 000 kr och fakturans saldo −31 250 kr.
- **Befintliga skydd:** En för stor enskild rad stoppas, och en helt krediterad faktura kan inte krediteras igen (test `billing.test.ts`, "krediterar del av en faktura och sedan resten, men aldrig mer").
- **Åtgärd:** Avvisa dubbletter av `lineId`. Lås ursprungsfakturan (`select … for update`) innan kvarvarande belopp läses. Lägg till en databastrigger som stoppar krediteringar över radens belopp.
- **Regressionstester:** Dubblerad rad ger 400. Två och fyra samtidiga krediteringar ger högst radens belopp. Delkreditering följd av full kreditering ger saldo exakt 0.
- **Kvarstående risk:** Ingen känd efter åtgärd.
- **Status:** Åtgärdat i A1. Dubbletter av `lineId` ger 400, krediteringen låser kundens reskontra (`lockInvoiceLedger`) innan kvarvarande belopp läses, och databastriggern `invoice_line_credit_limit` (migrering 0027) stoppar kreditering över radens belopp. Tester i `billing.test.ts`: dubblerad rad, fyra samtidiga krediteringar och databasregeln.

## 3. Samtidiga betalningar överbetalar en faktura

- **Risk:** Registreras flera betalningar mot samma faktura samtidigt, t.ex. vid ett dubbelklick, en bankfil och Autogiro samtidigt eller två användare, kopplas hela beloppet till fakturan varje gång. Fakturan blir överbetald i stället för att överskottet ligger kvar som ej fördelat.
- **Berörd kod:** `apps/api/src/payments/payment-store.ts`, `allocatePayment()` (rad 78) och `openInvoices()`. Även `invoices.controller.ts` (`pay()`) och `bookTransaction()`.
- **Grundorsak:** Saldot läses från vyn `invoice_balance` utan att fakturan låses. Triggern `check_payment_usage` (`0006_betalningar.sql:119`) skyddar bara betalningens sida, inte fakturans.
- **Återskapat:** Fyra samtidiga `POST /invoices/:id/payments` på hela saldot (93 750 kr) gav fyra svar 201 och saldo −281 250 kr. Görs samma sak efter varandra stoppas den andra med 409.
- **Befintliga skydd:** Spärren i följd (409), och en betalning kan inte fördelas på mer än sitt belopp.
- **Åtgärd:** Lås fakturorna (`for update`, i fast ordning efter id för att undvika dödlägen) innan saldot läses i `allocatePayment`. Lägg till en constraint trigger som stoppar fördelning över fakturans saldo. Samla all fördelning i `allocatePayment` och låt `pay()`, bankimport och Autogiro gå via den.
- **Regressionstester:** 2, 4 och 10 samtidiga betalningar ger saldo ≥ 0 och resten som ej fördelat. Samma sak med bankfil och manuell registrering samtidigt.
- **Kvarstående risk:** Låg. Bokas två bankfiler med samma kunder i olika ordning exakt samtidigt kan PostgreSQL avbryta den ena (dödläge), som då får köras igen. Inga pengar bokas fel.
- **Status:** Åtgärdat i A1. All fördelning går via `allocatePayment`, som låser kundens reskontra (`lockCustomerLedger`) och läser saldot efter låset. `pay()` i `invoices.controller.ts` går nu också via den. Databastriggern `payment_allocation_invoice_limit` (migrering 0027) låser fakturaraden och stoppar fördelning över saldot. Avskrivning i inkasso tar samma lås. Tester: fyra samtidiga betalningar på hela saldot (en lyckas, tre får 409), tre samtidiga halva betalningar (överskottet blir ej fördelat) och databasregeln.

## 4. Dublettskydd och matchning vid bankimport

- **Risk:** Samma inbetalning bokas två gånger, eller bokas automatiskt på fel kund.
- **Berörd kod:** `payments/bank-import.ts` (rad 153–185), `payments/camt.ts` (rad 184–206), `payments/payment-store.ts` (`namesMatch`, `matchPayment`), `bank-files.controller.ts` (`book`).
- **Grundorsak och bedömning:**
  - **Dubbletter: delvis bekräftat.** Samma fil stoppas (unik sha256), och samma transaktion stoppas av det unika indexet `bank_transaction_once` på `bgc_serial`. Saknas både `AcctSvcrRef`, `TxId` och `NtryRef` i en camt-post blir `bgc_serial` null, och då finns inget skydd mellan olika filer. Danske Banks camt.054 brukar ha `AcctSvcrRef`, men det är inte verifierat med riktiga filer.
  - **Testfiler: bekräftat men låg risk.** BgMax-filer märkta "T" sparas med `test_file = true` men kan ändå bokas. BgMax upphörde 2026-11-27. camt har ingen testflagga i koden.
  - **Namnmatchning: bekräftat.** `namesMatch` godtar ett gemensamt ord på minst 3 tecken. Regeln "fakturanummer i fritext och namnet stämmer" bokför direkt. Två hyresgäster som heter Andersson kan då förväxlas om referensen innehåller den andras fakturanummer. Regeln "namn och belopp" ger bara förslag och är ofarlig.
- **Befintliga skydd:** Unik sha256 per fil, unik serie per transaktion, OCR-matchning först och förslag som kräver bekräftelse.
- **Åtgärd:** Sätt transaktioner utan referens som "att granska", aldrig automatisk bokning. Stoppa bokning av testfiler. Kräv att efternamn och förnamn stämmer, eller att hela namnet stämmer, för automatisk bokning på fakturanummer.
- **Regressionstester:** Samma camt-post i två filer med och utan `AcctSvcrRef`. BgMax-testfil ger 409 vid bokning. Två kunder med samma efternamn.
- **Kvarstående risk:** Kräver riktiga, anonymiserade camt.054-filer från Danske Bank.
- **Status:** Åtgärdat i A4 (migrering 0043). En transaktion utan bankens referens bokas aldrig automatiskt utan blir att granska, och en likadan (datum, belopp, referens) i en annan fil flaggas. Testfiler kan inte bokföras (409), inte heller vid automatisk hämtning (BUG-012). Fakturanummer i fritext bokas automatiskt bara när hela namnet stämmer (`namesMatchStrict`); stämmer bara en del blir det ett förslag. Betalningar har ett gemensamt externt id (`payment.external_id`, unikt per bolag), så samma banktransaktion kan aldrig bli två betalningar. Test: `qa-bankfiler.test.ts`.

## 5. Dubbelregistrering mellan Autogiro och bankimport

- **Risk:** En autogirodragning bokas både från Bankgirots betalningsspecifikation och från bankens camt.054.
- **Berörd kod:** `autogiro/autogiro-store.ts`, `applyPayments()` (rad 352–405), särskilt reservvägen på OCR (rad 366–373). Även `payments/bank-import.ts`.
- **Bedömning:**
  - Reservvägen bokar en betalning på OCR när ingen planerad dragning finns. Den kontrollerar inte om samma belopp och OCR redan är bokat från en annan fil. Samma fil två gånger stoppas (unik sha256), men samma betalning i två olika specifikationer stoppas inte.
  - Om Danske Bank också redovisar autogirobetalningarna styckvis med OCR i camt.054 bokas de en gång till. Den andra betalningen blir ej fördelad (fakturan är redan betald), så hyresgästen ser ett tillgodo. Redovisar banken bara en klumpsumma per dag blir det ingen dubblett, men posten blir omatchad.
- **Befintliga skydd:** En dragning som redan är `paid` bokas inte igen, och det finns högst en dragning per faktura.
- **Åtgärd:** Bestäm att Autogiro bara bokas från Bankgirots fil. I camt-importen ska autogiroposter (känns igen på bankgiro eller typkod) markeras som "hanterad via Autogiro". Lägg till ett gemensamt externt id på `payment` med unikt index.
- **Regressionstester:** Samma betalning i två specifikationer. Autogiro bokat och samma OCR i camt.
- **Kvarstående risk:** Beror på hur Danske Bank redovisar Autogiro i camt.054. Det måste frågas när camt.054 beställs.
- **Status:** Åtgärdat i koden i A4. Regeln är att Autogiro bara bokas från Bankgirots fil. En post i bankens fil som matchar en avi som dras med Autogiro blir att granska, med förklaring om avin redan är betald. Samma dragning (betalarnummer, referens, datum, belopp) får ett externt id och bokas bara en gång, även från olika specifikationer. Reservvägen på OCR bokar inte på en avi som redan är betald. Test: `autogiro.test.ts`. Hur Danske Bank redovisar Autogiro i camt.054 är fortfarande inte verifierat med riktiga filer.

## 6. För generösa läsbehörigheter

- **Risk:** Användare ser mer personuppgifter än rollen kräver.
- **Berörd kod:** `auth/request-context.ts` (läsning kräver bara att man har en roll i bolaget), `customers/customers.controller.ts`, `common/personal-id.ts`, `autogiro/autogiro.controller.ts` (rad 98, 166, 319, 347), `vacancies/vacancies.controller.ts`, `gdpr/extract.ts`, `imports/*`.
- **Befintliga skydd nu:** PR #38 (migrering 0023) inför `customer.personal_id.read`. Attestant och läsbehörig ser personnummer maskerade i kundregistret, avtalsdetaljer och avtals-PDF, fakturadetaljer samt i autogiromedgivanden och autogiroblanketter (`guardPersonalId`, `guardHolderId` i `common/personal-id.ts`). Rättat i runda 2: första versionen av detta dokument sa felaktigt att maskningen bara gällde kundregistret. Bolagsisoleringen (RLS) är verifierad i databasen.
- **Kvar:** Kontonummer i autogiromedgivanden visas omaskerat. Autogirofiler (`GET /autogiro/files/:id/download`) och bankfiler kan laddas ner av alla roller och innehåller personnummer och kontonummer. Intresseanmälningar (`vacancies`), importrader (`imports/*`) och inkassounderlag (`collection/collection-pdf.ts`) visar personnummer omaskerat.
- **Åtgärd:** Använd samma maskning i autogiro, intresselista, import och PDF. Lägg till egen behörighet för nedladdning av bankfiler och autogirofiler. Logga visning av omaskerat personnummer.
- **Regressionstester:** Läsbehörig och attestant mot varje endpoint som returnerar personnummer eller kontonummer.
- **Kvarstående risk:** Medel tills alla vägar är täckta.
- **Status:** Åtgärdat i A5. Kontonummer i autogiromedgivanden visas som `***6543` för roller utan `customer.personal_id.read`. Inkassoärenden (lista, detalj, export och PDF) visar personnummer maskerat för samma roller. Autogirofiler laddas bara ner med den nya rättigheten `bank_file.download` (koncernadministratör, ekonomi, revisor); bankfiler sparas inte med innehåll och kan inte laddas ner. Importens rader, händelser och detalj kräver `import.manage`. Intresseanmälningar sparar inget personnummer (det anges först när hyresgästen skapas), så där fanns inget att maskera. Kvar: loggning av visning av omaskerat personnummer. Test: `qa-a5-personuppgifter.test.ts`.

## 7. Engångskoder, tvåstegsverifiering och klartextfallback

- **Berörd kod:** `auth/auth.service.ts` (`loginMfa`, `setPasswordWithToken`, `tokenInfo`), `auth/totp.ts` (`sealSecret`, rad 95–98), `auth/rate-limit.ts`.
- **Bedömning:**
  - **`sealSecret`: bekräftat.** Saknas `AUTH_SECRET` sparas TOTP-hemligheten som `plain:…`. I Render sätts nyckeln automatiskt, men inget hindrar en produktionsstart utan den. Allvar: medel.
  - **Försöksgränsen: bekräftat.** Kontrollen `attempts >= 5`, IP-gränsen och kontospärren läses före en `await` och räknas upp efteråt. Många parallella anrop med samma biljett kommer alla förbi gränsen. Det kräver rätt lösenord men gör det möjligt att gissa betydligt fler än 5 engångskoder per inloggning. Allvar: medel.
  - **Återanvänd TOTP-kod: bekräftat, låg risk.** `totpLastStep` läses och skrivs utan villkor, så samma kod kan användas i två parallella inloggningar. Det kräver lösenordet och koden samtidigt.
  - **`setPasswordWithToken`: bekräftat, låg risk.** Länken kontrolleras och markeras som använd i två steg. Två samtidiga anrop med samma länk lyckas båda, men bara den som har länken kan göra det.
- **Befintliga skydd:** Hashade engångslänkar med utgångstid, spärr efter 5 fel, sessioner återkallas vid nytt lösenord.
- **Åtgärd:** Ta biljetten och länken atomärt (`update … set used_at = now() where … and used_at is null returning`, eller `attempts = attempts + 1 … returning` före kontrollen). Uppdatera `totp_last_step` villkorat (`where totp_last_step is null or totp_last_step < $step`). Vägra start i produktion utan `AUTH_SECRET` och `APP_SECRET_KEY`. Kräv tvåsteg för alla interna användare.
- **Regressionstester:** 20 parallella fel koder ger högst 5 försök. Samma kod i två parallella inloggningar ger bara en session. Samma länk två gånger parallellt ger bara ett lyckat svar.
- **Status:** Åtgärdat. Atomära biljetter, länkar och `totp_last_step` i QA (PR #68). I A2 vägrar API:et starta i drift (`NODE_ENV=production` eller `COOKIE_SECURE=true`) utan `AUTH_SECRET`, `APP_SECRET_KEY` och `APP_URL` (`config/startup-check.ts`), så klartextfallbacken kan inte inträffa där. Krav på tvåsteg för alla interna användare är en inställning ägaren slår på (Administration → Säkerhet), inte tvingat i koden.

## 8. GDPR täcker inte senare moduler

- **Berörd kod:** `gdpr/gdpr.ts`, `gdpr/extract.ts`, migreringarna 0016, 0021, 0026.
- **Bedömning, bekräftat:** Gallringen och registerutdraget nämner inte `autogiro_mandate` (kontoinnehavarens personnummer, kontonummer och namn), `autogiro_file` (filinnehåll med samma uppgifter), `autogiro_payment`, `collection_case`, `payment_plan` eller `key_receipt` (mottagarens namn och telefon). En anonymiserad kund kan alltså ha kvar personnummer och bankkonto i autogirotabellerna. `bank_transaction`, `work_order`, `document`, `invoice_delivery` och revisionsloggen omfattas redan.
- **Åtgärd:** Ta med autogiro, inkasso, avbetalningsplaner och nycklar i gallringen och registerutdraget. Spärra anonymisering medan ett aktivt medgivande eller inkassoärende finns. Följ bokföringslagens 7 år för det som är räkenskapsinformation (autogirofiler som underlag för betalning). Lägg till ett test som listar alla tabeller med `customer_id` och misslyckas om en tabell saknas i gallringen.
- **Regressionstester:** Anonymiserad kund med medgivande, inkasso, avbetalningsplan och nyckel har inga personuppgifter kvar utanför bokföringsunderlag.
- **Kvarstående risk:** Säkerhetskopior gallras inte. Det ska beskrivas i rutinen för backup (lagringstid).
- **Status:** Åtgärdat i A5 (migrering 0044). Anonymiseringen tar bort kontonummer, personnummer och namn i autogiromedgivanden, mottagarens namn och telefon i nyckelkvittenser och fria anteckningar i inkassoärenden och avbetalningsplaner, även i revisionsloggen. Kunden kan inte anonymiseras medan ett medgivande inte är avslutat, ett inkassoärende pågår, en avbetalningsplan är aktiv eller en nyckel är ute. Autogirofiler töms när bokföringens lagringstid gått ut. Registerutdraget har nya avsnitt för autogiro, inkasso, avbetalningsplaner och nyckelkvittenser. Testet `qa-gdpr-tackning.test.ts` har inga kända luckor kvar.

## 9. SIE-export kan ångras efter import i Hogia

- **Berörd kod:** `accounting/accounting.controller.ts` (`remove`, rad 210–222), `accounting/sie-export.ts`, `0010_sie_export.sql`.
- **Bedömning, bekräftat:** Den senaste exporten kan alltid ångras. Då kommer samma händelser med i nästa export. Har filen redan lästs in i Hogia bokförs de två gånger. Kommentaren varnar för det, men systemet vet inte om filen är inläst.
- **Befintliga skydd:** Bara den senaste exporten kan ångras. Exporten spärras mot samtidiga körningar, obalanserade verifikationer stoppas och ändringar efter export blir rättelseverifikationer.
- **Åtgärd:** Status per export: skapad → nedladdad → markerad inläst i Hogia. När den är markerad som inläst kan den inte ångras, bara rättas. Lägg till en avstämningsrapport (summa per konto och period) att jämföra med Hogia.
- **Regressionstester:** En inläst export kan inte ångras. En ångrad export kommer med i nästa export exakt en gång.
- **Status:** Åtgärdat i A3 (migrering 0041). Exporten visar om filen är hämtad och kan markeras som inläst under Bokföring → Gjorda exporter. En inläst export kan inte ångras, varken i appen eller direkt i databasen, och markeringen kan inte tas bort. Avstämningsrapporten per konto och period återstår (A8). Test `qa-a3-bokforing.test.ts`.

## 10. Referensränta och rätt till påminnelseavgift

- **Berörd kod:** `collection/late-interest.ts` (`rateOn`, rad 23–30), `payments/reminders.ts`, `0006_betalningar.sql:22`, `0016_drojsmalsranta_inkasso.sql:31`.
- **Bedömning:**
  - **Referensränta: bekräftat.** `rateOn` tar senaste kända referensränta. Har ingen ny lagts in för halvåret (Riksbanken fastställer den 1 januari och 1 juli) används den gamla utan varning. Saknas alla blir den 0 + marginal.
  - **Påminnelseavgift: bekräftat som saknad regel.** Avgiften är spärrad till högst 60 kr och tas bara en gång, men systemet vet inte om den är avtalad i förväg. Det krävs enligt lagen om ersättning för inkassokostnader.
- **Åtgärd:** Stoppa räntedebitering för dagar efter ett halvårsskifte där referensräntan saknas, och varna på startsidan. Lägg till en inställning per bolag och avtalstyp, "påminnelseavgift avtalad", som krävs för att avgiften ska tas ut. Låt en redovisningskunnig person granska reglerna.
- **Regressionstester:** Ränta över 1 januari utan ny referensränta stoppas. Avgift utan avtalad rätt blir 0.
- **Status:** Åtgärdat i A3 (migrering 0041). Räntan räknas bara till och med sista dagen med känd referensränta. Inkasso → Dröjsmålsränta och startsidan varnar, och koncernadministratören lägger in räntan direkt i varningen. Det gick tidigare inte alls att spara en ny referensränta (BUG-019, rättat). Påminnelseavgift tas bara ut när bolaget har bocken "Påminnelseavgiften är avtalad i hyresavtalen" (Bolag → Påminnelser). Bolag som fanns före migreringen och hade en avgift fick bocken, så att inget ändras för dem; nya bolag börjar utan. Inställningen gäller per bolag, inte per avtalstyp. Reglerna bör fortfarande granskas av en redovisningskunnig person.

## 11. Säkerhetsrubriker saknas

- **Berörd kod:** `apps/web/next.config.ts`.
- **Bedömning:** Det finns ingen Content-Security-Policy, `frame-ancestors`/X-Frame-Options, HSTS, `X-Content-Type-Options` eller Referrer-Policy. Utan `Referrer-Policy` kan tokenlänkar (felanmälan, arbetsorder) läcka via hänvisningsinformation.
- **Åtgärd:** `headers()` i next.config. Börja med CSP i rapportläge.
- **Status:** Åtgärdat i A2. Webben skickar CSP (bara egen adress, `frame-ancestors 'none'`), X-Frame-Options DENY, nosniff, Referrer-Policy same-origin, HSTS, Permissions-Policy och COOP. CSP:n infördes direkt i skarpt läge eftersom klickroboten (36 flöden) och alla 34 menysidor kördes utan en enda blockering; roboten larmar nu om CSP stoppar något. API:et skickar nosniff, X-Frame-Options och Referrer-Policy och har inte längre `X-Powered-By: Express`.

## 12. Lösenordslänk byggs från Host om APP_URL saknas

- **Berörd kod:** `auth/security.ts` (`appUrl`, rad 146–152).
- **Bedömning:** Utan `APP_URL` byggs länken i e-posten från `X-Forwarded-Host`/`Host`, som en angripare styr. Mottagaren kan då få en länk till angriparens sida. `APP_URL` är satt i Render.
- **Åtgärd:** Kräv `APP_URL` i produktion.
- **Status:** Åtgärdat i A2. API:et startar inte i drift utan `APP_URL` som börjar med https://.

## 13. Spärr mot gissningsförsök i minnet

- **Berörd kod:** `auth/rate-limit.ts`, `app.ts:110` (`trust proxy 'loopback'`).
- **Bedömning:** Räknarna nollställs vid omstart och delas inte mellan instanser. Bakom Next-proxyn och Renders lastbalanserare är det inte kontrollerat att `req.ip` blir användarens riktiga adress. Kontospärren ligger i databasen och fungerar oavsett.
- **Åtgärd:** Kontrollera IP-adresserna i inloggningsloggen i testmiljön. Flytta räknarna till databasen. Sätt en gräns för anropsstorlek (`json` limit).
- **Status:** Åtgärdat i A2. Räknarna ligger i tabellen `rate_limit_hit` (migrering 0040) med hashad nyckel, och kontroll plus räkning sker under lås, så 20 samtidiga försök mot gränsen 5 släpper igenom exakt 5. JSON-gränsen är redan 100 kB (Nests standard). Lokalt kontrollerat: Next skickar vidare `X-Forwarded-For` och API:et tar adressen längst till höger som inte är lokal, så bakom Renders lastbalanserare blir det besökarens adress om Render lägger till den sist. **Kvar för ägaren:** jämför IP-adressen i Administration → Användare → Inloggningslogg med din egen adress.

## 14–16. Redan åtgärdat i PR #38

- **"I dag" i UTC:** `today()`/`currentYear()` räknar nu i svensk tid (`common/money.ts`), databasen har tidszonen Europe/Stockholm (migrering 0024) och CI kör med `TZ=Europe/Stockholm`. Test `svensk-tid.test.ts`.
- **Lösenordslänk till avsändaren:** Länken skickas bara med e-post. Den visas bara för koncernadministratören när e-post inte kunde skickas (`users/users.controller.ts`). Test i `auth-security.test.ts`.
- **CI:** `.github/workflows/ci.yml` kör typkontroll, tester, bygge och `pnpm audit`. Det röda testet och typfelen är rättade. Kvar: att i GitHub kräva grön kontroll före sammanslagning (Settings → Branches).

## 17. Avrundning av negativa belopp

- **Berörd kod:** `billing/billing-rules.ts` (`vatFor`), `invoices.controller.ts:384`, `collection/collection.ts:274–285`.
- **Bedömning:** `Math.round(-62.5)` ger −62 men `Math.round(62.5)` ger 63. Hel kreditering speglar originalets moms och påverkas inte. Delkreditering och inkassots fördelning över rader kan skilja 1 öre mot en symmetrisk avrundning.
- **Åtgärd:** Symmetrisk avrundning (tecken × avrundat absolutbelopp) i `vatFor`, med test.
- **Status:** Åtgärdat i A1 (`vatFor` avrundar nu −62,5 till −63). Inkassots fördelning över rader (`collection.ts`) räknar fortfarande med `Math.round`, men den sista raden tar resten och totalen sätts exakt, så summan stämmer.

---

## Runda 2 (ChatGPT, commit ee718c0)

ChatGPTs kontroll av PR #38 stämmer i sak. Två punkter rättar detta dokument: maskningen av personnummer är bredare än vad som först stod (se 6), och kravet på grön CI före sammanslagning (branch protection) måste slås på av ägaren i GitHub. Det går inte att se härifrån om det är gjort. Frontenden räknar också dagens datum i svensk tid (`todayIso()` med `Europe/Stockholm` i `apps/web/src/lib/format.ts`). Det är kontrollerat i runda 2.

### 18. Lösenordslänk visas för koncernadministratören när e-post misslyckas

- **Berörd kod:** `users/users.controller.ts` (`sendInvite`, rad 316–345).
- **Bedömning:** Länken visas bara när e-posten inte kunde skickas och avsändaren är koncernadministratör. Det är ett medvetet val. Koncernadministratören kan redan nollställa tvåsteg, inaktivera och bjuda in alla, så hen får ingen ny makt. Länken loggas inte i klartext.
- **Åtgärd:** Visa länken bara när e-post inte är konfigurerad (testläge), inte vid tillfälliga e-postfel. Kräv att koncernadministratören själv har tvåsteg påslaget.
- **Status:** Åtgärdat i A2: länken visas bara i testläge för e-post, inte vid tillfälligt fel eller spärrad adress. Kravet att koncernadministratören själv har tvåsteg lämnas till inställningen i Administration → Säkerhet.

### 19. Dubblerade rader vid nyckelåterlämning

- **Risk:** Nyckelregistret visar fel antal nycklar. Fler nycklar kan registreras som borttappade eller återlämnade än som lämnats ut.
- **Berörd kod:** `keys/keys.ts`, `returnSchema` (rad 88) och `registerReturn()` (rad 294–322).
- **Grundorsak:** Utlämningen avvisar samma nyckel två gånger (`superRefine`), men återlämningen gör det inte. Varje rad jämförs med samma antal ute. Databasen har ingen regel om att återlämnat och borttappat högst får vara det utlämnade antalet.
- **Återskapat:** Test mot API:t. 2 exemplar var ute. Två rader med "2 borttappade" för samma kvittensrad gav svar 200. Efteråt var antalet ute −1, nyckelns totala antal 0 och lediga 1.
- **Befintliga skydd:** En enskild rad över antalet ute stoppas, och advisory lock per bolag skyddar mot samtidiga återlämningar.
- **Åtgärd:** Avvisa dubbletter av `lineId` (samma `superRefine` som vid utlämning). Lägg till en databastrigger som stoppar att summan av `key_return.count` per rad överstiger `key_receipt_line.count`.
- **Regressionstester:** Dubblerad rad ger 400. Summan av återlämnat och borttappat kan aldrig bli större än det utlämnade antalet.
- **Status:** Bekräftat. Allvar: medel (fel i registret över fysisk åtkomst, inga pengar).

### 20. Nyckel kontrolleras inte mot objekt och avtal

- **Berörd kod:** `keys/keys.ts`, `createReceipt()` (rad 211–292).
- **Bedömning:** Nyckeln måste höra till fastigheten. En nyckel med `object_id` (en lägenhetsnyckel) kan ändå lämnas ut på en kvittens för en annan lägenhet i samma fastighet. Ett angivet `contractId` kontrolleras mot hyresgästen men inte mot objektet. Det kan vara rätt i undantagsfall, t.ex. när en hantverkare får nycklar till flera lägenheter. Därför är det ingen säkerhetsbrist, men det ger fel uppgifter i registret.
- **Åtgärd:** Varna (inte stoppa) när en objektnyckel lämnas ut på en kvittens för ett annat objekt. Kontrollera att avtalet omfattar objektet.
- **Status:** Åtgärdat i A9. Kvittensen sparas med en varning som visas direkt efter utlämningen. Ett angivet avtal som inte omfattar kvittensens objekt ger 400. Test: `qa-a9-nycklar.test.ts`.

### 21. Samtidiga kontroller på samma krav

- **Berörd kod:** `compliance/compliance.controller.ts`, `addInspection()` (rad 607–645) och `ownItem()` (rad 244).
- **Bedömning:** Kravet läses utan lås. Registrerar två personer kontroller på samma krav samtidigt kan en äldre kontroll skriva över `last_done`/`next_due` från en nyare. Det är möjligt i koden men osannolikt i praktiken. ChatGPT bedömde det som hög risk, vilket är för högt.
- **Åtgärd:** `select … for update` i `ownItem` när kravet ska ändras, och beräkna `last_done`/`next_due` från alla kontroller i stället för att jämföra med det lästa värdet.
- **Status:** Bekräftat i kod. Allvar: låg.

### 22. Fel nästa datum när den enda kontrollen tas bort

- **Risk:** En lagstadgad kontroll (t.ex. OVK) ser ut att vara gjord fast den inte är det. Bevakningen larmar inte, och kontrollen kan missas.
- **Berörd kod:** `compliance/compliance.controller.ts`, `removeInspection()` (rad 664–690).
- **Grundorsak:** När sista kvarvarande kontroll tas bort behålls kravets nuvarande `next_due`. Det värdet har redan flyttats fram av den borttagna kontrollen. Det ursprungliga datumet sparas inte.
- **Återskapat:** Test mot API:t. Ett krav med intervall 36 månader och nästa datum om 5 dagar fick en kontroll i dag, och nästa datum blev 2029-11-29. När kontrollen togs bort blev `last_done` tomt, men nästa datum stod kvar på 2029-11-29 med status "ok". Rätt hade varit om 5 dagar och status "snart".
- **Befintliga skydd:** Finns det en tidigare kontroll räknas datumet om korrekt (test "räknar om datumen när en felregistrerad kontroll tas bort").
- **Åtgärd:** Spara kravets bevakningsdatum före första kontrollen (`initial_next_due`) och återställ till det. Hellre makulering än borttagning (se 26).
- **Regressionstester:** Ta bort den enda kontrollen och få tillbaka det ursprungliga datumet och statusen.
- **Status:** Bekräftat. Allvar: hög (kan leda till en missad myndighetskontroll).

### 23. Tvåminutersregel i bokföringen av betalningar

- **Berörd kod:** `accounting/accounting-events.ts`, `collectEvents()` (rad 184–230).
- **Bedömning:** En fördelning räknas till betalningen om den skapades inom 2 minuter från betalningen. Annars blir den en senare händelse: förskott mot kundfordran på fördelningsdagen. I dag fungerar det, eftersom betalning och fördelning skapas i samma transaktion och `now()` i PostgreSQL är samma under hela transaktionen. Regeln är ändå skör. En betalning som registreras och sedan fördelas för hand inom 2 minuter blir en annan bokning än om det dröjer 3 minuter. Det går inte att se i data vilken regel som gällde.
- **Åtgärd:** Ny kolumn `payment_allocation.at_payment boolean`, satt när fördelningen görs i samma anrop som betalningen. Bokföringen läser kolumnen i stället för tiden. Befintliga rader fylls i med dagens regel i migreringen, så att redan exporterade händelser inte ändras.
- **Regressionstester:** Fördelning direkt, efter 1 minut och efter 3 minuter ger förväntad bokning. Månadsskifte mellan betalning och fördelning.
- **Status:** Åtgärdat i A3 (migrering 0041). `payment_allocation.at_payment` sätts av databasen: sant när fördelningen görs i samma transaktion som betalningen. Befintliga rader fick den gamla tvåminutersregeln, så redan exporterade händelser ändras inte. En fördelning för hand direkt efter en registrering blir nu alltid en egen händelse (förskott mot kundfordran).

### 24. Nyckelkvittenser visar dagens kunduppgifter

- **Berörd kod:** `keys/keys.ts` (`RECEIPT_SELECT`, `receiptDetail`), `keys.controller.ts` (`pdf`).
- **Bedömning:** PDF:en byggs varje gång från dagens kundregister och nyckelregister. Byter kunden namn, eller anonymiseras kunden, ändras en underskriven kvittens i efterhand.
- **Åtgärd:** Spara mottagarens namn och nyckelns märkning på kvittensen när den skapas, och spara den underskrivna PDF:en med kontrollsumma.
- **Status:** Åtgärdat i A9 (migrering 0045). Mottagarens namn och nyckelns märkning och beskrivning sparas på kvittensen och dess rader när den skapas, och befintliga kvittenser fick dagens värden. Lista, detalj, PDF och Mina sidor visar de sparade värdena. Den underskrivna PDF:en sparas inte; kvittensen kan återskapas ur sparade värden.

### 25. Underskrivna nyckelkvittenser kan raderas

- **Berörd kod:** `keys/keys.controller.ts`, `remove()` (rad 234–244). `keys/keys.ts:262` (kvittensnummer = högsta + 1).
- **Bedömning:** En kvittens utan återlämningar kan raderas även när den är underskriven. Raderas den senaste återanvänds dess nummer. Raderingen tar inte samma lås som återlämningen, så i värsta fall raderas en återlämning som registreras samtidigt (kaskad).
- **Åtgärd:** Underskrivna kvittenser makuleras med orsak i stället för att raderas. Nummerserie som inte återanvänds. Samma advisory lock i `remove()`.
- **Status:** Åtgärdat i A9 (migrering 0045). En underskriven kvittens kan inte tas bort (409, även direkt i databasen via trigger) eller ändras tillbaka till ej underskriven, bara makuleras med orsak (`POST /keys/receipts/:id/void`). Makulerade kvittenser räknas inte som utlämnade nycklar och kan inte få återlämningar. Kvittensnummer tas från en räknare per bolag (`key_receipt_counter`) och återanvänds aldrig. `remove()` tar samma lås som utlämning och återlämning.

### 26. Kontrollprotokoll och dokument kan raderas

- **Berörd kod:** `compliance/compliance.controller.ts` (`removeInspection`, `removeDocument`), `0025_myndighetskrav.sql:45` och `:82` (`on delete cascade` från fastighet till krav till kontroller).
- **Bedömning:** Även underskrivna kontroller och protokoll kan raderas. Revisionsloggen sparar raderna, men inte filerna. Kaskaden från fastighet raderar all kontrollhistorik om en fastighet tas bort. En fastighet med hyresobjekt kan inte tas bort (`properties.controller.ts:136`), men en fastighet utan objekt och med bara krav kan det.
- **Åtgärd:** Makulering med orsak för underskrivna kontroller. Dokument på underskrivna kontroller får inte raderas. Byt `on delete cascade` mot `restrict` för kontroller.
- **Status:** Åtgärdat i A10 (migrering 0042). En underskriven kontroll kan inte tas bort (409), bara makuleras med orsak (`POST /compliance/inspections/:id/void`); makulerade kontroller räknas inte när nästa datum beräknas. Dokument på underskrivna kontroller kan inte tas bort. Båda spärrarna finns också som triggrar i databasen. Kontroller har `on delete restrict` mot kravet, och en fastighet med utförda kontroller kan inte tas bort. Test: `compliance.test.ts`, klickrobot `myndighetskrav.spec.ts`.

### 27. Läsbehörighet i nyckelregistret

- **Berörd kod:** `keys/keys.controller.ts`.
- **Bedömning:** Ändringar kräver `key.manage`. Läsning kräver bara en roll i bolaget, som överallt i systemet (se 6). Nyckelregistret visar vem som har nycklar till vilken lägenhet och vilket låssystem som används. Det är känsligt för fysisk säkerhet.
- **Åtgärd:** Egen läsbehörighet `key.read` för förvaltare och koncernadministratör. Dölj låssystem för övriga.
- **Status:** Åtgärdat i A9. Nyckelregistret (översikt, nycklar, kvittenser, PDF) läses bara i bolag där användaren har `key.read` (koncernadministratör, ekonomi, förvaltare) eller `key.manage`. Övriga roller ser inte registret alls, så låssystemet syns inte heller. Hyresgästen ser sina egna kvittenser på Mina sidor som förut.

### 28. Dokumentuppladdning upp till 200 MB per anrop

- **Berörd kod:** `compliance/compliance.controller.ts`, `addDocuments()` (rad 692–740), `MAX_DOCS`/`MAX_DOC_BYTES`.
- **Bedömning:** Upp till 10 filer à 20 MB läses in i minnet (multer memory storage). Testmiljön har 512 MB som delas mellan webb och API, så ett enda anrop kan få tjänsten att krascha. Filtypen kontrolleras bara mot MIME-typen som webbläsaren anger. Filerna visas med rätt `content-type` och `nosniff`, så risken för att köra kod i webbläsaren är låg.
- **Åtgärd:** Total gräns per anrop (t.ex. 25 MB), kontroll av filens första byte (PDF, PNG, JPEG, Office), samma gräns för leverantörsfakturor och felanmälan.
- **Status:** Åtgärdat i A10. Alla uppladdningar (multipart) stoppas innan de läses in om de saknar storlek (411) eller är större än 30 MB per anrop (413); importen får 80 MB. Filens första byte kontrolleras mot filtypen (`common/file-check.ts`) för myndighetskrav, felanmälan och leverantörsfakturor; filer som inte stämmer hoppas över eller avvisas.

### Nya moduler: övrigt

- **Revisionslogg:** Både nyckel- och kravtabellerna har revisionslogg (`app.audit()`, migrering 0025 och 0026).
- **GDPR:** `key_receipt` har mottagarens namn och telefon men saknas i gallringen och registerutdraget (som autogiro, se 8). Läggs till i A5.


## Det som är bra och ska behållas

Båda granskningarna lyfter fram samma grund: radnivåsäkerhet (RLS) i PostgreSQL på alla bolagstabeller (verifierat i databasen), belopp i heltal öre, fakturanummer utan luckor i samma transaktion, låsta utfärdade fakturor, historiska hyresrader, förhandsgranskning och kontroller före avisering, revisionslogg i databasen, testläge för e-post, SIE-export med rättelseverifikationer, parametriserad SQL och integrationstester mot riktig PostgreSQL.
