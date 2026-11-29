# Produktionsberedskap

Senast uppdaterad: 2026-11-29. Hör ihop med `SECURITY_REVIEW.md` (fynden) och `TECHNICAL_DEBT.md` (det som kan vänta).

## Läge i dag

TerraMetry kör i en gratis testmiljö (Render och Neon i Frankfurt) med påhittade data. Systemet ska inte ta emot riktiga personnummer, riktiga bankfiler eller riktiga betalningar förrän punkterna under **Grind 1** är klara.

Plan enligt ägaren: stabilisera → testa med testdata → köra parallellt med Hogia DinHyresvärd i den egna koncernen → ersätta DinHyresvärd när systemet har bevisat sig. Nya funktioner väntar tills stabiliseringen är klar.

## Åtgärdsplan

Varje rad är en egen, liten PR. Varje PR börjar med ett test som visar felet, och CI ska vara grön före sammanslagning. Ordningen är vald efter risk för fel i pengar först, sedan säkerhet.

| Ordning | PR | Innehåll | Fynd | Storlek |
|---|---|---|---|---|
| 1 | **A1 Pengar: lås och spärrar** | Lås fakturan vid betalning och kreditering. Databasregler mot överbetalning och överkreditering. Avvisa dubblerade rader vid kreditering. Symmetrisk momsavrundning. Tester med samtidiga anrop. | 2, 3, 17 | Liten–medel |
| 2 | **A2 Inloggning och drift** | Atomära engångslänkar och MFA-biljetter, villkorad `totp_last_step`. Vägra start i produktion utan `AUTH_SECRET`, `APP_SECRET_KEY`, `APP_URL`. Säkerhetsrubriker i next.config. Gräns för anropsstorlek. Räknare mot gissning i databasen. | 7, 11, 12, 13 | Medel |
| 3 | **A3 Bokföring och ränta** | Status "inläst i Hogia" på SIE-export och spärr mot att ångra. Stopp och varning när referensräntan saknas för halvåret. Inställning "påminnelseavgift avtalad". | 9, 10 | Medel |
| 4 | **A4 Bankfiler** | Transaktioner utan referens blir "att granska". Testfiler kan inte bokas. Striktare namnmatchning. Gemensamt externt id på betalningar och regel för att Autogiro bara bokas från Bankgirots fil. | 4, 5 | Medel |
| 5 | **A5 Personuppgifter** | Maskning av personnummer och kontonummer i autogiro, intresselista, import och PDF. Egen behörighet för bankfiler. Gallring och registerutdrag för autogiro, inkasso, avbetalningsplaner och nycklar. Test som hittar tabeller med `customer_id` som saknas i gallringen. | 6, 8 | Medel |
| 6 | **A6 Beroenden** | zod 4 och fast-xml-parser 5. Rotera testmiljöns hemligheter (görs av ägaren i Render, Neon och Brevo). | 1 | Liten–medel |
| 7 | **A7 Produktionsmiljö** | Separat staging och produktion (UpCloud Stockholm), backup med återläsningstest, felövervakning, loggning, separata hemligheter per miljö. | – | Medel |
| 8 | **A8 Prov med testdata** | Ett fullt månadsflöde med påhittade data: avisering, camt.054, Autogiro, påminnelse, ränta, kreditering, SIE till en test-klient i Hogia. Stäm av mot förväntat resultat. | – | Medel |

## Grind 1: innan riktiga personuppgifter läggs in

- [ ] A1, A2, A5 och A6 sammanslagna med grön CI.
- [ ] I GitHub krävs grön kontroll "Typkontroll och tester" före sammanslagning (Settings → Branches → Branch protection rules för `main`).
- [ ] Produktionsmiljön finns i Sverige/EU med biträdesavtal (UpCloud). Testmiljön på Render och Neon har fortfarande bara påhittade data.
- [ ] Biträdesavtal med e-post- och SMS-leverantören (Brevo, eventuellt 46elks).
- [ ] Tvåstegsverifiering krävs för alla användare (Administration → Säkerhet).
- [ ] `seed.ts` körs inte i produktion, eller admin-kontot byts mot ett personligt konto med tvåsteg.
- [ ] Backup med punktåterställning är påslagen, och en återläsning har provats en gång.

## Grind 2: innan parallellkörning med riktiga betalningar

- [ ] A3, A4 och A8 klara.
- [ ] camt.054 beställd från Danske Bank. Klarlagt hur Autogiro redovisas i camt.054 och att `AcctSvcrRef` alltid finns.
- [ ] Bankens SFTP-fingeravtryck kontrollerat med banken innan det godkänns.
- [ ] Första SIE-filen inläst i en test-klient i Hogia och avstämd.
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
| Test (staging) | Render och Neon i dag, senare UpCloud | Påhittade | Prova före produktion |
| Produktion | UpCloud Stockholm | Riktiga | Skarp drift |

Varje miljö har egen databas, egna hemligheter och egna användare. Hemligheter läggs bara in i hostingens inställningar, aldrig i koden eller i chatten.
