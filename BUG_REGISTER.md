# Buggregister

Fel som hittats i kvalitetssäkringen från 2026-12-10. Äldre fynd från kodgranskningarna finns i `SECURITY_REVIEW.md` (nr 1–28) och följs upp där.

Prioritet: **P0** kritisk, **P1** hög, **P2** medel, **P3** låg (se ägarens definitioner i kvalitetssäkringsuppdraget).

| ID | Prio | Modul | Fel | Hittat | Status | Rättning | Test |
|---|---|---|---|---|---|---|---|
| BUG-001 | P0 | E-post | Det fanns ingen spärrlista. Tillåtelselistan var enda skyddet i testmiljön, och i produktion (utan tillåtelselista) fanns inget sätt att stoppa en viss adress. En adress som av misstag hamnade i tillåtelselistan fick e-post. Kopia och dold kopia fanns inte i modellen och kunde inte kontrolleras. | 2026-12-10, kodgranskning + test | FIXED | PR 1: `email-guard.ts`, migrering 0036, Administration → Användare → E-postspärr | `test/epostspar.test.ts` |
| BUG-002 | P3 | Fakturor | "Skicka" på en utfärdad faktura skapar en ny leverans varje gång. Ett dubbelklick eller upprepade klick skickar samma faktura flera gånger. Ingen spärr mot dubbelklick i backend. | 2026-12-10, test QA-MAIL-08 | Öppen | Föreslås: avvisa nytt utskick av samma faktura till samma adress inom t.ex. 60 sekunder | – |
