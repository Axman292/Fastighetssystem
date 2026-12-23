# Produktionsberedskap

Senast uppdaterad: 2026-11-29 (runda 2: A3 kompletterad, A9 och A10 nya). Hör ihop med `SECURITY_REVIEW.md` (fynden) och `TECHNICAL_DEBT.md` (det som kan vänta).

## Läge i dag

TerraMetry kör i en gratis testmiljö (Render och Neon i Frankfurt) med påhittade data. Systemet ska inte ta emot riktiga personnummer, riktiga bankfiler eller riktiga betalningar förrän punkterna under **Grind 1** är klara.

Plan enligt ägaren: stabilisera → testa med testdata → köra parallellt med Hogia DinHyresvärd i den egna koncernen → ersätta DinHyresvärd när systemet har bevisat sig. Nya funktioner pausas tills Grind 1 är klar. Både Claudes och ChatGPTs granskning rekommenderar det.

## Åtgärdsplan

Varje rad är en egen, liten PR. A1 kommer först (pengarnas korrekthet), sedan A10 tidigt, eftersom fynd 22 kan leda till en missad lagstadgad kontroll. Varje PR börjar med ett test som visar felet, och CI ska vara grön före sammanslagning. Ordningen är vald efter risk för fel i pengar först, sedan säkerhet.

| Ordning | PR | Innehåll | Fynd | Storlek |
|---|---|---|---|---|
| 1 | **A1 Pengar: lås och spärrar** ✅ | Lås fakturan vid betalning och kreditering. Databasregler mot överbetalning och överkreditering. Avvisa dubblerade rader vid kreditering. Symmetrisk momsavrundning. Tester med samtidiga anrop. | 2, 3, 17 | Liten–medel |
| 2 | **A2 Inloggning och drift** ✅ | Atomära engångslänkar och MFA-biljetter, villkorad `totp_last_step`. Vägra start i produktion utan `AUTH_SECRET`, `APP_SECRET_KEY`, `APP_URL`. Säkerhetsrubriker i next.config. Gräns för anropsstorlek. Räknare mot gissning i databasen. Lösenordslänk till koncernadmin bara i testläge. | 7, 11, 12, 13, 18 | Medel |
| 3 | **A3 Bokföring och ränta** ✅ | Status "inläst i Hogia" på SIE-export och spärr mot att ångra. Stopp och varning när referensräntan saknas för halvåret. Inställning "påminnelseavgift avtalad". Kolumnen `at_payment` på fördelningar i stället för tvåminutersregeln, utan att ändra redan exporterade händelser. | 9, 10, 23 | Medel |
| 4 | **A10 Myndighetskrav** ✅ | Ursprungligt bevakningsdatum sparas och återställs när enda kontrollen tas bort. Lås på kravet vid ny kontroll. Makulering i stället för radering av underskrivna kontroller och deras dokument, `restrict` i stället för kaskad. Total gräns för uppladdning och kontroll av filinnehåll. | 21, 22, 26, 28 | Liten–medel |
| 5 | **A4 Bankfiler** ✅ | Transaktioner utan referens blir "att granska". Testfiler kan inte bokas. Striktare namnmatchning. Gemensamt externt id på betalningar och regel för att Autogiro bara bokas från Bankgirots fil. | 4, 5 | Medel |
| 6 | **A5 Personuppgifter** ✅ | Maskning av kontonummer i autogiro och av personnummer i intresselista, import och inkassounderlag. Egen behörighet för nedladdning av bank- och autogirofiler. Gallring och registerutdrag för autogiro, inkasso, avbetalningsplaner och nyckelkvittenser. Test som hittar tabeller med `customer_id` som saknas i gallringen. | 6, 8 | Medel |
| 7 | **A9 Nyckelhantering** ✅ | Avvisa dubblerade rader och databasregel mot fler återlämnade än utlämnade. Varning när en objektnyckel lämnas ut på annat objekt. Makulering i stället för radering av underskrivna kvittenser, nummer som inte återanvänds, samma lås vid radering. Mottagarens namn och nyckelns märkning sparas på kvittensen. Läsbehörighet `key.read`. | 19, 20, 24, 25, 27 | Medel |
| 8 | **A6 Beroenden** ✅ | zod 4 och fast-xml-parser 5. Rotera testmiljöns hemligheter (görs av ägaren i Render, Neon och Brevo). | 1 | Liten–medel |
| 9 | **A7 Produktionsmiljö** ✅ (paketet; servern köps av ägaren) | Separat staging och produktion (UpCloud Stockholm), backup med återläsningstest, felövervakning, loggning, separata hemligheter per miljö. | – | Medel |
| 10 | **A8 Prov med testdata** ✅ (Hogia-testklienten återstår) | Ett fullt månadsflöde med påhittade data: avisering, camt.054, Autogiro, påminnelse, ränta, kreditering, SIE till en test-klient i Hogia. Stäm av mot förväntat resultat. | – | Medel |

## Grind 1: innan riktiga personuppgifter läggs in

- [x] A1, A2, A5, A6 och A10 sammanslagna med grön CI (2026-12-10).
- [ ] I GitHub krävs grön kontroll "Typkontroll och tester" före sammanslagning (Settings → Branches → Branch protection rules för `main`).
- [ ] Produktionsmiljön finns i EU med biträdesavtal (Render Frankfurt, valt av ägaren 2026-12-23, se `deploy/render/DRIFT.md`). Testmiljön på Render och Neon har fortfarande bara påhittade data.
- [ ] Biträdesavtal med e-post- och SMS-leverantören (Brevo, eventuellt 46elks).
- [ ] Tvåstegsverifiering krävs för alla användare (Administration → Säkerhet).
- [x] `seed.ts` skapar i drift (`MILJO=drift`) ett personligt administratörskonto och kräver tvåsteg för alla.
- [ ] Backup med punktåterställning är påslagen, och en återläsning har provats en gång. (Nattlig krypterad kopia och återställningsprov finns i `deploy/produktion`, prövade lokalt i Docker 2026-12-17. Lokalt provat 2026-12-10: 171 MB databas, kopia 1,8 s, återläsning 3,0 s, all data lika. Se QA-REC i `QA_TEST_RESULTS.md`.)

## Grind 2: innan parallellkörning med riktiga betalningar

- [x] A3, A4, A8 och A9 klara. (A3, A4 och A9 2026-12-10; A8 testmånaden 2026-12-17, `qa-a8-testmanad.test.ts`.)
- [ ] camt.054 beställd från Danske Bank. Klarlagt hur Autogiro redovisas i camt.054 och att `AcctSvcrRef` alltid finns.
- [ ] Bankens SFTP-fingeravtryck kontrollerat med banken innan det godkänns.
- [ ] Första SIE-filen inläst i en test-klient i Hogia och avstämd. (Filer och facit från A8 finns; inläsningen görs av ägaren.)
- [ ] Ingen SIE från TerraMetry läses in i de riktiga böckerna medan DinHyresvärd fortfarande bokför där.
- [ ] Utskick av avier, SMS och betalningsfiler går bara till en tillåtelselista under parallellkörningen (`EMAIL_ALLOWLIST_ONLY`, `SMS_ALLOWLIST`).
- [ ] Rutin för incidenter: vem gör vad om en fil bokats fel eller om systemet ligger nere.

## Grind 3: innan DinHyresvärd sägs upp

- [ ] Minst tre månaders parallellkörning där reskontra, moms och SIE stämmer med Hogia.
- [ ] Redovisningskunnig person har granskat ränta, påminnelseavgift, moms och SIE.
- [ ] Återläsning från backup provad igen i produktionsmiljön.
- [ ] Uppsägningstid i avtalet med Hogia kontrollerad (avtalet löper ut 2027).

## Miljöer

| Miljö | Var | Data | Syfte |
|---|---|---|---|
| Utveckling | Lokalt eller i Claude-sessionen | Påhittade | Bygga och köra tester |
| Test (staging) | Render och Neon (gratis) | Påhittade | Prova före produktion |
| Produktion | Render Frankfurt (betald) | Riktiga | Skarp drift |

Varje miljö har egen databas, egna hemligheter och egna användare. Hemligheter läggs bara in i hostingens inställningar, aldrig i koden eller i chatten.
