# UX-förbättringar

Genomgång 2026-12-10 i en riktig webbläsare (Chromium via Playwright) mot en lokal kopia med den syntetiska QA-koncernen (6 bolag, cirka 300 objekt, 5 700 avier). Skärmbilder: `/mnt/project-files/kvalitetssakring/skarmbilder/` i projektet (bara påhittade uppgifter). Inte provat i Safari eller Firefox, och ingen skärmläsare.

Typ: **Bugg** (fel), **Tillgänglighet**, **Förslag** (smakfråga eller förenkling).

## Mätt

| Kontroll | Resultat |
|---|---|
| Alla 34 sidor i menyn, dator 1440 px och mobil 390 px | Alla laddar, svar 200, inga JavaScript-fel i konsolen |
| Sidbredd på mobil | Ingen sida är bredare än skärmen (tabeller rullar inuti sin ram) |
| Laddtid till färdig sida (lokalt) | 0,5–1,1 s för alla sidor utom Avisering (2,0 s → 0,76 s efter rättning, se BUG-015) |
| Klickroboten (36 flöden i webbläsaren) | 35 gröna mot den stora testkoncernen. 1 kräver demoanvändaren Valter, som inte finns i den lokala kopian (grön i GitHub) |

## Fynd

| # | Sida | Typ | Iakttagelse | Åtgärd | Status |
|---|---|---|---|---|---|
| UX-1 | Översikt | Förslag | Kortet "Uthyrningsgrad" visade 80,5 % stort och 78,4 % i den lilla texten utan att säga att det ena är ekonomisk och det andra fysisk uthyrningsgrad. | Rubriken heter nu "Ekonomisk uthyrningsgrad" och den lilla texten börjar med "Fysisk:". | Rättat |
| UX-2 | Fakturor | Bugg (P3) | Med fler än 5 000 fakturor visades "5000 fakturor · Kvar att betala 4 029 042 kr" medan kortet ovanför sa "Obetalt 4 846 107 kr". Summan under listan gällde bara de 5 000 som visas. | Texten säger nu "De 5 000 senaste fakturorna visas · … för dessa". | Rättat (BUG-016) |
| UX-3 | Avisering | Bugg (P2) | Sidan tog 2 s att öppna med två års körningar. | Summor per körning räknas i en fråga (BUG-015). Nu 0,76 s. | Rättat |
| UX-4 | Fakturor, Kundreskontra (mobil) | Förslag | På mobilen syns bara Nr, Typ och Kund. Belopp och status kräver att man rullar åt sidan. | Visa belopp och status före kund på smala skärmar, eller kort i stället för tabell. | Öppen |
| UX-5 | Ekonomi | Förslag | Ett bolag utan intäkter (t.ex. ett bolag med bara tomma testfastigheter) får vakansgrad 100 % i bolagstabellen, vilket ser alarmerande ut. | Visa "–" när bolaget saknar uthyrningsbara objekt med hyresvärde. | Öppen |
| UX-6 | Översikt | Förslag | "Förfallna fakturor 267" och "Obetalt varav förfallet" visas på två ställen med olika ord. | Samma ord överallt ("förfallet"). | Öppen |
| UX-7 | Alla tabeller | Tillgänglighet | Sorterbara kolumnrubriker är knappar, men det syns inte för skärmläsare vilken kolumn som är sorterad. | `aria-sort` på rubriken. | Öppen |

## Inte gjort

- Manuell genomgång av varje formulär och dialog med tangentbord.
- Fakturans PDF och e-postmallar på mobil (PDF:erna öppnas och är giltiga, se QA-E2E-A).
- Safari och Firefox.
