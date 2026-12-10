# Ekonomisk validering

Kvalitetssäkringen 2026-12-10. Facit är räknat med egen, enkel kod i testerna (`apps/api/test/qa-ekonomi.test.ts`), inte med systemets funktioner. Allt körs lokalt och i GitHub vid varje ändring.

**Viktigt:** det här visar att systemet räknar som avsett och att reskontra och bokföringsunderlag går ihop. Det ersätter inte en redovisningskonsults granskning av kontering, momsregler och SIE-filen i Hogia inför skarp drift.

## Verifierat på öret

| Område | Hur | Resultat |
|---|---|---|
| Hyra för delar av månader | 5 000 slumpade perioder 2027–2029, skottår och årsskiften | 0 öre skillnad |
| Moms 25, 12 och 6 % och öresavrundning | 20 000 slumpade belopp, positiva och negativa | 0 öre skillnad |
| OCR (Bankgirots längd- och kontrollsiffra) | 5 000 referenser, ändrad siffra upptäcks | Lika |
| Svenska bankdagar för förfallodag | 2026–2030 mot handskriven helgdagskalender | 0 avvikande dagar |
| Kvartal (en avi per månad) | Bostad med två objekt från den 17:e, momspliktig lokal 10 feb–20 mar | Exakt. Avrundning sker per avi, vilket är rätt när varje månad är en egen avi |
| Halvår och helår på en samlad faktura | Jul–dec 2027 och hela 2028 | Exakt, en rad per månad och objekt |
| Dubbelavisering | Samma period igen, fem samtidiga körningar och godkännanden | Aldrig två avier för samma avtal och period |
| Nummerserier | Fakturanummer och OCR efter 24 månader för en koncern | 0 luckor, 0 dubbletter |

## Reskontra och bokföring

| Kontroll | Resultat |
|---|---|
| Fakturornas saldon = fakturor och kreditfakturor − fördelade betalningar | Lika |
| Inbetalt = fördelat + ej fördelat + återbetalt (även efter samtidiga och elaka bankfiler) | Lika |
| Varje verifikation i SIE summerar till 0 | 0 obalanserade |
| Kundfordran 1510 i SIE = reskontrans saldo | Lika |
| Förskott från kunder 2420 i SIE = ej fördelade inbetalningar | Lika |
| Negativa fakturasaldon | 0 (efter BUG-004) |
| Överbetalning, betalning på betald eller krediterad faktura, betalning mellan inläsning och bokföring | Blir tillgodo på kunden, aldrig överbetalning |
| Samtidig kreditering och betalning | Aldrig överkrediterat eller negativt |
| QA-koncernen efter 24 månader (5 684 avier, 5 407 betalningar) | Inga avier efter avtalsslut, inga dubbla perioder, reskontraekvationen går ihop |

## Ändrad affärsregel (ägarens beslut 2026-12-10)

Kreditering av en betald eller delbetald faktura: fakturan får saldo 0 och det kunden betalat blir ett tillgodo på kunden (ej fördelat), som kan fördelas på nästa avi eller betalas tillbaka. Bokförs D 1510 / K 2420 samma dag som krediteringen. Dröjsmålsräntan räknar fakturan som betald fram till krediteringen. Fakturor som redan har negativt saldo ändras inte automatiskt.

## Behöver bedömas av redovisningskunnig

- Kontering per artikel och momskod mot bolagens kontoplan i Hogia.
- Tvåminutersregeln: en fördelning inom två minuter från betalningen bokförs på betalningen, en senare som egen händelse (SECURITY_REVIEW 23).
- Hur en SIE-export ska hanteras om den ångras efter import i Hogia (SECURITY_REVIEW 9).
- Referensränta och rätt till påminnelseavgift per avtal (SECURITY_REVIEW 10).
- Parallell jämförelse mot Hogia DinHyresvärd: kräver underlag ur Hogia för samma månad.
