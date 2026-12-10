# Stresstest

Kvalitetssäkringen 2026-12-10. Siffror och miljö i `PERFORMANCE_BENCHMARKS.md`. Samtidighetstester (dubbla klick, samma fil två gånger, samtidiga betalningar) i `QA_TEST_RESULTS.md` under QA-RACE.

## Vad som testades

- Upp till 50 samtidiga användare som utan paus öppnar tunga sidor i 20 sekunder per steg (1, 5, 10, 25, 50).
- Mot en lokal kopia med 2 års avisering för en koncern med 298 objekt. Inte mot Render. Lasttest mot den publika testmiljön görs bara om ägaren godkänner det.

## Resultat

| Fråga | Svar |
|---|---|
| Kraschade något? | Nej. 0 fel på 3 156 anrop. |
| Var gick gränsen? | Runt 37–39 anrop per sekund med en API-process på 4 kärnor. Därefter blir svaren långsammare men korrekta. |
| Flaskhals före åtgärd | Databasen: saldovyn och översiktens diagram. En användare fick vänta 2 s på översikten. |
| Flaskhals efter åtgärd | CPU i API och databas samtidigt. Tyngst är fastighetsekonomi (13 beräkningar per anrop) och översikten. |
| Förbättring | Ungefär 4 gånger fler anrop per sekund vid 10 användare och 6–7 gånger kortare svarstid för en användare. |

## Vad det betyder i drift

- Koncernens sju bolag med dagens volym ligger långt under gränsen.
- På Renders gratisnivå (delad, svag CPU) blir allt långsammare än här. Där mäter vi bara med ägarens godkännande.
- För en framtida server hos UpCloud räcker 2–4 kärnor för koncernen. Säljs systemet till andra behövs flera API-processer eller en större databas, och fastighetsekonomin bör räkna alla månader i en fråga.

## Inte testat

- Riktigt nätverk mellan API och databas (Render till Neon i Frankfurt lägger till fördröjning per fråga).
- Webbsidornas egen laddtid i webbläsaren.
- 10 gånger större datamängd. Seed-skriptet klarar det (`QA_SCALE`), men det är inte kört än.
