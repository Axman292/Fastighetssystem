# Teknisk skuld

Saker som inte är fel i dag men som gör systemet svårare att underhålla eller drifta. De tas i takt med att respektive modul ändras ändå, inte som stora omskrivningar.

| # | Skuld | Var | Varför det spelar roll | Förslag | Prioritet |
|---|---|---|---|---|---|
| T1 | Affärslogik och SQL direkt i stora controllers | `contracts/contracts.controller.ts` (≈800 rader), `work-orders/work-orders.controller.ts`, `imports/validate.ts` (≈1 150), `billing/invoices.controller.ts` | Svårt för en mänsklig utvecklare att hitta rätt och att testa delar för sig | Bryt ut en service per modul när den ändras. Börja med betalningar och kreditering (A1). | Medel |
| T2 | Två sätt att prata med databasen | Drizzle (`db/schema.ts`) och rå SQL (`client.query`) | Drizzle-schemat beskriver bara en del av tabellerna, så typerna kan glida isär från databasen | Välj en väg: rå SQL med genererade typer, eller komplett schema.ts | Medel |
| T3 | ~~Betalningsfördelning finns på flera ställen~~ | Åtgärdat i A1 | All fördelning går via `allocatePayment` med lås | – | Klar |
| T4 | Schemalagda jobb körs i API-processen | `main.ts`, `GdprScheduler`, `ContractAlertScheduler`, bankhämtning | Med två instanser kan jobb köras dubbelt. Bara bankhämtningen har advisory lock | Advisory lock på alla jobb, eller en separat jobbprocess | Medel |
| T5 | Spärr mot gissningsförsök i minnet | `auth/rate-limit.ts` | Nollställs vid omstart och fungerar inte med flera instanser | Räknare i databasen (A2) | Medel |
| T6 | Migreringar saknar kontrollsumma och lås | `scripts/migrate.ts` | En redan körd migrering kan ändras utan att det märks. Två samtidiga starter kan krocka | Spara sha256 per migrering, `pg_advisory_lock` under körning | Låg |
| T7 | Ingen linter | Hela repot | Stil och vanliga misstag fångas inte | ESLint och Prettier i CI | Låg |
| T8 | Inga tester av webben | `apps/web` | Fel i formulär och flöden märks först av användaren | Några Playwright-tester: inloggning, aviseringskörning, betalning, kreditering | Medel |
| T9 | Datum räknas med strängar och `Date` på många ställen | `contracts/contract-rules.ts`, `billing/billing-rules.ts`, m.fl. | Fungerar och är testat, men lätt att göra fel vid ändringar | En gemensam datummodul, utbyggd från `common/money.ts` | Låg |
| T10 | Webb och API i samma gratisinstans | `deploy/start.sh`, `render.yaml` | Minnet delas (512 MB), och en krasch tar ner båda | Separata tjänster i produktion | Medel (vid produktion) |
| T11 | Migreringsnummer 0014 saknas | `db/migrations` | Ofarligt, men förvirrande | Dokumentera, byt inte nummer i efterhand | Låg |
| T12 | Testpersonnummer med giltig kontrollsiffra | `apps/api/test/*` | Kan i teorin tillhöra verkliga personer | Bara Skatteverkets officiella testpersonnummer | Låg |
| T14 | Radering i stället för makulering | `keys.controller.ts` (`remove`), `compliance.controller.ts` (`removeInspection`, `removeDocument`), `payments` (ta bort betalning) | Underskrivna eller bokförda uppgifter kan försvinna. Revisionsloggen sparar rader men inte filer | Gemensamt mönster: `voided_at`, `voided_by`, `void_reason` och spärr mot radering när något är underskrivet eller bokfört | Medel |
| T15 | Nummerserier som `max + 1` | `keys/keys.ts:262`, `vacancies.ts` (intresseanmälan), kundnummer | Raderas den senaste återanvänds numret, och en kvittens kan byta identitet | Räknartabell per bolag (som `invoice_series`) för nummer som syns utåt | Låg |
| T13 | Felfiltret skickar databasens `detail` vid dubbletter | `common/db-errors.filter.ts` | Kan visa t.ex. ett personnummer i felmeddelandet | Skicka bara ett vänligt meddelande | Låg |
| T16 | Delfrågor per rad under radsäkerheten (RLS) | Frågor med `(select … where id = …)` i kolumnlistan, t.ex. tidigare `objects.controller.ts` och `invoice_balance` | Med RLS kan planeraren inte alltid använda index i en delfråga, så en delfråga per rad blir en full genomsökning per rad. Gav 2 s på översikten. | Använd join eller `LATERAL`. Mät med `explain analyze` som rollen `fastighet_app`, inte som superanvändare (då syns inte felet). Fastighetsekonomin räknar 13 gånger per år och bör göras i en fråga. | Medel |

## Principer

- Behåll den modulära monoliten (NestJS + Next.js + PostgreSQL). Inga mikrotjänster utan tydligt behov.
- Ändra inte fungerande delar utan anledning. Skulden betalas när en modul ändå öppnas.
- Ny tabell med personuppgifter ska in i gallringen och registerutdraget (`gdpr/gdpr.ts`, `gdpr/extract.ts`) i samma PR.
- Ny väg som registrerar pengar ska gå via `allocatePayment`.
- Checklista för varje ny funktion: behörighet för läsning och ändring, maskning av personuppgifter, gallring och registerutdrag, revisionslogg, lås mot samtidiga ändringar, ingen radering av underskrivet eller bokfört, och tester för fel och kantfall.
