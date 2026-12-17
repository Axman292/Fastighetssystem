# TerraMetry Intelligence och Automation

Gemensam grund för AI och regelbaserad automation i hela TerraMetry. Property använder den först; Accounting, Finance, Treasury, Hospitality, Projects, Assets och Group kopplar in sig på samma sätt. Koden ligger i `apps/api/src/intelligence/`, tabellerna i migrering `0046_intelligence_automation.sql`.

## Grundregler

- **Allt är avstängt som standard.** En automation eller AI-funktion körs bara i ett bolag där någon med `automation.manage` har slagit på den.
- **Regler först.** Deterministiska regler används där de räcker. AI används bara där det tillför värde.
- **Backend bestämmer, aldrig prompten.** Varje åtgärd har en riskklass i `autonomy.ts`. Ekonomiska och externa åtgärder kräver alltid mänskligt godkännande, och radering eller ändrade behörigheter får aldrig göras av automation eller AI.
- **Nödstopp.** Administration → Automation Center → Pausa all agentisk aktivitet stoppar körningar, kö, AI-anrop och godkännanden i hela koncernen. Bara koncernadministratören kan starta igen.

## Autonominivåer (per bolag och funktion)

| Nivå | Namn | Vad som får ske |
|---|---|---|
| 0 | Avstängd | Inget |
| 1 | Läsning och övervakning | Sammanställa, flagga |
| 2 | Rekommendationer | Lägga fram förslag |
| 3 | Förberedelse | Fylla i utkast och underlag |
| 4 | Utförande efter godkännande | Ett godkänt förslag genomförs med befintlig affärslogik |
| 5 | Kontrollerad automatisering | Riskbegränsade interna uppgifter (uppgifter, påminnelser, rapporter) utan godkännande |

## Byggstenar

| Del | Fil | Vad den gör |
|---|---|---|
| Mallar | `registry.ts` | Varje modul registrerar sina automationer: nyckel, modul, regel eller AI, högsta nivå, åtgärder, schema, händelser |
| Kö och historik | `runner.ts`, tabell `automation_run` | Idempotensnyckel (samma arbete körs aldrig två gånger), återförsök med 1, 4, 16 minuters väntan, körningshistorik, schemaläggare varje minut (`AUTOMATION_SCHEDULER=off` stänger av) |
| Händelser | `events.ts`, tabell `domain_event` | `publishEvent()` i samma transaktion som ändringen; dispatchern startar lyssnande automationer en gång per händelse |
| Förslag | `suggestions.ts`, tabell `ai_suggestion` | Högst ett öppet förslag per sak. Godkännande med radlås, ny behörighetskontroll, nivåkontroll och ny kontroll av underlaget (`verify`) innan `apply` |
| AI-lager | `ai/` | Leverantörsoberoende (`AI_PROVIDER=none|fake|bedrock`), maskering, kostnadsreservation, schema-kontroll av svaret |
| Morgonrunda | `morning-round.ts` | Regelbaserad daglig sammanställning |

## Funktioner

**AI-matchning av inbetalningar** (`ai_payment_match`, apps/api/src/intelligence/features/payment-match.ts). Tar bara inbetalningar som bankfilens vanliga regler lämnat utan kund. Kandidater (högst 8) tas fram med regler: exakt belopp, namn, avinummer/OCR i meddelandet och kundens totala skuld. En enda kandidat på exakt beloppet ger ett regelförslag utan AI. Annars väljer AI bland kandidaterna (alias K1–K8) och ett svar som inte är en kandidat kastas. Vid godkännande låses inbetalningen och avin och förslaget blir inaktuellt om inbetalningen hanterats, beloppet ändrats eller avins saldo ändrats. Godkännande kräver `payment.write`. Avvisade förslag föreslås inte igen på 30 dagar.

**AI-tolkning av leverantörsfakturor** (`ai_supplier_invoice`, apps/api/src/intelligence/features/supplier-invoice.ts, nivå högst Rekommendationer). Endpoint `POST /intelligence/supplier-invoice/interpret` (PDF, kräver `supplier_invoice.write`) returnerar uppgifter för formuläret och registrerar inget. Skydd: leverantör bara på nummer i texten; fakturanummer, OCR, datum och belopp bara om de finns ordagrant i texten; netto + moms = att betala (±1 kr); momssats 25/12/6/0 % annars varning; konto bara ur kontoplanen och bara när leverantören saknar historik; inskannade PDF:er, bilder och text som liknar instruktioner till AI skickas aldrig. Tolkningen sparas som ett förslag som inte visas i inkorgen; `POST /intelligence/suggestions/:id/record` jämför med den registrerade fakturan och sätter godkänt eller ändrat (med fälten).

## Kostnadsskydd

`app.reserve_ai_budget()` låser koncernens rad i `intelligence_control`, räknar månadens kostnad (faktisk kostnad, annars reservationen för anrop som inte är avräknade) och nekar om taket skulle passeras. Reservationen görs i en egen transaktion före anropet, så taket håller även vid samtidiga anrop och återförsök. Ett anrop som misslyckas utan känd kostnad behåller reservationen som kostnad. Standardtak 500 kr per månad, ändras av koncernadministratören.

## Maskering

`ai/mask.ts` byter personnummer och samordningsnummer, bankkonton, IBAN, e-post och telefonnummer mot platshållare innan text skickas. Efter maskeringen görs en ny kontroll, och hittas fortfarande ett personnummer eller konto skickas inget. Originalfiler (PDF, bilder) skickas aldrig; text läses ut och maskeras i TerraMetry.

## Innan riktiga data får skickas till Amazon Bedrock

`AI_PROVIDER=bedrock` är inte inkopplat ännu, och även när det är det krävs att `intelligence_control.real_data_approved` är satt. Följande ska vara verifierat och godkänt av axel först:

- [ ] Vilka Claude-modeller som finns i EU-regionerna (Frankfurt `eu-central-1`, Stockholm `eu-north-1`).
- [ ] Att en EU-bunden inferensprofil används och att global inferens blockeras med en IAM-policy (neka `bedrock:InvokeModel*` för andra regioner och globala profiler).
- [ ] Att data inte används för modellträning och vilka lagringstider som gäller.
- [ ] Bedrocks egen anropsloggning (model invocation logging) avstängd eller utan innehåll.
- [ ] AWS personuppgiftsbiträdesavtal (DPA) och listan över underbiträden.
- [ ] Autentisering: en egen IAM-användare eller roll med minsta behörighet, nycklar bara som hemligheter i servermiljön, roteras.
- [ ] Maskering av fritext, PDF och bilder kontrollerad på riktiga exempel.
- [ ] Loggning i TerraMetry utan personuppgifter (`ai_call` sparar bara antal maskerade uppgifter, tokens och kostnad).
- [ ] Faktiska priser i EU-regionen inlagda i `ai/pricing.ts`.
- [ ] Notering i registerförteckningen.

## Testa

`apps/api/test/intelligence.test.ts` täcker avstängt som standard, nödstopp, idempotens, återförsök, händelser, maskering, prompt injection, kostnadstak vid samtidiga anrop, otillgänglig leverantör, föråldrade förslag, samtidiga godkännanden, behörighet vid godkännande och bolagsisolering. Inga AI-anrop lämnar servern i testerna (`FakeProvider`). Nya funktioner skickar inga e-postmeddelanden; när det behövs går de via `billing/email-guard.ts` så att e-postspärren gäller.
