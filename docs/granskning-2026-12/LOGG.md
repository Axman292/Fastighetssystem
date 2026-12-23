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
