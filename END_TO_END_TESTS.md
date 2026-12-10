# Flödestester (end-to-end)

Kvalitetssäkringen 2026-12-10. Scenarierna kommer från ägarens uppdrag (avsnitt 6). Status enligt `QA_TEST_PLAN.md`. Allt är kört lokalt mot en isolerad databas genom API:t, med kontroll i databasen. Inget är klickat i webbläsaren än (Claude har ingen webbläsare kopplad); Klickrobotens Playwright-tester i `apps/e2e` täcker en del av gränssnittet i CI.

| Scenario | Status | Automatiskt test | Vad som är verifierat | Kvar |
|---|---|---|---|---|
| A Ny hyresgäst | PASS (API) | `qa-flode-hyresgast.test.ts` | Nytt bolag, fastighet, objekt syns som ledigt, intresseanmälan omvandlas till hyresgäst och avtal (inte två gånger), aktivering, deposition, dubbeluthyrning stoppas, nyckelkvittens som PDF, Mina sidor-inbjudan utan synlig länk, avisering, faktura-PDF, utskick (simulerat), samma period kan inte aviseras igen, betalning, kundreskontra 0, SIE balanserar och 1510 = 0, fastighetsekonomi och hyreslista | Riktigt e-postutskick till godkänd adress (kräver testmiljön), klick i webbläsaren |
| B Årlig hyreshöjning | PASS (API, befintliga tester) | `rent-adjustments.test.ts`, `contracts.test.ts` (index) | Procent med avrundning, fast belopp, historik, inte två gånger samma datum, ångra, inte ångra när ny hyra finns på en avi, bolagsisolering, indexuppräkning | Retroaktiv höjning och samtidiga justeringar saknar eget test |
| C Kvartal och flerperiod | PASS (API) | `qa-ekonomi.test.ts`, `billing-periods.test.ts` | Kvartal mot oberoende facit på öret, moms, OCR, nummerserie, dubbelavisering stoppas, delperioder | – |
| D Obetald hyra | PASS (API, befintliga tester) | `payments.test.ts`, `collection.test.ts` | Påminnelse med avgift, ränta per dag med halvårsskifte, ränta på nästa avi, avbetalningsplan och bruten plan, inkassoärende och fil, kundförlust med kreditfaktura på 6350 och i SIE | Hela kedjan i ett enda test med en kund |
| E Uppsägning och avflyttning | PASS (API) | `qa-flode-hyresgast.test.ts` | Slutdatum ur uppsägningstid (3 månader från månadsskiftet), sista avin, inga avier efter slutdatum, nycklar åter och borttappad, inte fler än utlämnade, deposition återbetald, överlappande nytt avtal stoppas, nytt avtal från dagen efter, historiken kvar | Avtalsbevakningens påminnelse i tid |
| F Felanmälan | PASS (API, befintliga tester) | `work-orders.test.ts`, `mina-sidor.test.ts` | Publikt formulär, bilder, Mina sidor, arbetsorder, hantverkarlänk, avslut | Koppling leverantörsfaktura → fastighetsekonomi i samma flöde |
| G Myndighetskrav | PASS (API) | `compliance.test.ts` | Intervall, påminnelser, dokument, rättelse och radering av kontroll (BUG-008 rättad), samtidiga kontroller | – |
| H Gränsdragning | PASS (API, befintliga tester) | `gransdragning.test.ts` | Mallar, kopplingar, PDF | – |
| I Leverantörsfakturor | PASS (API, befintliga tester) | `suppliers*.test.ts` | Kontering, attest, betalning, moms, fastighetsekonomi | Samtidig attest av samma faktura |
| J GDPR | PARTIAL | `gdpr.test.ts`, `qa-gdpr-tackning.test.ts` | Registerutdrag, anonymisering, gallring för kunder, ärenden, intresseanmälningar | Autogiromedgivanden och nyckelkvittenser saknas (SECURITY_REVIEW 8) |
| K Uppgifter | PASS (API, befintliga tester) | `tasks.test.ts` | Återkommande, status, Mina uppgifter, roll Fastighetsskötare | – |
| L Mina sidor | PASS (API) | `mina-sidor.test.ts` | Inloggning med engångslänk, egna avier, avtal, nycklar, ärenden, meddelanden, kontaktuppgifter, isolering mot grannen och andra bolag | Lösenordsåterställning finns inte (inloggning sker med länk) |

## Iakttagelser

- Samtidiga hyresjusteringar och samtidig attest och betalning av samma leverantörsfaktura är testade i `qa-samtidighet-2.test.ts` (inga fel). Halvårs- och årsavisering är kontrollerade mot facit (QA-FIN-11). Retroaktiv hyreshöjning har inget eget test än. De står kvar som nästa steg i `QA_TEST_PLAN.md`.
