// Proposte scritte a mano nel forum Discord -> sito (e Telegram).
import { UserError, cut, norm } from './util.js';
import { TBD, findWhen, parseWhen } from './time.js';
import { logError, peopleFor, personFor, setCfg } from './db.js';
import { exactFilm, exactShow, filmName, getFilm, isShow } from './films.js';
import { both, createEvent, dcCard, isIdea, loadParty, moveParty, refreshCards, sendTgWithWishers, startTime, wishers } from './parties.js';
import { dc, dcAlerts, hasDc } from './net.js';

/** Solo cose da guardare insieme: i post di manga, "altro" o senza etichetta restano nel forum. */
const WATCH = ['film', 'serie tv', 'anime'];
const EPOCH = 1420070400000n;
const createdAt = (id) => Number(((BigInt(id) >> 22n) + EPOCH) / 1000n);
/** Testo leggibile: senza menzioni, emoji personalizzate, link e formattazione. */
const plain = (s) => String(s || '').replace(/<[@#a:][^>]*>/g, ' ').replace(/https?:\/\/\S+/g, ' ').replace(/[*_~`|>#]+/g, ' ').replace(/\s+/g, ' ').trim();
const starter = (app, id) => dc(app, 'GET', `/channels/${id}/messages/${id}`);

/**
 * Cerca nel forum i post nuovi e li porta sul sito. Pochi alla volta, per i limiti del piano gratuito.
 * @returns {Promise<number>} quanti post nuovi sono stati esaminati
 */
export async function syncPosts(app, limit = 3) {
  if (!hasDc(app) || !app.cfg.dc_forum) return 0;
  const note = (x) => setCfg(app, { dc_sync: JSON.stringify({ at: app.now, ...x }) });
  try {
    // I post già presenti all'attivazione entrano nel sito senza messaggi, per non riempire il forum.
    if (!app.cfg.dc_since) await setCfg(app, { dc_since: String(app.now) });
    const { threads = [] } = await dc(app, 'GET', `/guilds/${app.cfg.dc_guild}/threads/active`);
    const known = new Set((await app.all(`SELECT id FROM posts UNION SELECT dc_chan FROM parties WHERE dc_chan IS NOT NULL`)).map((r) => r.id));
    let fresh = threads.filter((t) => t.parent_id === app.cfg.dc_channel && t.id !== app.cfg.dc_board && t.owner_id !== app.cfg.dc_app && !(t.flags & 2) && !known.has(t.id))
      .sort((a, b) => (BigInt(a.id) < BigInt(b.id) ? -1 : 1));
    if (fresh.length) {
      const forum = await dc(app, 'GET', `/channels/${app.cfg.dc_channel}`);
      const tags = new Map((forum.available_tags || []).map((t) => [t.id, norm(t.name)]));
      const kindOf = (t) => WATCH.find((k) => (t.applied_tags || []).some((x) => tags.get(x) === k));
      // Chi non ha l'etichetta giusta non viene segnato come visto: se la si corregge dopo, entra.
      fresh = fresh.filter(kindOf).slice(0, limit);
      for (const t of fresh) await addPost(app, t, kindOf(t));
    }
    if (JSON.parse(app.cfg.dc_sync || '{}').error || fresh.length || !app.cfg.dc_sync) await note({ found: fresh.length });
    return fresh.length;
  } catch (e) {
    await note({ error: String(e.message).slice(0, 200) });
    throw e;
  }
}

/** Giorno e ora scritti nel titolo o nel testo, riferiti al momento in cui il post è stato scritto. */
function readWhen(app, title, text, at) {
  const a = findWhen(title, at, app.tz), b = findWhen(text, at, app.tz);
  return { date: a.date || b.date, time: a.time || b.time };
}

const said = (w) => `${w.date || ''} ${w.time || ''}`.trim();

async function addPost(app, t, kind) {
  // Si prenota prima il post: se due controlli si sovrappongono, uno solo lo aggiunge.
  if (!(await app.one(`INSERT INTO posts(id,checked) VALUES(?,?) ON CONFLICT DO NOTHING RETURNING id`, t.id, app.now))) return;
  let msg;
  try { msg = await starter(app, t.id); } catch (e) {
    if (/unknown message/i.test(e.message)) return; // il primo messaggio è stato cancellato
    await app.run(`DELETE FROM posts WHERE id=?`, t.id);
    throw e;
  }
  const at = createdAt(t.id), silent = at < +app.cfg.dc_since, text = plain(msg.content), name = plain(t.name) || 'Proposta';
  const { date, time } = readWhen(app, name, text, at);
  await app.run(`UPDATE posts SET said=? WHERE id=?`, said({ date, time }), t.id);
  let starts = 0;
  if (date) try { starts = startTime(app, date, time || TBD); } catch { return; } // data già passata: non serve più

  const bare = parseWhen(name, at, app.tz).rest || name;
  const filmId = await (kind === 'film' ? exactFilm : exactShow)(app, bare).catch(() => null);
  const film = filmId ? await getFilm(app, filmId).catch(() => null) : null;
  const u = msg.author, title = film && !isShow(film) ? filmName(film) : cut(bare, 120); // per le serie resta il titolo scritto, che spesso dice l'episodio
  const known = await app.one(`SELECT name FROM accounts WHERE platform='dc' AND pid=?`, u.id);
  const host = await personFor(app, 'dc', u.id, known?.name || u.global_name || u.username);

  const row = await app.one(`INSERT INTO parties(film_id,title,starts,note,host,status,created,changed,r_30,tbd,kind,dc_chan) VALUES(?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT DO NOTHING RETURNING id`,
    film?.id ?? null, title, starts, cut(text, 200) || null, host.id, date ? 'on' : 'idea', app.now, app.now, starts - app.now < 2400 ? 1 : 0, time && date ? 0 : 1, kind, t.id);
  const id = row?.id ?? (await app.one(`SELECT id FROM parties WHERE status='on' AND title=? AND starts=?`, title, starts)).id;
  await app.run(`UPDATE posts SET party_id=? WHERE id=?`, id, t.id);
  if (!row) return; // la stessa serata esisteva già
  await app.run(`INSERT INTO rsvps(party_id,person_id,answer) VALUES(?,?,'yes')`, id, host.id);

  const p = await loadParty(app, id);
  const event = date && time ? await createEvent(app, p) : null;
  let sent = {};
  if (!silent) {
    const wish = await wishers(app, p);
    sent = await both(app, 'proposta dal forum', {
      onDc: dcAlerts(app) && (() => dc(app, 'POST', `/channels/${t.id}/messages`, { ...dcCard(app, p), allowed_mentions: { parse: [], users: wish.users },
        content: (date ? 'Aggiunta al calendario del sito.' : "Aggiunta alle proposte del sito. Quando decidi il giorno usa /sposta, scrivilo nel primo messaggio, oppure fallo votare dal sito.") + wish.dc })),
      onTg: () => sendTgWithWishers(app, p, wish),
    });
  }
  await app.run(`UPDATE parties SET dc_msg=?, tg_msg=?, tg_photo=?, dc_event=? WHERE id=?`, sent.dc?.id ?? null, sent.tg?.id ?? null, sent.tg?.withPhoto ?? 0, event?.id ?? null, id);
}

/** Reazioni che valgono "Mi interessa": cuori, spunte, pollici in su e simili. */
const GOOD = new Set([...'❤🧡💛💚🩵💙💜🖤🤍🤎🩷♥💖💗💓💞💕😍🥰🤩✅☑✔👍🙌👏🙋✋🔥💯⭐🌟🍿🎬']);
const isGood = (e) => !e.id && GOOD.has([...String(e.name || '')][0]);

/** Chi mette o toglie una reazione cambia il proprio interesse; le risposte date con i pulsanti hanno la precedenza. */
async function readReactions(app, p, chan, msgId, msg) {
  const users = new Map();
  for (const x of (msg.reactions || []).filter((y) => isGood(y.emoji)).sort((a, b) => b.count - a.count).slice(0, 3)) {
    const list = await dc(app, 'GET', `/channels/${chan}/messages/${msgId}/reactions/${encodeURIComponent(x.emoji.name)}?limit=100`);
    for (const u of list) if (!u.bot) users.set(u.id, { pid: u.id, name: cut(u.global_name || u.username, 60) });
  }
  const ids = JSON.stringify(await peopleFor(app, [...users.values()]));
  const [a, b] = await app.env.DB.batch([
    app.q(`DELETE FROM rsvps WHERE party_id=? AND src='react' AND person_id NOT IN (SELECT value FROM json_each(?))`, p.id, ids),
    app.q(`INSERT OR IGNORE INTO rsvps(party_id,person_id,answer,src) SELECT ?, value, 'yes', 'react' FROM json_each(?)`, p.id, ids),
  ]);
  if (a.meta.changes || b.meta.changes) await refreshCards(app, await loadParty(app, p.id));
}

/**
 * Rilegge su Discord due serate alla volta: le reazioni e, nei post scritti a mano, giorno e ora corretti dall'autore.
 * Del testo conta solo ciò che cambia, così gli spostamenti fatti dal sito non vengono annullati.
 */
export async function recheck(app) {
  if (!hasDc(app)) return;
  const list = await app.all(`SELECT p.id, p.dc_chan, p.dc_msg, o.id post, o.said FROM parties p LEFT JOIN posts o ON o.party_id=p.id
    WHERE (p.status='idea' OR (p.status='on' AND p.starts > ?)) AND (o.id IS NOT NULL OR (p.dc_chan IS NOT NULL AND p.dc_msg IS NOT NULL)) AND p.checked < ? ORDER BY p.checked LIMIT 2`, app.now, app.now - 540);
  for (const r of list) {
    await app.run(`UPDATE parties SET checked=? WHERE id=?`, app.now, r.id);
    const chan = r.post || r.dc_chan, id = r.post || r.dc_msg;
    let msg;
    try { msg = await dc(app, 'GET', `/channels/${chan}/messages/${id}`); } catch (e) {
      // Post cancellato: una proposta senza data sparisce, una serata già fissata resta.
      if (!/unknown (message|channel)/i.test(e.message)) await logError(app, 'lettura da Discord', e);
      else if (r.post) await app.run(`UPDATE parties SET status='off', poll_end=NULL WHERE id=? AND status='idea'`, r.id);
      continue;
    }
    if (r.post) await readEdit(app, r, msg);
    await readReactions(app, r, chan, id, msg);
  }
}

async function readEdit(app, r, msg) {
  if (!msg.edited_timestamp) return;
  const w = readWhen(app, '', plain(msg.content), Date.parse(msg.edited_timestamp) / 1000), old = (r.said || '').split(' ');
  if ((!w.date && !w.time) || said(w) === r.said) return;
  await app.run(`UPDATE posts SET said=? WHERE id=?`, said(w), r.post);
  const idea = isIdea(await loadParty(app, r.id));
  if (idea && !w.date) return;
  const change = { date: idea || !old.includes(w.date) ? w.date : null, time: w.time && !old.includes(w.time) ? w.time : idea ? w.time || TBD : null };
  if (!change.date && !change.time) return;
  try { await moveParty(app, r.id, change, { id: 0, admin: 1 }); } catch (e) { if (!(e instanceof UserError)) throw e; }
}
