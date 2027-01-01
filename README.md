# Arkanight WatchParty

Serate film, serie TV e anime del gruppo su Discord e Telegram, con calendario online, avvisi sul telefono e catalogo di quello che volete vedere.

[![Installa su Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/MedRoll/WatchParty)

Il pulsante funziona quando questi file sono nel repository pubblico `MedRoll/WatchParty`. Se usi un altro nome, cambialo anche nel link qui sopra.

## Installazione (tutto dal browser)

Tieni i tre token in un blocco note mentre fai i passaggi. **Non condividerli con nessuno e non caricarli su GitHub.**

### 1. Token dei film (TMDB)
1. Crea un account gratuito su [themoviedb.org](https://www.themoviedb.org/signup).
2. Vai in **Impostazioni, API** e richiedi una chiave per uso personale.
3. Copia il **token di accesso in lettura** (quello lungo).

### 2. Bot Discord
1. Apri il [Developer Portal](https://discord.com/developers/applications) e premi **New Application**. Il nome che scegli è quello del bot.
2. Nella sezione **Bot** premi **Reset Token** e copia il token.

### 3. Bot Telegram
1. Scrivi a [@BotFather](https://t.me/BotFather) il comando `/newbot` e scegli nome e username.
2. Copia il token che ti risponde.

### 4. File su GitHub
1. Crea un repository **pubblico** chiamato `WatchParty`.
2. Estrai lo zip e trascina **tutto il contenuto** della cartella nella pagina del repository, compreso `.dev.vars.example`. Poi premi **Commit changes**.

### 5. Cloudflare
0. Nella [pagina D1](https://dash.cloudflare.com/?to=/:account/workers/d1) crea un database chiamato `watch-party`, copia il suo **Database ID** e mettilo in `wrangler.jsonc`, alla voce `database_id`. Non è una password.
1. Premi **Deploy to Cloudflare** in cima a questa pagina e accedi, o crea un account gratuito.
2. Collega GitHub. Cloudflare crea una sua copia del progetto: dai a questa copia un nome diverso, per esempio `watch-party-online`.
3. Incolla i tre token e inventa una password lunga per `ADMIN_KEY`. Se non usi Discord o Telegram, al posto di quel token scrivi `no`.
4. Conferma e aspetta la fine. Ottieni un indirizzo tipo `https://watch-party.tuonome.workers.dev`.

### 6. Collegamento ai gruppi
1. Apri l'indirizzo aggiungendo `/setup` in fondo ed entra con la password.
2. **Telegram:** premi "Aggiungi il bot al gruppo" e scegli il gruppo.
3. **Discord:** premi "Invita il bot nel server", poi "Ricontrolla". Scegli canale degli annunci, canale vocale e chi avvisare, poi salva.
4. Premi "Manda la prova": il messaggio deve arrivare su entrambi.

Se il gruppo Telegram è numeroso, rendi il bot amministratore: riconosce i membri anche in privato e sa chi può modificare le serate degli altri.

## Comandi (uguali su Discord e Telegram)

| Comando | Cosa fa |
|---|---|
| `/serata` | Crea una serata e avvisa tutti. Su Telegram: `/serata Alien domani 21:30` |
| `/serate` | Le prossime serate |
| `/film` | Il catalogo del gruppo |
| `/aggiungi` | Aggiunge un film, una serie o un anime, da titolo o link (IMDb, TMDB; Letterboxd per i film) |
| `/scegli` | Apre la pagina con le locandine |
| `/calendario` | Apre il calendario |
| `/entra` | Collega al sito un telefono o un PC, col codice mostrato dalla pagina |
| `/importa` | Telegram: porta qui la watchlist di Letterboxd mandando il file ZIP al bot |
| `/letterboxd` | Collega il profilo col solo nickname |
| `/sposta` | Cambia giorno, ora o entrambi. Su Telegram anche `/sposta 21:15` o `/sposta domani 21:15` |
| `/vota` | Fa votare la data. Su Telegram: `/vota Alien venerdì 21:30, sabato 21:00, domenica` |
| `/serie` | Una serata a puntate che si ripete (su Telegram si crea dal sito) |
| `/classifica` | Il vostro anno: film più amati, chi organizza, ore insieme |
| `/modifica` | Modifica una serata: titolo, giorno, ora, note, episodi. Su Telegram apre il sito già pronto |
| `/annulla` | Annulla una serata. Come `/sposta`, è per chi l'ha creata e per gli amministratori |

## Telefono e PC insieme

Chi apre il sito senza link personale vede programma, film e classifica come ospite. Per usarlo a proprio nome tocca "Collega questo dispositivo" e conferma su Telegram, oppure scrive al bot `/entra` seguito dal codice. Si fa una volta per ogni browser: quello interno di Telegram e Chrome contano come due. I film scelti sono gli stessi su tutti i dispositivi collegati alla stessa persona.

Discord e Telegram partono come due persone separate. Per unirle, dal sito tocca "Unisci il tuo account Discord" (o Telegram) e conferma dal bot. Film, risposte, voti e proposte diventano gli stessi; non si può tornare indietro. Si uniscono da soli anche scrivendo `/letterboxd` con lo stesso nickname su entrambi.

## Film, serie TV e anime

Stanno nello stesso catalogo, con i filtri Tutto, Film, Serie TV e Anime. Per "anime" si intendono le serie animate giapponesi; i film d'animazione restano tra i film. Dati, episodi e locandine arrivano da TMDB. Letterboxd riguarda i film: serie e anime si aggiungono dal sito o con `/aggiungi`. Votare una puntata non toglie la serie dalla lista, succede solo con l'ultima.

## Modificare una serata

Chi l'ha creata (o un amministratore) la apre dal sito e tocca "Modifica". Si può cambiare tutto: cosa si guarda, giorno, ora, note, episodi, ripetizione. Se cambia il titolo o il momento il gruppo riceve un avviso; se cambiano solo le note si aggiorna la scheda, senza disturbare. Le risposte già date restano. Si può fare fino all'inizio della serata.

Gli amministratori del sito si scelgono in `/setup`, alla voce "Amministratori del sito": modificano le serate e le proposte di tutti. Chi amministra il gruppo Telegram o il server Discord lo è in automatico, da quando usa il bot.

## Proposte senza data

In "Nuova serata" spunta "Il giorno è ancora da decidere": la proposta si pubblica subito. Il giorno si fissa dopo, da "Modifica", oppure si fa votare. Ognuno può nascondere dal proprio elenco le proposte che non gli interessano: restano sotto, in "proposte nascoste", e gli altri continuano a vederle. Se una proposta nascosta prende una data, torna visibile nel programma. La linguetta accanto al titolo chiude tutta la sezione su quel dispositivo.

Allo stesso modo si può togliere la data a una serata già fissata: torna tra le proposte e le risposte restano.

## La pagina di un titolo

Nella sezione "Del gruppo" ci sono i tag delle persone, col numero di titoli di ognuna: toccane uno o più per vedere solo i loro. In vista ci sono i tre con più titoli, gli altri con "Mostra tutti". Anche la ricerca riconosce le persone: scrivendo un nome escono tutti i titoli che le interessano, dopo quelli che hanno quella parola nel titolo, nel regista o negli attori. Con almeno due persone puoi chiedere solo i titoli che hanno in comune. La scelta resta salvata su quel dispositivo; gli ospiti non vedono i tag.

Nel catalogo tocca una locandina: si apre la pagina con trama, cast, trailer, chi è interessato e le serate in programma. Dal programma ci si arriva con "Trama e dettagli". Se la trama in italiano manca, è in inglese.

## Votazione della data

È facoltativa: in "Nuova serata" scegli "Facciamo votare" e proponi da due a cinque giorni. Ognuno vota tutti i giorni in cui può, da Discord, Telegram o sito. Alla scadenza vince il più votato (a parità, il più vicino) e la serata va in calendario da sola. Si può aprire anche su una proposta senza data.

## Serie a puntate

In "Nuova serata" cerca la serie o l'anime, indica da quale episodio partite e quanti ne guardate, e spunta "Si ripete, a puntate". Gli episodi si contano di fila dalla prima stagione. Se la serie è finita, si ferma da sola dopo l'ultimo. Finita una serata nasce la successiva, con l'episodio che avanza. Chi seguiva resta tra gli interessati. Si può saltare una volta o fermare tutta la serie.

## Voti e archivio

La mattina dopo, dalle 10, il bot chiede un voto da 1 a 5. La pagina **Visti** raccoglie le serate concluse, i voti e la classifica dell'anno. Chi vota un film lo toglie dalla propria lista dei desideri. Se una serata non si è fatta, chi l'ha creata la toglie da lì.

Le ore e le presenze contano chi ha risposto "Mi interessa" o ha votato.

## Ora da decidere

Se sapete il giorno ma non l'ora, scegliete "Ora da decidere". La serata compare nel calendario, il promemoria del mattino ricorda di fissare l'ora e, quando la fissate, il gruppo riceve l'avviso.

## Forum delle proposte su Discord

In `/setup`, come canale degli annunci puoi scegliere un forum. Ogni serata creata da sito, Discord o Telegram apre da sola un post con locandina, dettagli e pulsanti. L'etichetta è quella con lo stesso nome del tipo di serata: film, serie tv, anime, manga, altro. Promemoria, spostamenti e annullamenti arrivano dentro il post, e il titolo si aggiorna.

Funziona anche al contrario. Ogni 5 minuti il bot guarda i post scritti a mano nel forum e porta sul sito quelli con etichetta **film**, **serie tv** o **anime** (non manga, altro o senza etichetta):

- Legge giorno e ora dal titolo e dal testo del primo messaggio: "lunedì 28 dicembre", "29/12 alle 21:30", "domani ore 21". Se poi l'autore li corregge nel post, la serata si aggiorna.
- Senza data, la proposta finisce in "Proposte senza data". Chi l'ha scritta, o un amministratore, la fissa dal sito o con `/sposta`.
- Se hai attivato gli avvisi, nei post nuovi il bot risponde con una scheda e i pulsanti. Altrimenti la aggiunge solo quando si apre una votazione della data. I post già presenti all'attivazione entrano nel sito senza messaggi.
- Al bot servono i permessi "Leggere la cronologia dei messaggi" e "Message Content Intent". Il secondo prova ad attivarlo da solo `/setup`, che avvisa se non ci riesce.


## Il post CALENDARIO

Se nel forum c'è un post che si chiama "Calendario", il bot lo usa come canale di servizio. Ci tiene un solo messaggio, che si aggiorna da solo, con le prossime serate, le proposte senza data e i comandi principali; lo scrive senza suono e senza menzioni. Il sito manda lì chi deve scrivere `/entra`. Il post non diventa mai una proposta. Si disattiva da `/setup`.

## Reazioni su Discord

Cuori, spunte, pollici in su e simili sul post di una serata valgono come "Mi interessa". Il bot le rilegge a rotazione, di solito entro 10-20 minuti. Le risposte date con i pulsanti hanno la precedenza, e togliendo la reazione si toglie l'interesse. Le emoji personalizzate del server non contano.

## Discord: solo post, oppure anche avvisi

Di base su Discord il bot pubblica soltanto: un post per ogni serata, con scheda e pulsanti. Spostamenti, modifiche e annullamenti aggiornano la scheda e il titolo del post. Non manda menzioni, promemoria, richieste di voto e non crea eventi del server. I post scritti a mano entrano nel sito senza risposte del bot. In `/setup`, alla voce "Cosa fa il bot su Discord", si possono attivare gli avvisi. Telegram non cambia.

## Avvisi

Su Telegram, e su Discord se li attivi:

- Alla creazione, alle 10 del giorno stesso, circa 30 minuti prima, e a ogni spostamento o annullamento.
- Alla creazione viene menzionato chi aveva quel film nella propria lista.
- Trenta minuti prima viene menzionato chi ha risposto "Mi interessa" o "Forse".
- Chi preme "Mi interessa" sull'evento Discord riceve anche l'avviso di inizio.

## Letterboxd

- Una volta al giorno il bot legge il feed RSS pubblico dei profili collegati e toglie dalla lista i film segnati nel diario.
- La watchlist non è nel feed e Letterboxd vieta di leggerne le pagine con un programma. Si sceglie quindi dal sito, o si importa l'archivio esportato: si manda lo ZIP in chat privata al bot Telegram (`/importa`), oppure lo si carica dalla pagina Catalogo. Del file si legge solo la watchlist.
- Chi usa sia Discord sia Telegram scrive lo stesso nickname su entrambi: i due account si uniscono.

## Da sapere

- Il calendario è visibile a chiunque abbia l'indirizzo, senza i nomi dei partecipanti. I nomi si vedono solo dai dispositivi collegati.
- Il link personale vale come una chiave: non va condiviso.
- Il bot Discord risulta "offline" nell'elenco dei membri: è normale, risponde lo stesso.

## Per chi sviluppa

`npm install`, poi `npm test`: prova il sistema completo con Discord, Telegram, TMDB e Letterboxd simulati. Il progetto è descritto in `docs/progetto.md`.

Dati e locandine: TMDB. This product uses the TMDB API but is not endorsed or certified by TMDB.
