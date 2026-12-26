import { UserError, norm } from './util.js';
import { readLink, slugQueries } from './letterboxd.js';

async function tmdb(app, path, params = {}, timeout = 8000) {
  const key = app.env.TMDB_TOKEN?.trim();
  if (!key) throw new UserError('Manca il token di TMDB: va inserito nelle impostazioni.');
  const u = new URL('https://api.themoviedb.org/3' + path);
  const headers = { accept: 'application/json' };
  if (/^[0-9a-f]{32}$/i.test(key)) u.searchParams.set('api_key', key); else headers.authorization = `Bearer ${key}`;
  for (const [k, v] of Object.entries({ language: 'it-IT', ...params })) if (v != null) u.searchParams.set(k, v);
  let r;
  try { r = await fetch(u, { headers, signal: AbortSignal.timeout(timeout) }); } catch { throw new UserError("L'archivio dei film non risponde. Riprova tra poco."); }
  if (r.status === 404) return null;
  if (r.status === 401) throw new UserError('Il token di TMDB non è valido.');
  if (!r.ok) throw new UserError("L'archivio dei film non risponde. Riprova tra poco.");
  return r.json();
}
export const tmdbCheck = (app) => tmdb(app, '/configuration');

const stub = (m) => ({
  id: m.id, title: m.title, original: m.original_title, year: +(m.release_date || '').slice(0, 4) || null,
  poster: m.poster_path || null, pop: m.popularity || 0,
});

export async function searchFilms(app, q, { year, language, timeout } = {}) {
  const d = await tmdb(app, '/search/movie', { query: q, include_adult: 'false', year, language }, timeout);
  return (d?.results || []).map(stub);
}
export async function popularFilms(app, page = 1) {
  const d = await tmdb(app, '/discover/movie', { sort_by: 'vote_count.desc', include_adult: 'false', page });
  return (d?.results || []).map(stub);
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
export async function showPoster(app, title) {
  const list = titles(title);
  for (const [q, language] of [...list.map((t) => [t, 'en-US']), [list.at(-1), 'it-IT']]) {
    const d = await tmdb(app, '/search/tv', { query: q, include_adult: 'false', language });
    const hit = (d?.results || []).find((x) => norm(x.name) === norm(q) || norm(x.original_name) === norm(q));
    if (hit?.poster_path) return hit.poster_path;
  }
  return null;
}

/** Scheda completa: titolo, anno, durata, regista, due attori. Salvata una volta sola. */
export async function getFilm(app, id) {
  const row = await app.one(`SELECT * FROM films WHERE id=?`, id);
  if (row?.ready) return row;
  const d = await tmdb(app, `/movie/${id}`, { append_to_response: 'credits' });
  if (!d) { if (row) await app.run(`UPDATE films SET ready=1 WHERE id=?`, id); throw new UserError('Film non trovato.'); }
  const directors = (d.credits?.crew || []).filter((c) => c.job === 'Director').map((c) => c.name);
  const cast = [...(d.credits?.cast || [])].sort((a, b) => a.order - b.order);
  const f = {
    ...stub(d), runtime: d.runtime || null, director: directors.slice(0, 2).join(' e ') || null,
    actor1: cast[0]?.name || null, actor2: cast[1]?.name || null, ready: 1,
  };
  delete f.pop;
  await app.run(`INSERT INTO films(id,title,original,year,runtime,director,actor1,actor2,poster,ready) VALUES(?,?,?,?,?,?,?,?,?,1)
    ON CONFLICT(id) DO UPDATE SET title=excluded.title,original=excluded.original,year=excluded.year,runtime=excluded.runtime,director=excluded.director,actor1=excluded.actor1,actor2=excluded.actor2,poster=excluded.poster,ready=1`,
    f.id, f.title, f.original, f.year, f.runtime, f.director, f.actor1, f.actor2, f.poster);
  return f;
}

/**
 * Da quello che la persona ha scritto (titolo, link, 'id:123') ai film possibili.
 * @returns {Promise<{id?:number, options?:object[]}>}
 */
export async function resolveFilm(app, text) {
  text = String(text || '').trim();
  if (!text) throw new UserError('Scrivi il titolo di un film.');
  let m = text.match(/^id:(\d+)$/);
  if (m) return { id: +m[1] };
  const link = await readLink(text);
  if (link?.tmdb) return { id: link.tmdb };
  if (link?.imdb) {
    const d = await tmdb(app, `/find/${link.imdb}`, { external_source: 'imdb_id' });
    if (d?.movie_results?.[0]) return { id: d.movie_results[0].id };
    throw new UserError('Questo link non porta a un film.');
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
  let q = link?.text || text, year;
  if ((m = q.match(/^(.+?)\s*\((\d{4})\)$/))) { q = m[1]; year = +m[2]; }
  const list = await searchFilms(app, q, { year });
  if (!list.length) throw new UserError(`Non trovo nessun film con il titolo "${q}".`);
  const same = list.filter((f) => norm(f.title) === norm(q) || norm(f.original) === norm(q));
  if (list.length === 1 || (year && same.length === 1)) return { id: (same[0] || list[0]).id };
  return { options: list.slice(0, 6) };
}

export async function setWish(app, person, filmId, on) {
  const film = await getFilm(app, filmId);
  const has = await app.one(`SELECT 1 x FROM wishes WHERE film_id=? AND person_id=?`, filmId, person.id);
  const want = on ?? !has;
  if (want && !has) await app.run(`INSERT OR IGNORE INTO wishes(film_id,person_id) VALUES(?,?)`, filmId, person.id);
  if (!want && has) await app.run(`DELETE FROM wishes WHERE film_id=? AND person_id=?`, filmId, person.id);
  const { n } = await app.one(`SELECT COUNT(*) n FROM wishes WHERE film_id=?`, filmId);
  return { film, on: want, n };
}

/** Catalogo condiviso: ogni film una volta, dal più richiesto. */
export async function catalog(app, { q = '', page = 0, size = 10, person = 0, mine = false } = {}) {
  const like = `%${q.replace(/[%_\\]/g, '\\$&')}%`;
  const rows = await app.all(`SELECT f.*, COUNT(*) n, MAX(w.person_id=?1) mine, COUNT(*) OVER() total
    FROM wishes w JOIN films f ON f.id=w.film_id
    WHERE (f.title LIKE ?2 ESCAPE '\\' OR f.original LIKE ?2 ESCAPE '\\' OR f.director LIKE ?2 ESCAPE '\\' OR f.actor1 LIKE ?2 ESCAPE '\\' OR f.actor2 LIKE ?2 ESCAPE '\\')
    GROUP BY f.id ${mine ? 'HAVING mine=1' : ''} ORDER BY n DESC, f.title LIMIT ?3 OFFSET ?4`, person, like, size, page * size);
  return { rows, total: rows[0]?.total || 0 };
}

export const filmName = (f) => f.title + (f.year ? ` (${f.year})` : '');
export function filmFacts(f) {
  return {
    durata: f.runtime ? `${f.runtime} min` : 'durata n.d.',
    regia: f.director || 'n.d.',
    attori: [f.actor1, f.actor2].filter(Boolean).join(', ') || 'n.d.',
  };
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
