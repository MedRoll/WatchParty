import { cut, UserError, norm, plural } from './util.js';
import { readLink, slugQueries } from './letterboxd.js';

async function tmdb(app, path, params = {}, timeout = 8000) {
  const key = app.env.TMDB_TOKEN?.trim();
  if (!key) throw new UserError('Manca il token di TMDB: va inserito nelle impostazioni.');
  const u = new URL('https://api.themoviedb.org/3' + path);
  const headers = { accept: 'application/json' };
  if (/^[0-9a-f]{32}$/i.test(key)) u.searchParams.set('api_key', key); else headers.authorization = `Bearer ${key}`;
  for (const [k, v] of Object.entries({ language: 'it-IT', ...params })) if (v != null) u.searchParams.set(k, v);
  const ask = () => fetch(u, { headers, signal: AbortSignal.timeout(timeout) }).catch((e) => ({ status: e.name === 'TimeoutError' ? 408 : 503 }));
  let r = await ask();
  // TMDB ogni tanto sbaglia la prima risposta: si riprova una volta. Dopo un'attesa andata a vuoto no, durerebbe troppo.
  if (r.status >= 500 || r.status === 429) { await new Promise((ok) => setTimeout(ok, 300)); r = await ask(); }
  if (r.status === 404) return null;
  if (r.status === 401) throw new UserError('Il token di TMDB non è valido.');
  if (!r.ok) throw new UserError("L'archivio dei film non risponde. Riprova tra poco.");
  return r.json();
}
export const tmdbCheck = (app) => tmdb(app, '/configuration');

// Film, serie TV e anime stanno nella stessa tabella. TMDB numera film e serie separatamente:
// qui le serie hanno il numero negativo, così non si confondono con i film.
export const SHOWS = ['serie tv', 'anime'];
const KIND_NAME = { 'serie tv': 'serie TV', anime: 'anime' };
const ANIME_KEYWORD = '210024';
export const isShow = (f) => !!f && SHOWS.includes(f.kind);

const stub = (m) => {
  const tv = m.title == null, genres = m.genre_ids || (m.genres || []).map((g) => g.id);
  return {
    id: tv ? -m.id : m.id, title: tv ? m.name : m.title, original: tv ? m.original_name : m.original_title,
    year: +((tv ? m.first_air_date : m.release_date) || '').slice(0, 4) || null, poster: m.poster_path || null, pop: m.popularity || 0,
    kind: !tv ? 'film' : genres.includes(16) && m.original_language === 'ja' ? 'anime' : 'serie tv',
  };
};
/** Falso per i nomi in giapponese, coreano, russo...: in quel caso si usa la versione inglese. */
const latin = (t) => !/[\u0370-\u1DFF\u2E80-\uD7FF\uF900-\uFAFF]/.test(t || '');

/** Un elenco di TMDB; i titoli senza traduzione italiana si leggono in inglese. */
async function listOf(app, path, { language: only, ...params }, { timeout, raw } = {}) {
  const read = async (language) => ((await tmdb(app, path, { include_adult: 'false', ...params, language }, timeout))?.results || []).filter((m) => m.media_type !== 'person').map(stub).filter((f) => f.title);
  const list = await read(only || 'it-IT');
  if (raw || only || list.every((f) => latin(f.title))) return list;
  const en = new Map((await read('en-US').catch(() => [])).map((f) => [f.id, f.title]));
  return list.map((f) => (latin(f.title) || !latin(en.get(f.id)) ? f : { ...f, title: en.get(f.id) || f.title }));
}
export const searchFilms = (app, q, { year, language, ...o } = {}) => listOf(app, '/search/movie', { query: q, year, language }, o);
export const searchShows = (app, q, { year, language, ...o } = {}) => listOf(app, '/search/tv', { query: q, first_air_date_year: year, language }, o);
/** Cerca in tutto, oppure solo tra film, serie TV o anime. */
export async function searchAll(app, q, { kind, year, ...o } = {}) {
  if (kind === 'film') return searchFilms(app, q, { year, ...o });
  if (kind) return (await searchShows(app, q, { year, ...o })).filter((f) => f.kind === kind);
  if (year) return (await Promise.all([searchFilms(app, q, { year, ...o }), searchShows(app, q, { year, ...o })])).flat();
  return listOf(app, '/search/multi', { query: q }, o);
}
const POPULAR = {
  film: ['/discover/movie', {}],
  'serie tv': ['/discover/tv', { without_keywords: ANIME_KEYWORD }],
  anime: ['/discover/tv', { with_genres: 16, with_original_language: 'ja' }],
};
/** I più conosciuti; senza tipo, film, serie e anime alternati. */
export async function popular(app, page = 1, kind = '') {
  const kinds = kind ? [kind] : Object.keys(POPULAR);
  const got = await Promise.all(kinds.map((k) => listOf(app, POPULAR[k][0], { sort_by: 'vote_count.desc', page, ...POPULAR[k][1] })));
  const lists = got.map((l, i) => l.filter((f) => f.kind === kinds[i])), list = [];
  for (let i = 0; i < 20; i++) for (const l of lists) if (l[i]) list.push(l[i]);
  return { list, more: got.some((l) => l.length === 20) };
}

/** Miglior risultato; exact=true se titolo (e anno, se noto) coincidono. */
export function pickBest(list, q, year) {
  const n = norm(q);
  const score = (f) => (norm(f.title) === n || norm(f.original) === n ? 100 : 0)
    + (year ? (f.year === year ? 50 : Math.abs((f.year || 0) - year) === 1 ? 30 : 0) : 0);
  let best = null, bs = -1;
  for (const f of list) { const s = score(f) + Math.min(f.pop, 900) / 100; if (s > bs) { best = f; bs = s; } }
  return best && { film: best, exact: score(best) >= (year ? 130 : 100) };
}

/** Toglie dal titolo di un post ciò che non fa parte dell'opera: "Black Clover Ep 179" -> "Black Clover" */
export const cleanTitle = (t) => t.replace(/[\u{1F000}-\u{1FFFF}\u2600-\u27BF]/gu, ' ')
  .replace(/\b(ep|epis\w*|stagion\w*|season|parte)\b\.?\s*\d.*$/i, '').replace(/\s+con\s+\S.*$/i, '').replace(/\b(serie\s*tv|anime|manga|film|watch\s*party)\b/gi, ' ').replace(/[\s:,.–-]+$/, '').replace(/\s+/g, ' ').trim();
const titles = (t) => [...new Set([t.trim(), cleanTitle(t)])].filter(Boolean);

/** Solo se il titolo coincide davvero: meglio nessuna locandina che quella sbagliata. */
export async function exactFilm(app, title) {
  for (const t of titles(title)) {
    const m = t.match(/^(.+?)\s*\((\d{4})\)$/), q = m ? m[1] : t, year = m ? +m[2] : undefined;
    const b = pickBest(await searchFilms(app, q, { year }), q, year);
    if (b?.exact) return b.film.id;
  }
  return null;
}
/** La serie con questo titolo, se coincide davvero. */
export async function exactShow(app, title) {
  const list = titles(title);
  for (const [q, language] of [...list.map((t) => [t, 'en-US']), [list.at(-1), 'it-IT']]) {
    const hit = (await searchShows(app, q, { language })).find((x) => norm(x.title) === norm(q) || norm(x.original) === norm(q));
    if (hit) return hit.id;
  }
  return null;
}

const credits = (id, x) => ({
  by: (id < 0 ? x.created_by || [] : (x.credits?.crew || []).filter((c) => c.job === 'Director')).map((c) => c.name),
  cast: [...(x.credits?.cast || [])].sort((a, b) => a.order - b.order),
});
const lasts = (id, d) => (id < 0 ? d.episode_run_time?.[0] || d.last_episode_to_air?.runtime : d.runtime) || null;
const ended = (id, d) => (id < 0 && /^(ended|canceled)$/i.test(d.status || '') ? 1 : 0);

/** Tutto quello che serve alla pagina di un titolo. Si legge da TMDB a ogni apertura e non si salva. */
export async function filmSheet(app, id) {
  if (!Number.isInteger(id) || !id) throw new UserError('Titolo non trovato.');
  const row = await app.one(`SELECT * FROM films WHERE id=?`, id);
  const read = (language) => tmdb(app, id < 0 ? `/tv/${-id}` : `/movie/${id}`, { append_to_response: 'credits,videos', include_video_language: 'it,en', language });
  let d;
  try { d = await read('it-IT'); } catch (e) { if (!row) throw e; }
  if (!d) { if (!row) throw new UserError('Titolo non trovato.'); return { ...row, genres: [], cast: [], plot: null, partial: true }; }
  const base = stub(d), it = credits(id, d), cast = it.cast.slice(0, 8);
  // Trama o nomi che in italiano mancano si leggono in inglese.
  const en = !d.overview || ![base.title, ...it.by, ...cast.map((c) => c.name)].every(latin) ? await read('en-US').catch(() => null) : null;
  const who = en ? credits(id, en) : it, film = (d.videos?.results || []).filter((v) => v.site === 'YouTube' && v.type === 'Trailer');
  const title = latin(base.title) ? base.title : (en && stub(en).title) || base.title;
  return {
    ...base, title, original: base.original && norm(base.original) !== norm(title) ? base.original : null, runtime: lasts(id, d), director: who.by.slice(0, 3).join(', ') || null,
    seasons: d.number_of_seasons || null, episodes: d.number_of_episodes || null, over: ended(id, d), genres: (d.genres || []).map((g) => g.name).filter(Boolean),
    cast: who.cast.slice(0, 8).map((c) => ({ name: c.name, role: latin(c.character) ? c.character || null : null })),
    plot: d.overview || en?.overview || null, english: !d.overview && !!en?.overview,
    trailer: (film.find((v) => v.iso_639_1 === 'it') || film[0] || (en?.videos?.results || []).find((v) => v.site === 'YouTube' && v.type === 'Trailer'))?.key || null,
  };
}

const FIELDS = ['title', 'original', 'year', 'runtime', 'director', 'actor1', 'actor2', 'poster', 'kind', 'seasons', 'episodes', 'over'];

/**
 * Scheda completa, salvata una volta sola. Con `fresh` le serie ancora in corso si rileggono, perché gli episodi aumentano.
 * Per le serie: runtime = minuti di un episodio, director = chi l'ha creata, over = 1 se è finita.
 */
export async function getFilm(app, id, { fresh } = {}) {
  const row = await app.one(`SELECT * FROM films WHERE id=?`, id);
  if (row?.ready && !(fresh && isShow(row) && !row.over)) return row;
  const read = (language) => tmdb(app, id < 0 ? `/tv/${-id}` : `/movie/${id}`, { append_to_response: 'credits', language });
  let d;
  try { d = await read('it-IT'); } catch (e) { if (row?.ready) return row; throw e; }
  if (!d) { if (row) await app.run(`UPDATE films SET ready=1 WHERE id=?`, id); throw new UserError(id < 0 ? 'Serie non trovata.' : 'Film non trovato.'); }
  const people = (x) => { const c = credits(id, x); return { by: c.by.slice(0, 2), cast: c.cast.slice(0, 2).map((y) => y.name) }; };
  const base = stub(d);
  let who = people(d);
  if (![base.title, ...who.by, ...who.cast].every(latin)) {
    const en = await read('en-US').catch(() => null);
    if (en) { who = people(en); if (!latin(base.title)) base.title = stub(en).title || base.title; }
  }
  const f = {
    ...base, runtime: lasts(id, d), director: who.by.join(' e ') || null,
    actor1: who.cast[0] || null, actor2: who.cast[1] || null,
    seasons: d.number_of_seasons || null, episodes: d.number_of_episodes || null, over: ended(id, d), ready: 1,
  };
  delete f.pop;
  await app.run(`INSERT INTO films(id,${FIELDS.join(',')},ready) VALUES(?,${FIELDS.map(() => '?').join(',')},1)
    ON CONFLICT(id) DO UPDATE SET ${FIELDS.map((c) => `${c}=excluded.${c}`).join(',')},ready=1`, f.id, ...FIELDS.map((c) => f[c]));
  return f;
}

/**
 * Da quello che la persona ha scritto (titolo, link, 'id:123') ai film possibili.
 * @returns {Promise<{id?:number, options?:object[]}>}
 */
export async function resolveFilm(app, text) {
  text = String(text || '').trim();
  if (!text) throw new UserError('Scrivi un titolo.');
  let m = text.match(/^id:(-?\d+)$/);
  if (m) return { id: +m[1] };
  const link = await readLink(text);
  if (link?.tmdb) return { id: link.tmdb };
  if (link?.imdb) {
    const d = await tmdb(app, `/find/${link.imdb}`, { external_source: 'imdb_id' });
    if (d?.movie_results?.[0]) return { id: d.movie_results[0].id };
    if (d?.tv_results?.[0]) return { id: -d.tv_results[0].id };
    throw new UserError('Questo link non porta a un film o a una serie.');
  }
  if (link?.slug) {
    let options = [];
    for (const { q, year } of slugQueries(link.slug)) {
      const list = await searchFilms(app, q, { year, language: 'en-US' });
      const b = pickBest(list, q, year);
      if (b?.exact) return { id: b.film.id };
      if (!options.length) options = list;
    }
    if (!options.length) throw new UserError('Non trovo il film di questo link. Scrivimi il titolo.');
    return { options: options.slice(0, 5) };
  }
  let q = link?.text || text, year, kind;
  if ((m = q.match(/^(.+?)\s*\((\d{4})(?:,\s*(serie tv|anime))?\)$/i))) { q = m[1]; year = +m[2]; kind = m[3]?.toLowerCase(); }
  const list = await searchAll(app, q, { year, kind });
  if (!list.length) throw new UserError(`Non trovo niente con il titolo "${q}".`);
  const same = list.filter((f) => norm(f.title) === norm(q) || norm(f.original) === norm(q));
  if (list.length === 1 || (year && same.length === 1)) return { id: (same[0] || list[0]).id };
  return { options: list.slice(0, 6) };
}

/** Chi vuole vedere ciascun titolo, in ordine alfabetico: id del film -> nomi. */
export async function wishers(app, ids) {
  if (!ids.length) return new Map();
  const rows = await app.all(`SELECT w.film_id id, p.name FROM wishes w JOIN people p ON p.id=w.person_id WHERE w.film_id IN (SELECT value FROM json_each(?))`, JSON.stringify(ids));
  const by = new Map();
  for (const r of rows.sort((a, b) => a.name.localeCompare(b.name, 'it'))) by.set(r.id, [...(by.get(r.id) || []), r.name]);
  return by;
}
/** "Interessa a Anna, Marco": nei messaggi dei bot, che hanno un limite di lunghezza, oltre otto nomi si riassume. */
export function whoLine(names, e = (x) => x, max = 8) {
  if (!names.length) return 'Non interessa ancora a nessuno';
  const rest = names.length - max;
  return `Interessa a ${names.slice(0, max).map((x) => e(cut(x, 32))).join(', ')}${rest > 0 ? ` e ${rest === 1 ? 'un\'altra persona' : `altre ${rest} persone`}` : ''}`;
}

export async function setWish(app, person, filmId, on) {
  const film = await getFilm(app, filmId);
  const has = await app.one(`SELECT 1 x FROM wishes WHERE film_id=? AND person_id=?`, filmId, person.id);
  const want = on ?? !has;
  if (want && !has) await app.run(`INSERT OR IGNORE INTO wishes(film_id,person_id) VALUES(?,?)`, filmId, person.id);
  if (!want && has) await app.run(`DELETE FROM wishes WHERE film_id=? AND person_id=?`, filmId, person.id);
  const names = (await wishers(app, [filmId])).get(filmId) || [];
  return { film, on: want, n: names.length, names };
}

/** Chi ha messo qualcosa nel catalogo, con quanti titoli del tipo scelto: dal più attivo. */
export async function wishPeople(app, kind = '') {
  const rows = await app.all(`SELECT p.id, p.name, SUM(?1='' OR f.kind=?1) n, (SELECT group_concat(DISTINCT platform) FROM accounts WHERE person_id=p.id) via
    FROM wishes w JOIN people p ON p.id=w.person_id JOIN films f ON f.id=w.film_id GROUP BY p.id`, kind);
  const twice = new Set(rows.map((r) => norm(r.name)).filter((x, i, l) => l.indexOf(x) !== i));
  // Due persone con lo stesso nome si distinguono dalla piattaforma
  return rows.sort((a, b) => b.n - a.n || a.name.localeCompare(b.name, 'it'))
    .map((r) => ({ id: r.id, n: r.n, name: twice.has(norm(r.name)) && { dc: 1, tg: 1 }[r.via] ? `${r.name} (${r.via === 'dc' ? 'Discord' : 'Telegram'})` : r.name }));
}

/** Persone cercate per nome: basta l'inizio di una parola, da tre lettere in su. */
export function findPeople(people, q) {
  const k = norm(q);
  return k.length < 3 ? [] : people.filter((p) => ` ${norm(p.name)}`.includes(` ${k}`));
}

/** Catalogo condiviso: ogni film una volta, dal più richiesto. Con `who` solo i titoli di quelle persone (`all`: quelli che vogliono tutte). `also`: persone trovate con la ricerca, i loro titoli si aggiungono dopo quelli che corrispondono. */
export async function catalog(app, { q = '', page = 0, size = 10, person = 0, mine = false, kind = '', who = [], all = false, also = [] } = {}) {
  const like = `%${q.replace(/[%_\\]/g, '\\$&')}%`;
  const hit = `(f.title LIKE ?2 ESCAPE '\\' OR f.original LIKE ?2 ESCAPE '\\' OR f.director LIKE ?2 ESCAPE '\\' OR f.actor1 LIKE ?2 ESCAPE '\\' OR f.actor2 LIKE ?2 ESCAPE '\\')`;
  const rows = await app.all(`SELECT f.*, COUNT(*) n, MAX(COALESCE(${hit},0)) hit, MAX(w.person_id=?1) mine, SUM(w.person_id IN (SELECT value FROM json_each(?6))) k, COUNT(*) OVER() total
    FROM wishes w JOIN films f ON f.id=w.film_id
    WHERE (${hit} OR f.id IN (SELECT film_id FROM wishes WHERE person_id IN (SELECT value FROM json_each(?8)))) AND (?5='' OR f.kind=?5)
    GROUP BY f.id HAVING k>=?7 ${mine ? 'AND mine=1' : ''} ORDER BY k DESC, hit DESC, n DESC, f.title LIMIT ?3 OFFSET ?4`, person, like, size, page * size, kind, JSON.stringify(who), all ? who.length : Math.min(1, who.length), JSON.stringify(also));
  const names = await wishers(app, rows.map((f) => f.id));
  return { rows: rows.map((f) => ({ ...f, names: names.get(f.id) || [] })), total: rows[0]?.total || 0 };
}

/** Nome completo, per scegliere senza confondere un film con una serie: "Fargo (2014, serie TV)" */
export const filmName = (f) => { const x = [f.year, KIND_NAME[f.kind]].filter(Boolean).join(', '); return f.title + (x ? ` (${x})` : ''); };
/** Nome della serata: per le serie l'anno non serve, ci sono già gli episodi. */
export const partyName = (f) => (isShow(f) ? f.title : filmName(f));
export function filmFacts(f) {
  const attori = [f.actor1, f.actor2].filter(Boolean).join(', ');
  if (!isShow(f)) return { durata: f.runtime ? `${f.runtime} min` : 'durata n.d.', regia: f.director || 'n.d.', attori: attori || 'n.d.' };
  const n = [f.seasons && plural(f.seasons, 'stagione', 'stagioni'), f.episodes && plural(f.episodes, 'episodio', 'episodi') + (f.runtime ? ` da ${f.runtime} min` : '')].filter(Boolean).join(', ');
  return { durata: `${f.kind === 'anime' ? 'Anime' : 'Serie TV'}${n ? ': ' + n : ''}`, regia: f.director, attori: attori || null };
}
/** Una frase con i dettagli; e = testo sicuro per la piattaforma. */
export function factLine(f, e = (x) => x) {
  const x = filmFacts(f);
  return isShow(f) ? [x.durata, x.regia && `di ${e(x.regia)}`, x.attori && `con ${e(x.attori)}`].filter(Boolean).join(', ') : `${x.durata}, regia di ${e(x.regia)}, con ${e(x.attori)}`;
}
/** Le righe della scheda annunciata nei gruppi. */
export function factRows(f, e, film = '🎬') {
  const x = filmFacts(f);
  return isShow(f) ? [`📺 ${x.durata}`, x.regia && `✍️ Di ${e(x.regia)}`, x.attori && `🎭 ${e(x.attori)}`].filter(Boolean) : [`⏱ ${x.durata}`, `${film} Regia: ${e(x.regia)}`, `🎭 ${e(x.attori)}`];
}

// ---- Importazione facoltativa dell'archivio Letterboxd (vedi public/watchlist.js: qui arrivano solo titolo e anno) ----

export async function queueImport(app, person, items) {
  const clean = (Array.isArray(items) ? items : []).slice(0, 5000)
    .map((i) => ({ t: String(i.title || '').slice(0, 200).trim(), y: +i.year || 0 })).filter((i) => i.t);
  await app.run(`DELETE FROM imports WHERE person_id=? AND failed=1`, person.id);
  await app.run(`INSERT INTO imports(person_id,title,year) SELECT ?, value->>'t', value->>'y' FROM json_each(?) WHERE true
    ON CONFLICT DO UPDATE SET failed=0`, person.id, JSON.stringify(clean));
  return clean.length;
}

/** Un piccolo lotto alla volta, per restare nei limiti del piano gratuito. */
export async function importStep(app, personId = null, size = 10) {
  const todo = await app.all(`SELECT * FROM imports WHERE failed=0 AND (?1 IS NULL OR person_id=?1) LIMIT ?2`, personId, size);
  if (todo.length) {
    const res = await Promise.allSettled(todo.map(async (i) => {
      let b = pickBest(await searchFilms(app, i.title, { year: i.year || undefined, language: 'en-US' }), i.title, i.year);
      if (!b && i.year) b = pickBest(await searchFilms(app, i.title, { language: 'en-US' }), i.title, i.year);
      return b?.film || null;
    }));
    const ok = [], failed = [];
    res.forEach((r, k) => {
      if (r.status !== 'fulfilled') return; // rete: riproverà
      if (r.value) ok.push({ imp: todo[k].id, p: todo[k].person_id, ...r.value }); else failed.push(todo[k].id);
    });
    if (!ok.length && !failed.length) throw new UserError("L'archivio dei film non risponde. L'importazione riprenderà da sola.");
    const js = JSON.stringify(ok);
    await app.env.DB.batch([
      app.q(`INSERT OR IGNORE INTO films(id,title,original,year,poster) SELECT value->>'id',value->>'title',value->>'original',value->>'year',value->>'poster' FROM json_each(?)`, js),
      app.q(`INSERT OR IGNORE INTO wishes(film_id,person_id) SELECT value->>'id',value->>'p' FROM json_each(?)`, js),
      app.q(`DELETE FROM imports WHERE id IN (SELECT value->>'imp' FROM json_each(?))`, js),
      app.q(`UPDATE imports SET failed=1 WHERE id IN (SELECT value FROM json_each(?))`, JSON.stringify(failed)),
    ]);
  }
  return app.one(`SELECT (SELECT COUNT(*) FROM imports WHERE failed=0 AND person_id=?1) pending,
    (SELECT json_group_array(title) FROM imports WHERE failed=1 AND person_id=?1) failed`, personId ?? 0);
}

export async function fillDetails(app, size = 5) {
  const rows = await app.all(`SELECT id FROM films WHERE ready=0 ORDER BY (SELECT COUNT(*) FROM wishes WHERE film_id=films.id) DESC LIMIT ?`, size);
  const done = await Promise.allSettled(rows.map((r) => getFilm(app, r.id)));
  return done.filter((r) => r.status === 'fulfilled').length;
}
