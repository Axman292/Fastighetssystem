# Prestandamätningar

Mätningar från kvalitetssäkringen 2026-12-10. Allt är mätt i en isolerad lokal miljö, inte på Render. Siffrorna går därför inte att jämföra rakt av med testmiljön på Render (gratisnivå, delad CPU, databas i Frankfurt) eller med en framtida server hos UpCloud.

## Miljö

| | |
|---|---|
| Maskin | Claudes molnmaskin, 4 vCPU, 16 GB minne |
| Databas | PostgreSQL 16.15 på samma maskin, `max_connections` 200 |
| API | NestJS i produktionsbygge (`node dist/main.js`), en process, Node 22 |
| Data | Syntetisk QA-koncern från `apps/api/src/scripts/seed-qa.ts`: 3 bolag (plus 3 befintliga testbolag), 10 fastigheter, 298 objekt, 297 kunder, 324 avtal, 5 684 fakturor, 5 407 betalningar, 24 månader avisering (2025-01 till 2026-12) |
| Lastverktyg | `apps/e2e/load/api-load.mjs`, en blandning av vanliga sidor (översikt, fakturor med filter, avtal, kundsök, objekt, fastigheter, fakturasummering, betalningar, hyreslista, kundfordran, fastighetsekonomi, ekonomiöversikt). Varje "användare" gör ett anrop i taget utan paus, alltså hårdare än verkliga användare. |

Köra själv: starta API:t mot en databas med QA-koncernen och kör
`node apps/e2e/load/api-load.mjs http://127.0.0.1:4100 <e-post> <lösenord> 1,5,10,25,50 20`.
Skriptet vägrar köra mot onrender.com och terrametry.se om inte `QA_LOAD_APPROVED=ja` är satt.

## Enskilda sidor, en användare

| Sida | Före | Efter | Orsak och åtgärd |
|---|---|---|---|
| Översikt (`/dashboard`) | 2,1 s | 0,21 s | Vyn `invoice_balance` hade delfrågor som kördes om för varje kolumn som använde saldot, och 12-månadersdiagrammet räknade varje månad med en fråga som inte kunde använda index. Ny vy med `LATERAL` (migrering 0038), diagrammet grupperat i en fråga per tabell, saldon per bolag i en enda grupperad fråga. |
| Fakturasummering | 1,1 s | 0,08 s | Samma vy. |
| Objekt (`/objects`) | 0,26 s | 0,02 s | Hyresgästens namn hämtades med en delfråga per objekt. Med radsäkerheten (RLS) blev det en full genomsökning av alla avtal per objekt. Nu en vanlig join. |
| Kundfordran (rapport) | – | 0,13 s | Oförändrad. |
| Fastighetsekonomi (ett år) | – | 0,3 s | Räknar året och sedan varje månad för sig (13 beräkningar). Godtagbart nu, men växer med antalet fakturor. Se `TECHNICAL_DEBT.md`. |
| Enskild faktura, saldo | – | 0,2 ms | |

## Last, hela blandningen

Före = utan migrering 0038 och utan omskrivningarna ovan. Svarstider i millisekunder.

| Samtidiga användare | Före p95 | Före anrop/s | Efter p50 | Efter p95 | Efter p99 | Efter anrop/s | Fel |
|---|---|---|---|---|---|---|---|
| 1 | 2 187 | – | 97 | 334 | 364 | 8,5 | 0 |
| 5 | – | – | 97 | 431 | 550 | 36,2 | 0 |
| 10 | 5 563 | 9,4 | 199 | 790 | 1 023 | 36,7 | 0 |
| 25 | – | – | 621 | 1 233 | 1 490 | 37,3 | 0 |
| 50 | 12 459 | – | 1 292 | 1 874 | 2 153 | 39,1 | 0 |

Tolkning: med en API-process och 4 kärnor klarar systemet omkring 37–39 anrop per sekund med den här blandningen. Det motsvarar betydligt fler än 50 verkliga användare, eftersom en människa gör kanske ett anrop var tionde sekund. Över 10 samtidiga "hårda" användare ökar svarstiden därför att CPU:n är full, inte för att något går sönder. Inga fel och inga 500 under hela körningen.
