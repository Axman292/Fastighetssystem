# Ändringslogg

Alla märkbara ändringar i TerraMetry (Fastighetssystem). Nyast först. Varje rad är en sammanslagen pull request på `main`. Från och med 2026-11-29 läggs en rad till här i varje PR.

## Ej släppt

- Riktig drift på betald Render i Frankfurt (`deploy/render`): egen databas och egna hemligheter, uppdateras bara för hand, utskicksspärr från start. Varje natt sparas en krypterad kopia utanför Render som hämtas tillbaka och provläses. API:et startar inte i drift om `EMAIL_ALLOWLIST_ONLY` saknas eller är felstavad. Första administratören är en riktig adress och tvåstegsverifiering krävs. Återställningsprovet ger nu fel om innehållet saknas eller inte går ihop. Ingen migrering.
- TerraMetry Intelligence och Automation Foundation (fas 1, steg 1–2): gemensam grund för AI och regelbaserad automation med autonominivåer per bolag och funktion, åtgärdskatalog med riskklasser, nödstopp, jobbkö med idempotens och återförsök, körningshistorik, domänhändelser, förslag med säker godkänn-kontroll, leverantörsoberoende AI-lager med maskering av personuppgifter och kostnadstak (500 kr per månad) som håller vid samtidiga anrop. Regelbaserad morgonrunda. Ny sida Administration → Automation Center (morgonrunda, automationer, förslag, körningshistorik, kostnad och nytta, nödstopp). Allt avstängt som standard och ingen AI-leverantör vald. Ny rättighet `automation.read` och `automation.manage`. Se docs/intelligence.md. Migrering 0046.
- AI-matchning av inbetalningar (fas 1, steg 3): omatchade inbetalningar utan kund får ett förslag på avi med konkret underlag (exakt belopp, namn, avinummer i meddelandet, kundens totala skuld, alternativ). Regler först; AI väljer bara bland kandidaterna när flera är möjliga. Godkännande kontrollerar att inbetalningen fortfarande är omatchad och att avins saldo inte ändrats, och matchningen bokförs sedan med den vanliga logiken. Startar när en bankfil med omatchade inbetalningar läses in, om automationen är påslagen. Ingen migrering.
- AI-tolkning av leverantörsfakturor (fas 1, steg 4): "Läs in fakturan" i formuläret för ny leverantörsfaktura. Texten tas ur PDF:en, personuppgifter maskeras och AI läser ut fakturanummer, datum, OCR, belopp och moms. Leverantören hittas bara på organisationsnummer, bankgiro eller plusgiro som står i fakturan, och varje värde används bara om det står ordagrant i fakturatexten. Belopp som inte går ihop, ovanlig momssats, konto utanför kontoplanen och möjlig dubbelregistrering ger varningar. Kontering från leverantörens tidigare fakturor, fastighet när dess namn eller beteckning står i fakturan, och vem som brukar attestera. Inskannade fakturor och fakturor med text som ser ut som instruktioner till en AI skickas aldrig till AI. Inget registreras automatiskt; PDF:en bifogas och utfallet (oförändrat eller ändrat) sparas när fakturan registreras. Nytt beroende unpdf. Ingen migrering.
- A7 Produktionsmiljö: TerraMetry kan köras som container (`Dockerfile`) på en egen server med PostgreSQL och https via Caddy (`deploy/produktion`). Nattlig krypterad säkerhetskopia, återställningsprov som kontrollerar att reskontran går ihop, loggrotation, hälsokontroll och en steg-för-steg-guide (`deploy/produktion/PRODUKTION.md`). Nytt CI-jobb bygger containern och kontrollerar att den vägrar starta utan hemligheter. Ingen server är köpt.
- A8 Testmånad: en hel månad med påhittade hyresgäster körs genom avisering, Autogiro, camt.054, kreditering, påminnelse, dröjsmålsränta och SIE, och stäms av mot egen facit konto för konto. SIE-filerna och facit kan sparas för inläsning i en testklient i Hogia.
- A6 Beroenden: zod uppgraderad till 4.6.7 (BUG-018, hög sårbarhet i zod 3). Svenska felmeddelanden och "tomt fält = inte ifyllt" fungerar som förut. Ändringar av poster sätter inte längre standardvärden på fält som inte skickats (en skillnad i zod 4 som annars hade skrivit över sparade värden).
- A9 Nycklar: underskrivna nyckelkvittenser kan inte tas bort, bara makuleras med orsak, och numret används aldrig igen. Kvittensen sparar mottagarens namn och nyckelns märkning, så den ändras inte i efterhand. Varning när en lägenhetsnyckel lämnas ut på en kvittens för ett annat objekt, och ett valt avtal måste omfatta objektet. Nyckelregistret visas bara för roller med rätt att se det (ny rättighet `key.read`). Migrering 0045.
- A5 Personuppgifter: gallring och registerutdrag omfattar autogiromedgivanden, autogirofiler, inkassoärenden, avbetalningsplaner och nyckelkvittenser, och kunder med pågående sådana kan inte anonymiseras. Kontonummer i autogiro och personnummer i inkassoärenden maskeras för roller utan rätt att se personnummer. Ny rättighet för att ladda ner autogirofiler. Importens rader kräver rätt att importera. Rättat: inkassoexport och inkasso-PDF kallade företag för privatperson (BUG-020). Migrering 0044.
- A4 Bankfiler: inbetalningar utan bankens unika referens och inbetalningar på avier som dras med Autogiro bokas aldrig automatiskt utan läggs som att granska. Testfiler från Bankgirot kan inte bokföras (BUG-012). Fakturanummer i fritexten bokas automatiskt bara när hela namnet stämmer. Samma banktransaktion eller autogirodragning kan bara bli en betalning, även från olika filer. Migrering 0043.
- A10 Myndighetskrav: en underskriven kontroll kan inte tas bort, bara makuleras med orsak. Den ligger kvar i historiken men räknas inte när nästa datum beräknas. Protokoll på underskrivna kontroller kan inte tas bort, och en fastighet med utförda kontroller kan inte tas bort. Uppladdningar stoppas över 30 MB per anrop (import 80 MB), och filens innehåll kontrolleras mot filtypen. Migrering 0042.
- A3 Bokföring och ränta: SIE-export kan markeras som inläst i Hogia och kan då inte ångras. Dröjsmålsränta räknas bara fram till halvårsskiftet när referensräntan för nästa halvår saknas, med varning på startsidan och under Inkasso där räntan kan läggas in. Påminnelseavgift tas bara ut när bolaget markerat den som avtalad. Bokföringen av betalningar använder ett sparat värde (`at_payment`) i stället för tvåminutersregeln. Rättat: en ny referensränta gick inte att spara (BUG-019). Migrering 0041.
- A2 Inloggning och drift: spärren mot gissningsförsök räknas i databasen och gäller efter omstart (migrering 0040). API:et vägrar starta i drift utan `AUTH_SECRET`, `APP_SECRET_KEY` och `APP_URL`. Säkerhetsrubriker på alla sidor (CSP, skydd mot inbäddning, HSTS m.m.) och på API-svar. Inbjudningslänken visas för koncernadministratören bara i testläge, inte när e-posten tillfälligt misslyckas. Klickroboten larmar om säkerhetsrubrikerna stoppar något.
- Avisering öppnas snabbare (2 s → under 1 s med två års körningar). Översikten säger tydligt ekonomisk och fysisk uthyrningsgrad. Fakturalistan säger att summan gäller de visade när listan är begränsad.
- Kreditering av en betald eller delbetald faktura: fakturan får saldo 0 och det kunden betalat blir ett tillgodo som kan fördelas på nästa avi eller betalas tillbaka. Syns på fakturan som "Flyttat till tillgodo vid kreditering" (migrering 0039).
- Prestanda: översikten och fakturasummeringen går ungefär 10 gånger snabbare (ny saldovy och index, migrering 0038), objektlistan ungefär 10 gånger snabbare. Seed-skript för en syntetisk QA-koncern och ett lastverktyg som vägrar köra mot driftsatta miljöer utan godkännande.
- Kvalitetssäkring, rättningar: samtidiga återbetalningar gav ibland 500 (låses nu), dödlägen ger 409 i stället för 500, tom ändring ger 400, engångskoder och länkar för nytt lösenord förbrukas atomärt, myndighetskrav återfår sitt ursprungliga datum när enda kontrollen tas bort och låses vid ny kontroll, nyckelåterlämning stoppar dubbletter och fler återlämnade än utlämnade (migrering 0037). Nya testsviter: ekonomisk facitmodell, behörighetssvep över alla endpoints och samtidighetstester.
- E-postspärr: adresser och domäner som aldrig får e-post från systemet, kontrollerade i backend före varje utskick och före tillåtelselistan, även kopia, dold kopia, massutskick och nya försök. The More Hotels adress för digitala underlag är spärrad i koden. Namnspärr för kunder och bolag som heter något med "More Hotel". Administration → Användare → E-postspärr (migrering 0036). Testplan, testresultat och buggregister för kvalitetssäkringen.
- Byt objektsnummer: Objekt → Byt objektsnummer föreslår logiska nummer (BANK-1001, BANK-L01, BANK-P01, BANK-F01) som går att ändra och byts i ett svep. Tidigare nummer sparas, visas och går att söka på, och importen hittar objekt på sina gamla nummer. Fastigheter får ett kortnamn (migrering 0034).
- Uppgifter och Mina uppgifter: att göra-listor för vaktmästare med engångs- och återkommande uppgifter (var 10:e månad och liknande), checklista och historik. Ny roll Fastighetsskötare som bara når sina egna uppgifter och felanmälningar (migrering 0033).
- A1 Pengar: lås och spärrar. En faktura kan inte längre överbetalas av samtidiga betalningar eller krediteras med mer än sitt belopp. Samma rad två gånger i en kreditering avvisas. Databasregler som andra skydd (migrering 0027). Moms avrundas likadant för negativa belopp.

## 2026-11-30

- Granskningsdokument runda 2: fynd 18–28, A9 (nycklar) och A10 (myndighetskrav), A3 kompletterad (#45)

## 2026-11-29 (efter granskningen)

- Granskningsdokument: kontroll av ChatGPTs och Claudes fynd, produktionsberedskap, teknisk skuld och ändringslogg (#44)

## 2026-11-29

- Myndighetskrav och egenkontroll (#43)
- Nyckelkvittenser: nyckelregister, utlämning och återlämning (#42)
- Rätta fem fynd från kodgranskningen (#38). Säkerhetsrättningar efter kodgranskningen: uppdaterade beroenden (Next.js 15.5.29 m.fl.), CI och Dependabot, lösenordslänk bara via e-post, maskerade personnummer (migrering 0023), svensk tid (migrering 0024)
- Fakturor: filterpanel, filter i adressen, kolumnval och sidlängd (#37)
- TerraMetrys riktiga logga i sidomenyn och på inloggningen (#36)
- Avisering för flera månader: kvartal, halvår, år och egen period (#35)
- TerraMetry-design: grön palett, sidomeny, startsida, tabeller och formulär (#34)
- Registrera betalning direkt i fakturalistan (#33)

## 2026-11-28

- Felanmälan och ärenden (#32)
- Autogiro för hyresbetalning (#31)
- Avtalsbevakning: påminnelser om uppsägning, avtalsslut, KPI och säkerheter (#30)
- Lediga objekt och intresselista (#29)
- Utskick till hyresgäster (e-post och SMS) (#28)
- Startsida med nyckeltal (#27)
- Sortera tabeller genom att klicka på kolumnrubriker (#26)
- Dröjsmålsränta, avbetalningsplaner och inkasso (#25)
- GDPR-gallring av tidigare hyresgäster (#24)
- Automatisk inläsning av inbetalningar (camt.054 + SFTP-hämtning) (#23)
- Säker inloggning: tvåstegsverifiering, inbjudningar, nytt lösenord, spärr och inloggningslogg (#22)
- Aviseringskörning: räkna skickade avier, inte utskick ("2 av 1 skickade") (#21)
- Bokföring som i Hogia DinHyresvärd: samma konton, serie E och konto per fastighet (#19)
- Riktig e-post för avier och fakturor via Brevo, med spärrlista i testmiljön (#20)
- Testmiljö: påhittade bankgiron på bolag som saknar dem (#18)
- Bokföring: export av verifikationer till Hogia med SIE-fil (#17)
- Hyresjustering för många avtal och objekt på en gång (#15)
- Rapporter: hyreslista, aviseringsjournal, månadsanalys, kundfordran, moms, frivillig skattskyldighet, in- och avflyttning (#16)

## 2026-11-27

- Artikelregister per bolag med eget konto och moms (#14)
- Mörkt läge: ljust, mörkt eller följ systemet (#13)
- Importcentralen: tillägg och medhyresgäster i egna Excelfiler (#12)
- Testmiljön börjar tom utan demodata (#11)
- Ta bort objekt, enskilt eller alla inaktiva på en gång (#10)
- Testmiljön startar även när ett bolag har bytt namn (#9)

## 2026-11-26

- Fas 6: leverantörer, leverantörsfakturor och fastighetsekonomi (#8)
- Gratis testmiljö på Render och Neon med demodata (#7)
- Fas 5: inbetalningar, påminnelser och kundreskontra (#6)
- Importcentral: migrering från DinHyresvärd (#5)
- Fas 4: avisering och fakturering (#4)
- Fas 3: hyresgäster och hyresavtal (#3)
- Fas 2: fastighetsregister, hyresobjekt och import från Excel (#2)
- Fas 1: grund med bolag, behörigheter, bolagsisolering och revisionslogg (#1)
