// Serie a puntate: finita una serata (o saltata), nasce la prossima con l'episodio giusto.
import { addDays, local, toUnix } from './time.js';
import { announce, loadParty } from './parties.js';

/**
 * @param {{same?:boolean}} o same: stesso episodio, perché la serata è stata saltata
 * @returns la nuova serata, o null se la serie è finita
 */
export async function nextOccurrence(app, p, { same } = {}) {
  const step = p.ep_n || 1, ep = p.ep ? (same ? p.ep : p.ep + step) : null;
  if (p.ep_last && ep > p.ep_last) return null;
  const n = ep ? (p.ep_last ? Math.min(step, p.ep_last - ep + 1) : step) : null;
  // Si riparte dall'orario fisso della serie, anche se questa volta era stata spostata.
  const slot = local(p.rep_at || p.starts, app.tz);
  let date = slot.date, starts;
  do { date = addDays(date, p.rep_days); starts = toUnix(date, slot.time, app.tz); } while (starts <= Math.max(app.now, p.rep_at || p.starts));
  const row = await app.one(`INSERT INTO parties(film_id,title,starts,note,host,created,changed,tbd,kind,poster,rep_days,rep_at,ep,ep_n,ep_last) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT DO NOTHING RETURNING id`,
    p.film_id, p.base, starts, p.note, p.host, app.now, app.now, p.tbd, p.kind, p.poster, p.rep_days, starts, ep, n, p.ep_last);
  if (!row) return null;
  await app.run(`INSERT INTO rsvps(party_id,person_id,answer) SELECT ?, person_id, answer FROM rsvps WHERE party_id=? AND answer<>'no'`, row.id, p.id);
  const next = await loadParty(app, row.id);
  await announce(app, next, { next: true, thread: app.cfg.dc_forum && p.dc_chan !== app.cfg.dc_channel ? p.dc_chan : null });
  return next;
}
