# Arkanight WatchParty: progetto e piano

**Scopo.** Un gruppo di amici su Discord e Telegram sa sempre quali serate film ci sono, riceve gli avvisi sul telefono e sceglie insieme cosa guardare.

**Deciso con il committente**
- Discord e Telegram insieme; ne basta uno per persona. Chiunque nel gruppo crea serate; modifica e annullamento a chi l'ha creata e agli amministratori.
- Avvisi: alla creazione, la mattina stessa (ore 10), circa 30 minuti prima, a ogni spostamento o annullamento.
- Calendario online consultabile e abbonabile (Google, iPhone).
- Catalogo unico per film, serie TV e anime, senza duplicati e con filtro per tipo. Per film: titolo, anno, durata in minuti, regista, attore 1, attore 2, nomi di chi è interessato (agli ospiti non collegati solo il numero). Per serie e anime: stagioni, episodi, minuti a episodio, chi l'ha creata, due attori.
- Nel catalogo del gruppo si filtra per persona con i tag, anche più d'una, e volendo solo i titoli in comune. In vista i tre con più titoli, gli altri dietro "Mostra tutti". La ricerca trova anche le persone e mostra i loro titoli. Solo per chi ha collegato il dispositivo.
- Serie e anime hanno in tabella il numero TMDB negativo, perché TMDB numera film e serie separatamente.
- Nessuna password Letterboxd e nessun download obbligatorio: nickname una volta, scelta dei film con un tocco, rimozione automatica dei film segnati nel diario (feed RSS pubblico).
- Ora da decidere: il giorno si fissa subito, l'ora dopo, con avviso al gruppo.
- Su Discord il bot pubblica solo i post nel forum delle proposte e li tiene aggiornati: niente menzioni, promemoria, eventi, richieste di voto o risposte ai post altrui (gli avvisi si riattivano da /setup). Telegram continua ad avvisare.
- Il post CALENDARIO del forum è il canale di servizio: ci si scrivono i comandi e il bot ci tiene un solo messaggio con il programma, aggiornato in silenzio. Si riconosce dal nome.
- Annunci Discord in un canale di testo o in un forum (un post per serata, etichetta secondo il tipo).
- Forum Discord nei due sensi: i post scritti a mano con etichetta film, serie tv o anime entrano nel sito; giorno e ora si leggono dal testo; senza data diventano "Proposte senza data". Esclusi manga, altro e senza etichetta (solo visione, non lettura).
- Chi crea una serata o una proposta può modificarla in tutto fino all'inizio, e così gli amministratori; avviso al gruppo solo se cambiano titolo, giorno o ora.
- Amministratori del sito: chi amministra il gruppo Telegram o il server Discord, più le persone scelte in /setup.
- Una proposta si può pubblicare dal sito senza giorno ("Il giorno è ancora da decidere"); dalla modifica si fissa, oppure si toglie la data a una serata.
- Ognuno nasconde per sé le singole proposte senza data (vale su tutti i suoi dispositivi, riappaiono se prendono una data) e può chiudere l'intera sezione con una linguetta (solo su quel dispositivo).
- Ogni titolo ha la sua pagina (#scheda=numero TMDB) con trama, cast, trailer, chi è interessato e serate in programma. Trama in italiano, in inglese se manca. La leggono anche gli ospiti.
- La pagina Visti si apre sull'ultimo anno con serate concluse.
- Risposte: Mi interessa, Forse, No.
- Alla creazione si avvisa per nome chi aveva il film in lista.
- Votazione della data facoltativa, da 2 a 5 giorni; a parità vince il più vicino.
- Serie a puntate: la serata successiva nasce da sola con l'episodio giusto; si salta una volta o si ferma tutto.
- Le reazioni Discord positive valgono "Mi interessa"; i pulsanti hanno la precedenza.
- Dopo la serata: voto da 1 a 5, pagina Visti e classifica dell'anno.
- Ogni dispositivo si collega da solo al sito con una conferma sul bot (codice di 6 cifre, 15 minuti); da ospiti si vedono anche i film popolari.
- Chi usa Discord e Telegram unisce i due account dal sito: codice di 8 cifre, poi conferma con un pulsante del bot. Non si può annullare.
- Gli orari sono sempre indicati come indicativi.
- Non richiesti per ora: scelta della stanza, piattaforme di streaming, scelta casuale del film.
- Nome mostrato ovunque: Arkanight WatchParty.
- Grafica "Manifesto": tema Notte di base, Giallo a scelta con un pulsante.
- Escluso: lettura automatica delle pagine watchlist (vietata dai termini di Letterboxd). L'archivio esportato ufficialmente si importa mandando lo ZIP al bot Telegram o dal sito; il bot lavora 12 film al minuto e avvisa alla fine.

**Approcci valutati.** Cloudflare Workers gratuito (scelto: sempre acceso, installazione da browser); bot sul PC (gli avvisi non partono a PC spento); GitHub Actions (troppo impreciso per avvisi a 30 minuti).

**Vincoli.** Piano gratuito: 50 richieste esterne e 50 query per esecuzione, 10 ms di CPU: si lavora a piccoli lotti. Nessuna dipendenza a runtime. Fuso Europe/Rome.

**Moduli**
| File | Compito |
|---|---|
| src/time.js | fusi orari, lettura di "domani 21:30" |
| src/db.js | schema, persone, impostazioni |
| src/films.js | TMDB, catalogo, desideri, importazione |
| src/letterboxd.js | nickname, RSS, link |
| src/parties.js | serate, risposte, annunci, promemoria |
| src/discord.js, src/telegram.js | comandi e pulsanti |
| src/posts.js | proposte dal forum Discord, reazioni |
| src/board.js | post CALENDARIO su Discord |
| src/edit.js | modifica di una serata |
| src/polls.js | votazione della data |
| src/series.js | serate a puntate |
| src/login.js | collegamento dei dispositivi |
| src/import.js, public/watchlist.js | importazione della watchlist |
| src/archive.js | voti, archivio, classifica |
| src/web.js, src/setup.js | API del sito, calendario .ics, configurazione |
| public/ | sito |

**Casi da non sbagliare (coperti da test)**
1. Ora legale: 21:30 resta 21:30 a marzo e a ottobre.
2. Titoli che contengono date ("La febbre del sabato sera").
3. Doppio tocco: una sola serata, un solo promemoria.
4. Estranei che trovano il bot: nessun accesso.
5. Un servizio non risponde: l'altro funziona lo stesso.
