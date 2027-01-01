// Dopo la serata: voti da 1 a 5, archivio dei visti e classifica dell'anno.
import { UserError, html, md, plural } from './util.js';
import { local, toUnix } from './time.js';
import { SELECT, both, dcPing, duration, loadParty, mentions, minutes, sendTg, shape } from './parties.js';
import { dc, dcAlerts } from './net.js';
import { isShow } from './films.js';

const num = (n) => n.toFixed(1).replace('.', ',').replace(',0', '');
const STARS = [1, 2, 3, 4, 5];

async function average(app, id) {
  return app.one(`SELECT COUNT(*) n, AVG(stars) avg FROM ratings WHERE party_id=?`, id);
}
const score = (r) => (r.n ? `Media ${num(r.avg)} su 5, ${plural(r.n, 'voto', 'voti')}.` : 'Dai un voto da 1 a 5.');
export async function rateDc(app, p) {
  return { content: `Com'era **${md(p.title)}**? ${score(await average(app, p.id))}`, allowed_mentions: { parse: [] },
    components: [{ type: 1, components: STARS.map((n) => ({ type: 2, style: 2, label: `${n} ★`, custom_id: `k:${p.id}:${n}` })) }] };
}
export async function rateTg(app, p) {
  return { text: `⭐ Com'era <b>${html(p.title)}</b>? ${score(await average(app, p.id))}`, parse_mode: 'HTML',
    reply_markup: { inline_keyboard: [STARS.map((n) => ({ text: `${n} ★`, callback_data: `k:${p.id}:${n}` }))] } };
}

/** Il voto vale anche come "visto": il titolo esce dalla lista dei desideri. Le serie solo quando sono finite. */
const finished = (p) => !isShow(p.film) || (p.ep && p.ep + (p.ep_n || 1) - 1 >= (p.ep_last || (p.film.over && p.film.episodes) || Infinity));
export async function rate(app, id, person, stars) {
  const p = await loadParty(app, id);
  if (p.status !== 'on' || p.starts > app.now) throw new UserError('Si vota dopo averlo visto.');
  if (stars === 0) await app.run(`DELETE FROM ratings WHERE party_id=? AND person_id=?`, id, person.id);
  else {
    if (!STARS.includes(stars)) throw new UserError('Il voto va da 1 a 5.');
    await app.run(`INSERT INTO ratings VALUES(?,?,?) ON CONFLICT(party_id,person_id) DO UPDATE SET stars=excluded.stars`, id, person.id, stars);
    if (p.film && finished(p)) await app.run(`DELETE FROM wishes WHERE film_id=? AND person_id=?`, p.film.id, person.id);
  }
  return p;
}

/** La mattina dopo chiede il voto, una serata alla volta. */
export async function askRatings(app) {
  const here = local(app.now, app.tz);
  if (here.hour < 10) return;
  const today = toUnix(here.date, '00:00', app.tz);
  const r = await app.one(`UPDATE parties SET r_vote=1 WHERE id=(SELECT id FROM parties WHERE status='on' AND ended=1 AND r_vote=0 AND starts < ? AND starts > ? ORDER BY starts LIMIT 1) AND r_vote=0 RETURNING id`, today, app.now - 3 * 86400);
  if (!r) return;
  const p = await loadParty(app, r.id), a = await rateDc(app, p), b = await rateTg(app, p);
  const who = p.people.some((x) => x.answer !== 'no' && x.dc) ? mentions(app, p, 'dc') : { ...dcPing(app), text: '', allow: { parse: [] } }, tgWho = mentions(app, p, 'tg').text;
  const res = await both(app, 'richiesta di voto', {
    onDc: dcAlerts(app) && (() => dc(app, 'POST', `/channels/${p.dc_chan || app.cfg.dc_channel}/messages`, { ...a, content: who.text + a.content, allowed_mentions: who.allow })),
    onTg: () => sendTg(app, 'sendMessage', { ...b, text: b.text + (tgWho ? `\n${tgWho}` : '') }),
  });
  if (!res.sent) await app.run(`UPDATE parties SET r_vote=0 WHERE id=?`, r.id);
}

/** Tutto ciò che il gruppo ha visto in un anno, con le statistiche. I nomi solo a chi è del gruppo. */
export async function archive(app, me, year) {
  const now = +local(app.now, app.tz).date.slice(0, 4);
  if (!(year >= 2020 && year <= now)) { // senza indicazioni: l'ultimo anno con serate concluse, così a gennaio la pagina non è vuota
    const { s } = await app.one(`SELECT MAX(starts) s FROM parties WHERE status='on' AND starts>0 AND starts < ?`, app.now - 4 * 3600);
    year = s ? +local(s, app.tz).date.slice(0, 4) : now;
  }
  const from = toUnix(`${year}-01-01`, '00:00', app.tz), to = Math.min(app.now, toUnix(`${year + 1}-01-01`, '00:00', app.tz) - 1);
  const list = (await app.all(`${SELECT} WHERE p.status='on' AND p.starts BETWEEN ? AND ? ORDER BY p.starts DESC LIMIT 400`, from, to)).map(shape).filter((p) => p.starts + duration(p) < app.now);
  const range = [from, to];
  const votes = await app.all(`SELECT r.party_id, r.person_id, r.stars, pe.name FROM ratings r JOIN parties p ON p.id=r.party_id JOIN people pe ON pe.id=r.person_id WHERE p.starts BETWEEN ? AND ? ORDER BY r.stars DESC, pe.name`, ...range);
  const there = await app.all(`SELECT r.party_id, r.person_id, pe.name FROM rsvps r JOIN parties p ON p.id=r.party_id JOIN people pe ON pe.id=r.person_id WHERE r.answer='yes' AND p.starts BETWEEN ? AND ?
    UNION SELECT r.party_id, r.person_id, pe.name FROM ratings r JOIN parties p ON p.id=r.party_id JOIN people pe ON pe.id=r.person_id WHERE p.starts BETWEEN ? AND ?`, ...range, ...range);
  const first = (await app.one(`SELECT MIN(starts) s FROM parties WHERE status='on' AND starts>0`)).s;
  const by = Map.groupBy(votes, (v) => v.party_id), byT = Map.groupBy(there, (v) => v.party_id), mean = (v) => v.reduce((a, x) => a + x.stars, 0) / v.length;
  const parties = list.map((p) => {
    const v = by.get(p.id) || [];
    return {
      id: p.id, film: p.film?.id || null, title: p.film && !isShow(p.film) ? p.film.title : p.title, year: p.film?.year || null, date: local(p.starts, app.tz).date, kind: p.kind, poster: p.film?.poster || p.poster, host: me ? p.hostname : null,
      avg: v.length ? Math.round(mean(v) * 10) / 10 : null, votes: v.length, mine: me ? v.find((x) => x.person_id === me.id)?.stars || 0 : 0,
      names: me ? v.map((x) => `${x.name} ${x.stars}`) : null, edit: !!me && (!!me.admin || p.host === me.id),
    };
  });

  // Le puntate della stessa serie contano insieme.
  const works = [...Map.groupBy(list, (p) => p.film?.id || p.base).values()].map((ps) => {
    const v = ps.flatMap((p) => by.get(p.id) || []);
    return { title: ps[0].film?.title || ps[0].base, avg: v.length ? mean(v) : 0, n: v.length };
  }).filter((w) => w.n);
  const solid = works.filter((w) => w.n > 1), pool = (solid.length ? solid : works).sort((a, b) => b.avg - a.avg || b.n - a.n);
  const best = pool.slice(0, 5), worst = pool.length > 5 ? pool.slice(5).slice(-3).reverse() : [];
  const tally = (rows, key = 'n') => [...Map.groupBy(rows, (r) => r.id).values()].map((r) => ({ name: r[0].name, n: r.length, min: r.reduce((a, x) => a + (x.min || 0), 0) })).sort((a, b) => b[key] - a[key] || a.name.localeCompare(b.name)).slice(0, 5);
  const mins = new Map(list.map((p) => [p.id, minutes(p)]));
  return {
    year, years: Array.from({ length: now - Math.min(now, first ? +local(first, app.tz).date.slice(0, 4) : now) + 1 }, (_, i) => now - i), parties,
    stats: {
      nights: list.length, hours: Math.round(list.reduce((a, p) => a + minutes(p), 0) / 60),
      best: best.map((w) => ({ ...w, avg: Math.round(w.avg * 10) / 10 })), worst: worst.map((w) => ({ ...w, avg: Math.round(w.avg * 10) / 10 })),
      hosts: me ? tally(list.filter((p) => p.host).map((p) => ({ id: p.host, name: p.hostname }))) : [],
      regulars: me ? [...tally([...byT].flatMap(([id, r]) => (mins.has(id) ? r.map((x) => ({ id: x.person_id, name: x.name, min: mins.get(id) })) : [])), 'min')].map((x) => ({ ...x, hours: Math.round(x.min / 60) })) : [],
    },
  };
}

/** Riassunto per /classifica: b = grassetto, e = testo sicuro per la piattaforma. */
export async function rankingText(app, person, { b, e }) {
  const { year, stats: s } = await archive(app, person, 0);
  if (!s.nights) return `Nel ${year} non c'è ancora nessuna serata conclusa.`;
  const lines = [b(`Il nostro ${year}`), `${plural(s.nights, 'serata', 'serate')}, circa ${plural(s.hours, 'ora', 'ore')} insieme`];
  const add = (t, l, f) => { if (l.length) lines.push('', b(t), ...l.map((x, i) => `${i + 1}. ${f(x)}`)); };
  add('I più amati', s.best, (x) => `${e(x.title)}, ${num(x.avg)} su 5`);
  add('I meno amati', s.worst, (x) => `${e(x.title)}, ${num(x.avg)} su 5`);
  add('Chi organizza di più', s.hosts.slice(0, 3), (x) => `${e(x.name)}, ${plural(x.n, 'serata', 'serate')}`);
  add('I più presenti', s.regulars.slice(0, 3), (x) => `${e(x.name)}, ${plural(x.hours, 'ora', 'ore')}`);
  return lines.join('\n');
}
