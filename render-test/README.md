# M7 TEST: jedno přihlášené čtení přes Render

Samostatná sonda, nikoli nasazení celé M7. Bez Gmailu, Drive, zápisů, změn v Apps Scriptu a bez změn sdílení tabulky. Po Google OAuth ověří povolený účet a zavolá přímo Sheets API, pouze `Customers!A1` v sešitu nastaveném na serveru. Výstup vrací název rozsahu a `sheetsMs`, nikoli hodnotu buňky, e-mail, ID sešitu nebo token. Doba nezahrnuje přihlášení ani probuzení Renderu. Token se nepersistuje a nepožaduje se přístup offline.

## Render

Web Service; GitHub `petrikoll/chytrapena`; větev `m7-render-test`; Root Directory `render-test`; Language Node; Build Command `npm test`; Start Command `npm start`; Free; Frankfurt. Health Check Path `/healthz`. Název např. `chytrapena-m7-test`. `/healthz` bez konfigurace ukáže `configured:false` a žádná data nejsou přístupná. Render dodá `PORT` a `RENDER_EXTERNAL_URL` automaticky. Nepřipojovat stávající službu DEMO V1.

## Google OAuth a konfigurace po prvním nasazení

1. V Google Cloud povol Google Sheets API. OAuth klient musí být typu Web application; pro osobní Gmail v režimu External / Testing přidej oprávněný účet mezi testovací uživatele. Do Authorized redirect URIs vlož přesnou adresu nového Renderu s koncovkou `/oauth/callback`.
2. Do Render → Environment zadej `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `M7_TEST_EMAIL` (oprávněný Google účet) a `M7_TEST_SHEET_ID` (ID ověřené TEST tabulky, nikdy produkční). Použij pouze samostatnou konfiguraci testu. Hodnoty nepatří do GitHubu ani do chatu.
3. Otevři `/healthz`, ověř `configured:true`, pak na `/` zvol přihlášení. Uspěje-li test, uvidíš `ok:true`, pevný rozsah a dobu čtení. Aplikace požaduje Google oprávnění ke čtení tabulek; scope Googlu není omezený na jednu tabulku, pevnou tabulku a buňku vynucuje tento server. Nepovoluj souhlas, pokud rozsah nechceš udělit.

Free služba se po nečinnosti uspává; pro porovnání odezvy zaznamenávej probuzení zvlášť. `npm test` používá simulované odpovědi Googlu, nikoli živou tabulku.
