# Säkerhets- och korrekthetsgranskning

Senast uppdaterad: 2026-11-29, mot `main` commit `174e5d3`.

Underlag:
1. Claudes granskning av commit `8a9b833`. Den kördes med migreringar och alla tester mot en riktig PostgreSQL.
2. ChatGPTs oberoende statiska granskning av samma commit.
3. Kontroll av varje fynd mot `174e5d3`. Två fynd är återskapade med ett test mot API:t.

Statusvärden: **Bekräftat**, **Delvis bekräftat**, **Motbevisat**, **Redan åtgärdat**, **Kräver verifiering**.
Allvar: **Kritisk**, **Hög**, **Medel**, **Låg**.

## Översikt

| # | Fynd | Källa | Status | Allvar | Åtgärd |
|---|---|---|---|---|---|
| 1 | Kända hål i beroenden (Next.js m.fl.) | Båda | Redan åtgärdat (PR #38), rest kvar | Kritisk → Låg | A6 |
| 2 | Överkreditering av faktura | ChatGPT | **Bekräftat, återskapat** | Hög | A1 |
| 3 | Samtidiga betalningar överbetalar faktura | Båda | **Bekräftat, återskapat** | Hög | A1 |
| 4 | Dublettskydd och matchning vid bankimport | ChatGPT | Delvis bekräftat | Medel | A4 |
| 5 | Dubbelregistrering Autogiro och bankimport | ChatGPT | Kräver verifiering | Medel | A4 |
| 6 | För generösa läsbehörigheter | Båda | Delvis åtgärdat (PR #38) | Medel | A5 |
| 7 | Engångskoder, tvåsteg och klartextfallback | Båda | Delvis bekräftat | Medel | A2 |
| 8 | GDPR täcker inte senare moduler | ChatGPT | Bekräftat | Medel | A5 |
| 9 | SIE-export kan ångras efter import i Hogia | ChatGPT | Bekräftat | Medel | A3 |
| 10 | Referensränta och rätt till påminnelseavgift | Båda | Bekräftat | Medel | A3 |
| 11 | Säkerhetsrubriker saknas | Claude | Bekräftat | Medel | A2 |
| 12 | Lösenordslänk byggs från Host om APP_URL saknas | Claude | Bekräftat | Medel | A2 |
| 13 | Spärr mot gissningsförsök ligger i minnet | Claude | Bekräftat | Medel | A2 |
| 14 | "I dag" räknades i UTC | Claude | Redan åtgärdat (PR #38) | – | – |
| 15 | Lösenordslänk visades för den som skickade den | Claude | Redan åtgärdat (PR #38) | – | – |
| 16 | Ingen CI, rött test på main | Claude | Redan åtgärdat (PR #38) | – | – |
| 17 | Avrundning av negativa belopp (kredit) | Claude | Kräver verifiering | Låg | A1 |

Åtgärdsnumren (A1–A8) finns i `PRODUCTION_READINESS.md`.

---

## 1. Kända säkerhetshål i beroenden

- **Risk:** Next.js 15.5.4 hade ett publicerat hål för fjärrkörning av kod (React Server Components). Testmiljön ligger öppen på internet.
- **Berörd kod:** `apps/web/package.json`, `apps/api/package.json`, `pnpm-workspace.yaml`.
- **Grundorsak:** Beroenden låstes vid bygget och har inte bevakats.
- **Befintliga skydd nu:** PR #38 uppdaterade till next 15.5.29, react 19.1.10, fast-xml-parser 4.5.7, nodemailer 10.6.1 och drizzle-orm 0.45.4. Dependabot är på, och CI stoppar kritiska hål (`pnpm audit --audit-level critical`). `pnpm audit --prod` visar nu 1 hög (zod 3, rättat först i zod 4) och 1 låg (fast-xml-parser, rättat i 5.x).
- **Åtgärd:** Byt till zod 4 och fast-xml-parser 5 i egen PR. Rotera hemligheter i testmiljön (Brevo-nyckel, Neon-lösenord, `SEED_ADMIN_PASSWORD`), eftersom miljön var sårbar 2026-11-26 till 2026-11-29. Den har bara påhittade data, och `APP_SECRET_KEY` skyddar ännu ingen riktig banknyckel.
- **Regressionstester:** Hela sviten och bygget i CI.
- **Kvarstående risk:** Låg. Zod-hålet kräver mycket stora anrop. Gränser för anropsstorlek (se 13) minskar det.
- **Status:** Redan åtgärdat, rest kvar.

## 2. Överkreditering av faktura

- **Risk:** En faktura kan krediteras med mer än sitt belopp. Kundreskontran visar då ett tillgodo som inte finns, och bokföringen får för stor kreditering.
- **Berörd kod:** `apps/api/src/billing/invoices.controller.ts`, `credit()` (rad 346–410).
- **Grundorsak:** (a) Varje rad i begäran jämförs med radens kvarvarande belopp, men samma `lineId` kan förekomma flera gånger. (b) Fakturan låses inte, så två samtidiga krediteringar utgår från samma kvarvarande belopp. (c) Databasen har ingen regel om att summan av krediteringar per rad högst får vara radens belopp.
- **Återskapat:** Test mot API:t. En faktura på 93 750 kr (netto 75 000 kr) krediterades med två rader à 50 000 kr för samma fakturarad. Svaret blev 201, kreditfakturan blev −125 000 kr och fakturans saldo −31 250 kr.
- **Befintliga skydd:** En för stor enskild rad stoppas, och en helt krediterad faktura kan inte krediteras igen (test `billing.test.ts`, "krediterar del av en faktura och sedan resten, men aldrig mer").
- **Åtgärd:** Avvisa dubbletter av `lineId`. Lås ursprungsfakturan (`select … for update`) innan kvarvarande belopp läses. Lägg till en databastrigger som stoppar krediteringar över radens belopp.
- **Regressionstester:** Dubblerad rad ger 400. Två och fyra samtidiga krediteringar ger högst radens belopp. Delkreditering följd av full kreditering ger saldo exakt 0.
- **Kvarstående risk:** Ingen känd efter åtgärd.
- **Status:** Bekräftat.

## 3. Samtidiga betalningar överbetalar en faktura

- **Risk:** Registreras flera betalningar mot samma faktura samtidigt, t.ex. vid ett dubbelklick, en bankfil och Autogiro samtidigt eller två användare, kopplas hela beloppet till fakturan varje gång. Fakturan blir överbetald i stället för att överskottet ligger kvar som ej fördelat.
- **Berörd kod:** `apps/api/src/payments/payment-store.ts`, `allocatePayment()` (rad 78) och `openInvoices()`. Även `invoices.controller.ts` (`pay()`) och `bookTransaction()`.
- **Grundorsak:** Saldot läses från vyn `invoice_balance` utan att fakturan låses. Triggern `check_payment_usage` (`0006_betalningar.sql:119`) skyddar bara betalningens sida, inte fakturans.
- **Återskapat:** Fyra samtidiga `POST /invoices/:id/payments` på hela saldot (93 750 kr) gav fyra svar 201 och saldo −281 250 kr. Görs samma sak efter varandra stoppas den andra med 409.
- **Befintliga skydd:** Spärren i följd (409), och en betalning kan inte fördelas på mer än sitt belopp.
- **Åtgärd:** Lås fakturorna (`for update`, i fast ordning efter id för att undvika dödlägen) innan saldot läses i `allocatePayment`. Lägg till en constraint trigger som stoppar fördelning över fakturans saldo. Samla all fördelning i `allocatePayment` och låt `pay()`, bankimport och Autogiro gå via den.
- **Regressionstester:** 2, 4 och 10 samtidiga betalningar ger saldo ≥ 0 och resten som ej fördelat. Samma sak med bankfil och manuell registrering samtidigt.
- **Kvarstående risk:** Låg efter åtgärd.
- **Status:** Bekräftat.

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
- **Status:** Delvis bekräftat.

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
- **Status:** Kräver verifiering.

## 6. För generösa läsbehörigheter

- **Risk:** Användare ser mer personuppgifter än rollen kräver.
- **Berörd kod:** `auth/request-context.ts` (läsning kräver bara att man har en roll i bolaget), `customers/customers.controller.ts`, `common/personal-id.ts`, `autogiro/autogiro.controller.ts` (rad 98, 166, 319, 347), `vacancies/vacancies.controller.ts`, `gdpr/extract.ts`, `imports/*`.
- **Befintliga skydd nu:** PR #38 (migrering 0023) inför `customer.personal_id.read`. Attestant och läsbehörig ser personnummer maskerade i kundregistret. Bolagsisoleringen (RLS) är verifierad i databasen.
- **Kvar:** Maskningen gäller bara `customers.controller.ts`. Autogiromedgivanden visar kontoinnehavarens personnummer och kontonummer, och autogirofiler kan laddas ner av alla roller. Intresseanmälningar, importrader, inkassounderlag och avtals-PDF visar personnummer omaskerat.
- **Åtgärd:** Använd samma maskning i autogiro, intresselista, import och PDF. Lägg till egen behörighet för nedladdning av bankfiler och autogirofiler. Logga visning av omaskerat personnummer.
- **Regressionstester:** Läsbehörig och attestant mot varje endpoint som returnerar personnummer eller kontonummer.
- **Kvarstående risk:** Medel tills alla vägar är täckta.
- **Status:** Delvis åtgärdat.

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
- **Status:** Delvis bekräftat.

## 8. GDPR täcker inte senare moduler

- **Berörd kod:** `gdpr/gdpr.ts`, `gdpr/extract.ts`, migreringarna 0016, 0021, 0026.
- **Bedömning, bekräftat:** Gallringen och registerutdraget nämner inte `autogiro_mandate` (kontoinnehavarens personnummer, kontonummer och namn), `autogiro_file` (filinnehåll med samma uppgifter), `autogiro_payment`, `collection_case`, `payment_plan` eller `key_receipt` (mottagarens namn och telefon). En anonymiserad kund kan alltså ha kvar personnummer och bankkonto i autogirotabellerna. `bank_transaction`, `work_order`, `document`, `invoice_delivery` och revisionsloggen omfattas redan.
- **Åtgärd:** Ta med autogiro, inkasso, avbetalningsplaner och nycklar i gallringen och registerutdraget. Spärra anonymisering medan ett aktivt medgivande eller inkassoärende finns. Följ bokföringslagens 7 år för det som är räkenskapsinformation (autogirofiler som underlag för betalning). Lägg till ett test som listar alla tabeller med `customer_id` och misslyckas om en tabell saknas i gallringen.
- **Regressionstester:** Anonymiserad kund med medgivande, inkasso, avbetalningsplan och nyckel har inga personuppgifter kvar utanför bokföringsunderlag.
- **Kvarstående risk:** Säkerhetskopior gallras inte. Det ska beskrivas i rutinen för backup (lagringstid).
- **Status:** Bekräftat.

## 9. SIE-export kan ångras efter import i Hogia

- **Berörd kod:** `accounting/accounting.controller.ts` (`remove`, rad 210–222), `accounting/sie-export.ts`, `0010_sie_export.sql`.
- **Bedömning, bekräftat:** Den senaste exporten kan alltid ångras. Då kommer samma händelser med i nästa export. Har filen redan lästs in i Hogia bokförs de två gånger. Kommentaren varnar för det, men systemet vet inte om filen är inläst.
- **Befintliga skydd:** Bara den senaste exporten kan ångras. Exporten spärras mot samtidiga körningar, obalanserade verifikationer stoppas och ändringar efter export blir rättelseverifikationer.
- **Åtgärd:** Status per export: skapad → nedladdad → markerad inläst i Hogia. När den är markerad som inläst kan den inte ångras, bara rättas. Lägg till en avstämningsrapport (summa per konto och period) att jämföra med Hogia.
- **Regressionstester:** En inläst export kan inte ångras. En ångrad export kommer med i nästa export exakt en gång.
- **Status:** Bekräftat.

## 10. Referensränta och rätt till påminnelseavgift

- **Berörd kod:** `collection/late-interest.ts` (`rateOn`, rad 23–30), `payments/reminders.ts`, `0006_betalningar.sql:22`, `0016_drojsmalsranta_inkasso.sql:31`.
- **Bedömning:**
  - **Referensränta: bekräftat.** `rateOn` tar senaste kända referensränta. Har ingen ny lagts in för halvåret (Riksbanken fastställer den 1 januari och 1 juli) används den gamla utan varning. Saknas alla blir den 0 + marginal.
  - **Påminnelseavgift: bekräftat som saknad regel.** Avgiften är spärrad till högst 60 kr och tas bara en gång, men systemet vet inte om den är avtalad i förväg. Det krävs enligt lagen om ersättning för inkassokostnader.
- **Åtgärd:** Stoppa räntedebitering för dagar efter ett halvårsskifte där referensräntan saknas, och varna på startsidan. Lägg till en inställning per bolag och avtalstyp, "påminnelseavgift avtalad", som krävs för att avgiften ska tas ut. Låt en redovisningskunnig person granska reglerna.
- **Regressionstester:** Ränta över 1 januari utan ny referensränta stoppas. Avgift utan avtalad rätt blir 0.
- **Status:** Bekräftat.

## 11. Säkerhetsrubriker saknas

- **Berörd kod:** `apps/web/next.config.ts`.
- **Bedömning:** Det finns ingen Content-Security-Policy, `frame-ancestors`/X-Frame-Options, HSTS, `X-Content-Type-Options` eller Referrer-Policy. Utan `Referrer-Policy` kan tokenlänkar (felanmälan, arbetsorder) läcka via hänvisningsinformation.
- **Åtgärd:** `headers()` i next.config. Börja med CSP i rapportläge.
- **Status:** Bekräftat.

## 12. Lösenordslänk byggs från Host om APP_URL saknas

- **Berörd kod:** `auth/security.ts` (`appUrl`, rad 146–152).
- **Bedömning:** Utan `APP_URL` byggs länken i e-posten från `X-Forwarded-Host`/`Host`, som en angripare styr. Mottagaren kan då få en länk till angriparens sida. `APP_URL` är satt i Render.
- **Åtgärd:** Kräv `APP_URL` i produktion.
- **Status:** Bekräftat.

## 13. Spärr mot gissningsförsök i minnet

- **Berörd kod:** `auth/rate-limit.ts`, `app.ts:110` (`trust proxy 'loopback'`).
- **Bedömning:** Räknarna nollställs vid omstart och delas inte mellan instanser. Bakom Next-proxyn och Renders lastbalanserare är det inte kontrollerat att `req.ip` blir användarens riktiga adress. Kontospärren ligger i databasen och fungerar oavsett.
- **Åtgärd:** Kontrollera IP-adresserna i inloggningsloggen i testmiljön. Flytta räknarna till databasen. Sätt en gräns för anropsstorlek (`json` limit).
- **Status:** Bekräftat.

## 14–16. Redan åtgärdat i PR #38

- **"I dag" i UTC:** `today()`/`currentYear()` räknar nu i svensk tid (`common/money.ts`), databasen har tidszonen Europe/Stockholm (migrering 0024) och CI kör med `TZ=Europe/Stockholm`. Test `svensk-tid.test.ts`.
- **Lösenordslänk till avsändaren:** Länken skickas bara med e-post. Den visas bara för koncernadministratören när e-post inte kunde skickas (`users/users.controller.ts`). Test i `auth-security.test.ts`.
- **CI:** `.github/workflows/ci.yml` kör typkontroll, tester, bygge och `pnpm audit`. Det röda testet och typfelen är rättade. Kvar: att i GitHub kräva grön kontroll före sammanslagning (Settings → Branches).

## 17. Avrundning av negativa belopp

- **Berörd kod:** `billing/billing-rules.ts` (`vatFor`), `invoices.controller.ts:384`, `collection/collection.ts:274–285`.
- **Bedömning:** `Math.round(-62.5)` ger −62 men `Math.round(62.5)` ger 63. Hel kreditering speglar originalets moms och påverkas inte. Delkreditering och inkassots fördelning över rader kan skilja 1 öre mot en symmetrisk avrundning.
- **Åtgärd:** Symmetrisk avrundning (tecken × avrundat absolutbelopp) i `vatFor`, med test.
- **Status:** Kräver verifiering.

## Det som är bra och ska behållas

Båda granskningarna lyfter fram samma grund: radnivåsäkerhet (RLS) i PostgreSQL på alla bolagstabeller (verifierat i databasen), belopp i heltal öre, fakturanummer utan luckor i samma transaktion, låsta utfärdade fakturor, historiska hyresrader, förhandsgranskning och kontroller före avisering, revisionslogg i databasen, testläge för e-post, SIE-export med rättelseverifikationer, parametriserad SQL och integrationstester mot riktig PostgreSQL.
