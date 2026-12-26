// Votazione della data (facoltativa): ognuno sceglie tutti i giorni in cui può, vince il più votato.
import { UserError, cut, html, md, plural } from './util.js';
import { TBD, local, parseWhen } from './time.js';
import { filmName, getFilm, showPoster } from './films.js';
import { announce, isIdea, KINDS, loadParty, mayEdit, moveParty, notify, refreshCards, startTime } from './parties.js';

const HOURS = [6, 12, 24, 48, 72, 168];

function checkOptions(app, list) {
  const seen = new Map();
  for (const o of Array.isArray(list) ? list : []) { const starts = startTime(app, o.date, o.time || TBD); seen.set(starts, { starts, tbd: (o.time || TBD) === TBD ? 1 : 0 }); }
  const options = [...seen.values()].sort((a, b) => a.starts - b.starts);
  if (options.length < 2) throw new UserError('Per una votazione servono almeno due giorni diversi.');
  if (options.length > 5) throw new UserError('Al massimo cinque giorni tra cui scegliere.');
  return options;
}
/** La votazione si chiude almeno tre ore prima del primo giorno possibile. */
function endTime(app, hours, options) {
  const latest = options[0].starts - 3 * 3600;
  if (latest < app.now + 1800) throw new UserError('Il primo giorno è troppo vicino per votare: scegline uno più avanti.');
  return Math.min(app.now + (HOURS.includes(+hours) ? +hours : 24) * 3600, latest);
}

/** Apre la votazione: per un film o un titolo nuovo, oppure per una proposta già presente (partyId). */
export async function openPoll(app, { partyId, filmId, title, kind, note, options, hours, person }) {
  const list = checkOptions(app, options), end = endTime(app, hours, list);
  let id = partyId, old = null;
  if (id) {
    old = await loadParty(app, id);
    mayEdit(old, person);
    if (!isIdea(old)) throw new UserError('Questa serata ha già una data: per cambiarla usa Sposta.');
    if (old.poll_end) throw new UserError('La votazione è già aperta.');
    await app.env.DB.batch([
      app.q(`DELETE FROM votes WHERE option_id IN (SELECT id FROM options WHERE party_id=?)`, id), app.q(`DELETE FROM options WHERE party_id=?`, id),
      app.q(`UPDATE parties SET poll_end=?, changed=? WHERE id=?`, end, app.now, id),
    ]);
  } else {
    const film = filmId ? await getFilm(app, filmId) : null, name = film ? filmName(film) : cut(String(title || '').trim(), 120);
    if (!name) throw new UserError('Scegli un film o scrivi un titolo.');
    const twin = await app.one(`SELECT id FROM parties WHERE status='idea' AND title=? AND poll_end IS NOT NULL`, name);
    if (twin) return { party: await loadParty(app, twin.id), existed: true };
    const k = film ? 'film' : KINDS.includes(kind) ? kind : 'altro', poster = ['serie tv', 'anime'].includes(k) ? await showPoster(app, name).catch(() => null) : null;
    id = (await app.one(`INSERT INTO parties(film_id,title,starts,note,host,status,created,changed,tbd,kind,poster,poll_end) VALUES(?,?,0,?,?,'idea',?,?,1,?,?,?) RETURNING id`,
      film?.id ?? null, name, cut(String(note || '').trim(), 300) || null, person.id, app.now, app.now, k, poster, end)).id;
    await app.run(`INSERT INTO rsvps(party_id,person_id,answer) VALUES(?,?,'yes')`, id, person.id);
  }
  await app.run(`INSERT INTO options(party_id,starts,tbd) SELECT ?, value->>'starts', value->>'tbd' FROM json_each(?)`, id, JSON.stringify(list));
  const party = await loadParty(app, id);
  if (old && (old.dc_msg || old.tg_msg)) {
    await refreshCards(app, party);
    await notify(app, party, 'votazione', `Votate la data di **${md(party.title)}** sulla scheda qui sopra.`, `🗳 Votate la data di <b>${html(party.title)}</b> sulla scheda qui sopra.`, true);
    return { party, sent: true };
  }
  const res = await announce(app, party, { thread: old?.dc_chan || null });
  return { party, sent: res.sent };
}

export async function vote(app, optionId, person) {
  const o = await app.one(`SELECT o.party_id, p.poll_end, p.status FROM options o JOIN parties p ON p.id=o.party_id WHERE o.id=?`, optionId);
  if (!o || o.status !== 'idea' || !o.poll_end || o.poll_end <= app.now) throw new UserError('Questa votazione è chiusa.');
  const had = await app.run(`DELETE FROM votes WHERE option_id=? AND person_id=?`, optionId, person.id);
  const on = !had.meta.changes;
  if (on) {
    await app.run(`INSERT OR IGNORE INTO votes VALUES(?,?)`, optionId, person.id);
    await app.run(`INSERT OR IGNORE INTO rsvps(party_id,person_id,answer) VALUES(?,?,'yes')`, o.party_id, person.id);
  }
  return { on, party: await loadParty(app, o.party_id) };
}

/** Chiude la votazione. A parità di voti vince il giorno più vicino. */
export async function closePoll(app, id, person) {
  const p = await loadParty(app, id);
  if (person) mayEdit(p, person);
  if (!isIdea(p) || !p.poll_end) throw new UserError('Non c\'è una votazione aperta.');
  if (!(await app.one(`UPDATE parties SET poll_end=NULL WHERE id=? AND poll_end IS NOT NULL RETURNING id`, id))) return p;
  const win = p.options.filter((o) => o.starts > app.now + 600).sort((a, b) => b.n - a.n || a.starts - b.starts)[0];
  if (!win?.n) {
    const q = await loadParty(app, id);
    await refreshCards(app, q);
    await notify(app, q, 'votazione chiusa', `Nessuno ha votato la data di **${md(p.title)}**: resta tra le proposte.`, `🗳 Nessuno ha votato la data di <b>${html(p.title)}</b>: resta tra le proposte.`);
    return q;
  }
  const l = local(win.starts, app.tz);
  return moveParty(app, id, { date: l.date, time: win.tbd ? TBD : l.time }, { id: p.host, admin: 1 }, `Votazione chiusa, ${plural(win.n, 'voto', 'voti')}`);
}

export async function tickPolls(app) {
  for (const r of await app.all(`SELECT id FROM parties WHERE status='idea' AND poll_end <= ? ORDER BY poll_end LIMIT 2`, app.now)) await closePoll(app, r.id);
}

/**
 * "Alien venerdì 21:30, sabato 21:00, domenica 18:00" -> titolo e giorni.
 * Le virgole nel titolo ("Il buono, il brutto, il cattivo") restano al loro posto.
 */
export function parseOptions(app, text) {
  const parts = text.split(/[,;]/).map((x) => x.trim()).filter(Boolean), options = [];
  while (parts.length) {
    const w = parseWhen(parts.at(-1), app.now, app.tz);
    if (!w.date) break;
    options.unshift({ date: w.date, time: w.time || TBD });
    parts.pop();
    if (w.rest) { parts.push(w.rest); break; }
  }
  return { title: parts.join(', '), options };
}
