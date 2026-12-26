import { UserError, norm } from './util.js';

const UA = 'WatchPartyBot/1.0 (gruppo di amici; legge una volta al giorno il feed RSS)';

export function cleanNick(s) {
  const m = String(s || '').trim().match(/^(?:https?:\/\/)?(?:www\.)?(?:letterboxd\.com\/)?@?([A-Za-z0-9_]{2,30})\/?$/);
  if (!m) throw new UserError('Scrivi solo il nickname, per esempio: /letterboxd mariorossi');
  return m[1].toLowerCase();
}

/** Voci di diario dal feed: [{ film: idTMDB, day: 'YYYY-MM-DD' }] */
export function parseRss(xml) {
  const out = [];
  for (const it of xml.split('<item>').slice(1)) {
    const film = it.match(/<tmdb:movieId>(\d+)</)?.[1];
    const day = it.match(/<letterboxd:watchedDate>([\d-]{10})</)?.[1];
    if (film && day) out.push({ film: +film, day });
  }
  return out;
}

async function fetchFeed(nick) {
  const r = await fetch(`https://letterboxd.com/${nick}/rss/`, { headers: { 'user-agent': UA }, signal: AbortSignal.timeout(12000) });
  if (r.status === 404) throw new UserError(`Su Letterboxd non esiste nessun profilo "${nick}". Controlla di averlo scritto bene.`);
  if (!r.ok) throw new Error(`Letterboxd ha risposto ${r.status}`);
  return parseRss(await r.text());
}

export async function checkNick(nick) {
  try { await fetchFeed(nick); return true; } catch (e) { if (e instanceof UserError) throw e; return false; }
}

/** Toglie dai desideri i film appena segnati come visti nel diario. */
export async function syncDiary(app, person) {
  try {
    const items = await fetchFeed(person.lb);
    const known = new Set((await app.all(`SELECT film_id||'@'||day k FROM seen WHERE person_id=?`, person.id)).map((r) => r.k));
    const fresh = items.filter((i) => !known.has(`${i.film}@${i.day}`));
    const stmts = [app.q(`UPDATE people SET lb_checked=?, lb_error=NULL WHERE id=?`, app.now, person.id)];
    if (fresh.length) {
      const js = JSON.stringify(fresh);
      stmts.push(
        app.q(`DELETE FROM wishes WHERE person_id=? AND film_id IN (SELECT value->>'film' FROM json_each(?))`, person.id, js),
        app.q(`INSERT OR IGNORE INTO seen(person_id,film_id,day) SELECT ?, value->>'film', value->>'day' FROM json_each(?)`, person.id, js),
      );
    }
    await app.env.DB.batch(stmts);
    return fresh.length;
  } catch (e) {
    await app.run(`UPDATE people SET lb_checked=?, lb_error=? WHERE id=?`, app.now, String(e.message).slice(0, 200), person.id);
    return -1;
  }
}

export async function syncDueDiaries(app) {
  const due = await app.all(`SELECT id,lb FROM people WHERE lb IS NOT NULL AND lb_checked < ? ORDER BY lb_checked LIMIT 2`, app.now - 22 * 3600);
  for (const p of due) await syncDiary(app, p);
}

/**
 * Riconosce i link incollati senza leggere le pagine di Letterboxd: basta l'indirizzo.
 * @returns {Promise<null|{tmdb?:number,imdb?:string,slug?:string,text?:string}>}
 */
export async function readLink(text) {
  const url = text.match(/https?:\/\/\S+/)?.[0];
  if (!url) return null;
  let m;
  if ((m = url.match(/themoviedb\.org\/movie\/(\d+)/))) return { tmdb: +m[1] };
  if ((m = url.match(/themoviedb\.org\/tv\/(\d+)/))) return { tmdb: -m[1] };
  if ((m = url.match(/imdb\.com\/(?:[a-z]{2}\/)?title\/(tt\d+)/))) return { imdb: m[1] };
  if ((m = url.match(/letterboxd\.com\/(?:[\w]+\/)?film\/([\w-]+)/))) return { slug: m[1] };
  if (/^https?:\/\/boxd\.it\//.test(url)) {
    const loc = await fetch(url, { redirect: 'manual', headers: { 'user-agent': UA }, signal: AbortSignal.timeout(6000) })
      .then((r) => r.headers.get('location'), () => null);
    if ((m = loc?.match(/\/film\/([\w-]+)/))) return { slug: m[1] };
  }
  const rest = text.replace(url, ' ').trim();
  if (norm(rest)) return { text: rest };
  throw new UserError('Non riesco a capire di cosa si tratta da questo link. Scrivimi il titolo: /aggiungi titolo');
}

/** 'parasite-2019' -> [{q:'parasite 2019'},{q:'parasite',year:2019}] */
export function slugQueries(slug) {
  const words = slug.replace(/-/g, ' '), out = [{ q: words }];
  const m = slug.match(/^(.+)-(\d{4})(?:-\d)?$/);
  if (m && +m[2] >= 1880 && +m[2] <= new Date().getFullYear() + 5) out.unshift({ q: m[1].replace(/-/g, ' '), year: +m[2] });
  return out;
}
