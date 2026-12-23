# Granskningslogg inför drift

Commit under granskning: `cce51fe` (main). Branch: `claude/project-thread-igfre1`. Start 2026-12-23.
Miljö: lokal molnmaskin, PostgreSQL 16.16, Node 22, endast syntetiska data, e-post i testläge.

## Fynd (löpande)

| ID | Prio | Vad | Test | Status |
|---|---|---|---|---|
| G-01 | P1 | Samlad års-/kvartalsfaktura delvis utanför 24-månadersfönstret gav falsk efterdebitering (en månadshyra) | granskning-ekonomi | rättat, omtestat |
| G-02 | P1 | Överlappande aviserade perioder: retroaktiv ändring debiterades dubbelt | granskning-ekonomi | rättat, omtestat |
| G-03 | P1 | Kreditfaktura från körning på betald avi gav negativt fakturasaldo och inget tillgodo. Nu en kreditfaktura per avi, betalt belopp blir tillgodo | granskning-ekonomi | rättat, omtestat |
| G-04 | P2 | Delkrediteringar i flera steg lämnade ±1 kr och ±1 öre moms (11 av 25 slumpfall) | granskning-ekonomi | rättat, omtestat |
| G-05 | P1 | E-post skickades inne i databastransaktionen: avbrott gav dubbla utskick, och automatisk körning kunde skicka avier som sedan inte fanns | granskning-robusthet | rättat (billing/outbox.ts, migrering 0048), omtestat |
| G-06 | P1 | Ingen tidsgräns mot Brevo, SMTP och SMS: en tjänst som inte svarar låste utskicket | granskning-robusthet | rättat (20 s), omtestat |
| G-07 | P1 | Påminnelser skickades flera gånger vid samtidiga klick (4 av 4) | granskning-robusthet | rättat, omtestat |
| G-08 | P1 | Samtidig hyresändring gav flera hyresrader (hyran 3 gånger) | granskning-robusthet | rättat (avtalet låses), omtestat |
| G-09 | P1 | Samtidig indexuppräkning gav flera indextillägg. Samma lås infört för massjustering av hyror | granskning-robusthet | rättat, omtestat |
| G-10 | P2 | Aviserat, ej påbörjat avtal kunde makuleras och avin blev kvar | granskning-robusthet | rättat, omtestat |
| G-11 | P3 | Datum som inte finns gav 500 | granskning-robusthet | rättat, omtestat |
| G-12 | P2 | Ränta på ränta när dröjsmålsränta lagts på hyresavi | granskning-robusthet | rättat, omtestat |
| G-13 | P1 | Senare startdatum för bokföring återförde allt som redan exporterats | granskning-robusthet | rättat, omtestat |
| G-14 | P1 | Databaspoolen saknade felhanterare: en stängd vilande anslutning kunde avsluta hela API-processen | granskning-robusthet | rättat, omtestat |
| G-15 | P2 | Dragningsfil för autogiro med bara passerade förfallodagar: felet rullade tillbaka makuleringen efter att avin skickats, så avin kunde skickas om vid varje försök | kodläst | rättat, eget test saknas |
| G-16 | P2 | Återkallad uppsägning av tidsbestämt avtal gjorde det till tills vidare | granskning-robusthet | rättat, omtestat |

Baslinje cce51fe: typkontroll ok, 630/630 API-tester gröna (55 filer).
Efter rättning av G-01 till G-16: 645/646, det enda röda (nytt försök att skicka faktura inom 10 s) rättat och omkört grönt.

AI-lagret läst: behörighet, nivåer, nödstopp, budget och radlås ligger i backend. Att åtgärda eller notera: namn maskeras inte före AI-anrop; tidsgränsen bygger på att leverantören lyssnar på avbrottssignalen.

| ID | Prio | Vad | Test | Status |
|---|---|---|---|---|
| G-17 | P2 | Tvåstegskoder kunde gissas utan att kontot låstes, för den som redan har lösenordet | granskning-sakerhet | rättat, omtestat |
| G-18 | P1 | Dubbelklick på en delbetalning eller en betalning på kund registrerade den flera gånger | granskning-robusthet | rättat (samma belopp, dag och referens inom 5 s), omtestat |
| G-19 | P2 | AI-anrop kunde hänga för alltid om leverantören inte lyssnar på avbrott | granskning-sakerhet | rättat, omtestat |
| G-20 | P2 | Två instanser som startar samtidigt körde migreringarna samtidigt | granskning-sakerhet | rättat (lås), omtestat |
| G-21 | P2 | Publik felanmälan: kvittensen skickades innan ärendet var sparat, och uppslag lämnade en öppen transaktion vid fel | work-orders | rättat, befintliga tester gröna |
| G-22 | P2 | Känt säkerhetshål (hög) i unzipper via exceljs | pnpm audit --prod | rättat, 0 kända i drift. 28 i utvecklingsverktyg (vitest) kvar |
| G-23 | P3 | CSV till inkasso kunde innehålla text som Excel kör som formel | kodläst | rättat, eget test saknas |
| G-24 | P3 | "Glömt lösenord" väntar på mejlet, så svarstiden kan avslöja om adressen har ett konto | kodläst | ej rättat |
| G-25 | P1 före extern försäljning | KPI, referensränta och e-postspärr är gemensamma för alla kundkoncerner; org.nr och e-post är unika över alla koncerner | kodläst | ej rättat, arkitekturfråga |

Isoleringssvep: 7 671 anrop vardera som administratör i annat bolag och i annan koncern med bolag A:s id:n: inget läckage, ingen ändrad rad, inga 500. Kontroll: 45 läsande endpoints visar markeringen för bolag A själv.
Simulering: 12 frön à 30 avtal och 25 kunder (360 avtal, 2 400 betalningshändelser): avierna lika med eget facit, kundfordran, förskott och bank i bokföringen lika med reskontran.
Hela sviten efter detta: 665 tester, 663 gröna. De två röda registrerade medvetet likadana betalningar samma sekund (nu spärrat), testen fick olika referens och är gröna.

| ID | Prio | Vad | Test | Status |
|---|---|---|---|---|
| G-26 | P1 | Kreditering från en körning kunde bli större än det som var kvar på avin, när avin redan hade avdrag för andra månader. Hittades av simuleringen (frö 7 och 99) | granskning-simulering | rättat, 12 frön gröna |
| G-27 | P2 | Filtret Förfallna, Obetalda och Betalda lades på efter att listan kapats (5 000 i webben, 500 i API:et). Äldre obetalda avier saknades utan varning. Uppmätt: 109 av 5 300 förfallna visades | granskning-robusthet | rättat, omtestat |
| G-28 | P2 | 17 främmande nycklar saknade index. Godkännande av 8 900 avier tog över 4 minuter | lasttest | rättat (migrering 0049), nu 28 till 32 s |
| G-29 | P3 | Onödigt tunga frågor: JIT, kvadratiska loopar, kontofunktion per avirad, coalesce som stoppar index under radsäkerhet | lasttest | rättat |
| G-30 | P2 | Ingen kontroll av att fastigheten är såld: avtalen fortsatte att aviseras utan varning | granskning-robusthet | rättat (varning i körningen), omtestat |
| G-31 | P3 | Svag kontrast och fält utan etikett på alla sidor (drygt 800 träffar i axe på 22 sidor) | axe-core | rättat, 1 kvar: länk på fakturasidan skiljs bara åt med färg |
| G-32 | P3 | Engelska texter vid okänd adress ("Validation failed", "This page could not be found") | skärmbild | rättat |
| G-33 | P3 | Inbetalningar, banktransaktioner och leverantörsfakturor visar högst 500 rader utan att säga det | kodläst | ej rättat |
| G-34 | P2 vid över 10 000 objekt | Hela listor skickas till webbläsaren utan sidindelning på servern, och saldon räknas om från all historik | lasttest | ej rättat, behövs inte för egen drift |

Avbrottsprov (kill -9 på riktig API-process, lokal mejlsänka): 6 avbrott under godkännande gav 0 halva körningar. Avbrott mitt i utskick av 13 avier: 13 mejl mottagna efter omstart, inga dubbletter, 1 avi kvar som "skickas" för manuell kontroll.
Backup: krypterad kopia tagen och återläst med de skript som ligger i deploy/produktion. Reskontran går ihop i kopian.
Klickrobot (Playwright, Chromium): 42 tester, 39 gröna, 3 överhoppade (lediga, inkasso, autogiro: tomt formulär saknas).
