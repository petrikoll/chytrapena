# PUR M7 06.08 – souhrnný protokol
Datum: 31. 12. 2026. Rozsah: lokální kancelářská verze; nikoli schválení produkce.

| Krok | Stav | Výsledek / omezení |
|---|---|---|
| 06.04F.01 | Lokálně ověřeno | PDF 100 m², 150/200 mm, 46 000/55 200 Kč bez DPH; shodná příloha po obnově. |
| 06.04F.02 | Lokálně ověřeno | Návrh smlouvy a originál nabídky shodné po obnově; stará či chybějící nabídka blokována. Vícevariantní smlouva zatím blokována. |
| 06.04B.02 | Simulace ověřena | Potvrzení po zápisu a zpětném čtení; 20 cílených testů. |
| 06.04B.02 živý | Přeskočeno | Google Sheets a TEST nasazení neověřeny. |
| 06.04G | Lokálně ověřeno | Obchodní vazby a blokování starého souhlasu. |
| 06.04H | Lokálně ověřeno | PDF, DOCX/XLSX/PPTX, upravená kopie XLSX bez změny originálu. |
| 06.05 | Lokálně ověřeno | Poptávka až předání a vyúčtování; 51 520 − 15 456 = 36 064 Kč. Faktura nevystavena. |
| 06.06 | Změřeno | Start 1,87 s / 8,51 s při 4× zpomalení CPU; experiment odmítnut. Opakovaná navigace 88–136 ms; malá sada, CRM neměřeno. |
| 06.07 | Lokální rozsah ověřen | 21/21 skriptů; kancelářská navigace 1440×960, 820×1180, 390×844; simulovaná záloha a souběh, 6/6 kontrol termínu a realizace. Nejde o živé zápisy ani úplný test všech obrazovek na fyzických zařízeních. |
| 06.07 aplikátor | Odloženo | Viditelnost a oprávnění budou definovány uživatelem. |
| 06.07 cloud | Přeskočeno | Živé Google Sheets/Drive, zámky, synchronizace, zálohy a nasazení neověřeny. Hláška konfliktu v UI neověřena. |
| 06.08 | Balíček vytvořen | Základ 06.05 FIX zachován; lokální kopie mění pouze příznak data-workspace. |

## Kontrola finálního balíčku
Nový start neověřen: It looks like you are using Playwright Sync API inside the asyncio loop.
Please use the Async API instead.
Původní soubory zachovány bajtově; ZIP kontrolován CRC a SHA-256 manifestem. Historické protokoly jsou přiloženy. Nic nebylo nasazeno ani odesláno.
