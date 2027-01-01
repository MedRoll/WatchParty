import { UserError, html, md, cut, norm, plural } from './util.js';
import { TBD, dayLong, dayShort, local, toUnix, validDate, validTime, whenText, addDays } from './time.js';
import { SHOWS, exactShow, factLine, factRows, getFilm, isShow, partyName } from './films.js';
import { tg, dc, hasTg, hasDc, dcAlerts } from './net.js';
import { logError } from './db.js';
import { nextOccurrence } from './series.js';

export const POSTER = 'https://image.tmdb.org/t/p/w342';
const COLOR = 0xff9eb5, COLOR_OFF = 0x6b7f7a;
export const ANSWERS = { yes: 'Mi interessa', maybe: 'Forse', no: 'No' };
/** Tipi di serata: corrispondono alle etichette del forum Discord con lo stesso nome. */
export const KINDS = ['film', 'serie tv', 'anime', 'manga', 'altro'];
const FLAGS = new Set(['r_am', 'r_30', 'started', 'ended']);

/** Con l'ora da decidere la serata occupa la giornata: vale fino a mezzanotte. */
export const minutes = (p) => (p.film && !isShow(p.film) ? p.film.runtime || 120 : p.ep ? (p.ep_n || 1) * (p.film?.runtime || (p.kind === 'anime' ? 24 : 50)) : p.kind === 'anime' ? 72 : 120);
export const duration = (p) => (p.tbd ? 60 : (minutes(p) + 20) * 60);
// status: 'on' in programma, 'idea' proposta senza data, 'off' annullata
export const isIdea = (p) => p.status === 'idea';
export const art = (p) => p.film?.poster || p.poster;
export const when = (app, p) => (isIdea(p) ? (p.poll_end ? 'data da votare' : 'data da decidere') : whenText(p.starts, app.now, app.tz, !!p.tbd));
export const dcWhen = (app, p) => (p.tbd ? when(app, p) : `<t:${p.starts}:F>`);

export const optionText = (app, o) => { const l = local(o.starts, app.tz); return o.tbd ? dayShort(l.date) : `${dayShort(l.date)} ${l.time}`; };
/** "ogni venerdì", "ogni due settimane, di venerdì", "ogni giorno" */
export function rhythm(app, p) {
  if (!p.rep_days) return '';
  const day = dayLong(local(p.rep_at || p.starts, app.tz).date).split(' ')[0];
  return p.rep_days === 1 ? 'ogni giorno' : p.rep_days === 7 ? `ogni ${day}` : `ogni due settimane, di ${day}`;
}
const episodes = (r) => (!r.ep ? '' : r.ep_n > 1 ? `, episodi ${r.ep}-${r.ep + r.ep_n - 1}` : `, episodio ${r.ep}`);

// ---- Lettura ----

export function shape(r) {
  if (!r) return null;
  const film = r.fid ? { id: r.fid, title: r.ftitle, year: r.year, runtime: r.runtime, director: r.director, actor1: r.actor1, actor2: r.actor2, poster: r.fposter, kind: r.fkind, seasons: r.seasons, episodes: r.episodes, over: r.over } : null;
  return { ...r, film, base: r.title, title: r.title + episodes(r) };
}
export const SELECT = `SELECT p.*, f.id fid, f.title ftitle, f.year, f.runtime, f.director, f.actor1, f.actor2, f.poster fposter, f.kind fkind, f.seasons, f.episodes, f.over, h.name hostname
  FROM parties p LEFT JOIN films f ON f.id=p.film_id LEFT JOIN people h ON h.id=p.host`;

export async function loadParty(app, id) {
  const p = shape(await app.one(`${SELECT} WHERE p.id=?`, id));
  if (!p) throw new UserError('Questa serata non esiste più.');
  p.people = await app.all(`SELECT r.answer, pe.id, pe.name,
    (SELECT pid FROM accounts WHERE platform='dc' AND person_id=pe.id LIMIT 1) dc,
    (SELECT pid FROM accounts WHERE platform='tg' AND person_id=pe.id LIMIT 1) tg
    FROM rsvps r JOIN people pe ON pe.id=r.person_id WHERE r.party_id=? ORDER BY pe.name`, id);
  if (p.poll_end) p.options = await app.all(`SELECT o.*, (SELECT COUNT(*) FROM votes WHERE option_id=o.id) n FROM options o WHERE o.party_id=? ORDER BY o.starts`, id);
  return p;
}
export async function upcoming(app, limit = 25) {
  return (await app.all(`${SELECT} WHERE p.status='on' AND p.starts > ? ORDER BY p.starts LIMIT ?`, app.now - 3 * 3600, limit)).map(shape);
}
export async function between(app, from, to) {
  return (await app.all(`${SELECT} WHERE p.starts BETWEEN ? AND ? ORDER BY p.starts LIMIT 400`, from, to)).map(shape);
}
export async function ideas(app, limit = 40) {
  return (await app.all(`${SELECT} WHERE p.status='idea' AND p.created > ? ORDER BY p.id DESC LIMIT ?`, app.now - 90 * 86400, limit)).map(shape);
}
export async function editable(app, person) {
  return [...(await upcoming(app)), ...(await ideas(app))].filter((p) => (isIdea(p) || p.starts > app.now) && (person.admin || p.host === person.id));
}

// ---- Schede e messaggi ----

const names = (p, a) => p.people.filter((x) => x.answer === a).map((x) => x.name);
function answerLines(p, esc) {
  return Object.entries(ANSWERS).map(([k, label]) => {
    const n = names(p, k);
    return n.length || k === 'yes' ? { label: `${{ yes: '✅', maybe: '🤔', no: '❌' }[k]} ${label} (${n.length})`, who: n.length ? esc(cut(n.join(', '), 260)) : 'ancora nessuno' } : null;
  }).filter(Boolean);
}

export function dcCard(app, p) {
  const off = p.status === 'off';
  const lines = [`🗓 ${dcWhen(app, p)}${off || p.tbd ? '' : ` (<t:${p.starts}:R>)`}`];
  if (p.film) lines.push(...factRows(p.film, md));
  if (p.rep_days) lines.push(`🔁 ${rhythm(app, p)}`);
  if (p.note) lines.push(`📝 ${md(p.note)}`);
  if (p.options) lines.push(`\n🗳 Vota tutti i giorni in cui puoi, entro <t:${p.poll_end}:f>:`, ...p.options.map((o) => `${optionText(app, o)}${o.tbd ? ' (ora da decidere)' : ''}: **${o.n}**`));
  return {
    embeds: [{
      title: cut((off ? 'ANNULLATA: ' : '') + p.title, 250), description: lines.join('\n'), color: off ? COLOR_OFF : COLOR,
      ...(app.base ? { url: `${app.base}/?serata=${p.id}` } : {}),
      ...(art(p) ? { thumbnail: { url: POSTER + art(p) } } : {}),
      fields: off ? [] : answerLines(p, md).map((l) => ({ name: l.label, value: l.who, inline: true })),
      footer: { text: `Organizza ${p.hostname || 'il gruppo'}` },
    }],
    components: off ? [] : p.options ? [{ type: 1, components: p.options.map((o) => ({ type: 2, style: 1, label: `${optionText(app, o)} (${o.n})`, custom_id: `o:${o.id}` })) },
      ...(app.base ? [{ type: 1, components: [{ type: 2, style: 5, label: 'Vota sul sito', url: `${app.base}/?serata=${p.id}` }] }] : [])] : [{ type: 1, components: [
      { type: 2, style: 3, label: 'Mi interessa', custom_id: `r:${p.id}:yes` },
      { type: 2, style: 2, label: 'Forse', custom_id: `r:${p.id}:maybe` },
      { type: 2, style: 2, label: 'No', custom_id: `r:${p.id}:no` },
      ...(app.base ? [{ type: 2, style: 5, label: 'Calendario', url: app.base }] : []),
    ] }],
    allowed_mentions: { parse: [] },
  };
}

export function tgCard(app, p) {
  const off = p.status === 'off';
  const lines = [`<b>${off ? 'ANNULLATA: ' : '🎬 '}${html(cut(p.title, 180))}</b>`, `🗓 ${when(app, p)}`];
  if (p.film) lines.push(...factRows(p.film, html, '🎥'));
  if (p.rep_days) lines.push(`🔁 ${rhythm(app, p)}`);
  if (p.note) lines.push(`📝 ${html(p.note)}`);
  if (p.options) lines.push('', `🗳 Vota tutti i giorni in cui puoi, entro ${whenText(p.poll_end, app.now, app.tz)}.`);
  lines.push(`Organizza ${html(p.hostname || 'il gruppo')}`);
  if (!off) lines.push('', ...answerLines(p, html).map((l) => `${l.label}: ${l.who}`));
  return {
    text: lines.join('\n'),
    keyboard: { inline_keyboard: off ? [] : p.options ? p.options.map((o) => [{ text: `${optionText(app, o)} (${o.n})`, callback_data: `o:${o.id}` }]) : [
      [{ text: '✅ Mi interessa', callback_data: `r:${p.id}:yes` }, { text: '🤔 Forse', callback_data: `r:${p.id}:maybe` }, { text: '❌ No', callback_data: `r:${p.id}:no` }],
      ...(app.base ? [[{ text: '🗓 Calendario', url: app.base }]] : []),
    ] },
  };
}

export function dcPing(app) {
  const v = app.cfg.dc_ping;
  if (v === 'everyone') return { text: '@everyone ', allow: { parse: ['everyone'] } };
  if (/^\d+$/.test(v || '')) return { text: `<@&${v}> `, allow: { parse: [], roles: [v] } };
  return { text: '', allow: { parse: [] } };
}
/** Menziona chi viene (o forse); se nessuno ha risposto avvisa tutti. */
export function mentions(app, p, platform) {
  const who = p.people.filter((x) => x.answer !== 'no' && x[platform]).slice(0, 40);
  if (platform === 'tg') return { text: who.map((x) => `<a href="tg://user?id=${x.tg}">${html(x.name)}</a>`).join(', ') };
  if (!who.length) return dcPing(app);
  return { text: who.map((x) => `<@${x.dc}>`).join(' ') + ' ', allow: { parse: [], users: who.map((x) => x.dc) } };
}

export async function sendTg(app, method, body) {
  const base = () => ({ chat_id: app.cfg.tg_chat, ...(app.cfg.tg_topic ? { message_thread_id: +app.cfg.tg_topic } : {}), ...body });
  return tg(app, method, base());
}

/** Manda su entrambe le piattaforme: se una non risponde, l'altra va avanti. onDc può mancare quando su Discord non si scrive. */
export async function both(app, where, { onDc, onTg }) {
  const [d, t] = await Promise.allSettled([hasDc(app) && onDc ? onDc() : null, hasTg(app) ? onTg() : null]);
  for (const x of [d, t]) if (x.status === 'rejected') await logError(app, where, x.reason);
  const used = [hasDc(app) && onDc && d, hasTg(app) && t].filter(Boolean);
  return { dc: d.value, tg: t.value, sent: !used.length || used.some((x) => x.status === 'fulfilled') };
}

/** Dove si trova la scheda Discord: un canale di testo, oppure il post nel forum. */
const dcChan = (app, p) => p.dc_chan || app.cfg.dc_channel;
const isPost = (p) => !!p.dc_msg && p.dc_chan === p.dc_msg; // nei forum il primo messaggio ha lo stesso id del post

export function postName(app, p) {
  const head = `${p.status === 'off' ? 'ANNULLATA: ' : ''}${cut(p.base, 60)}`;
  if (isIdea(p)) return `${head}, ${when(app, p)}`;
  if (p.rep_days && p.status !== 'off') return `${head}, ${rhythm(app, p)}${p.tbd ? '' : ` ${local(p.rep_at || p.starts, app.tz).time}`}`;
  const l = local(p.starts, app.tz), w = `${dayShort(l.date)}${p.tbd ? ', ora da decidere' : ` ${l.time}`}`;
  return `${head}, ${w}`;
}

/** Apre un post nel forum, con l'etichetta che corrisponde al tipo di serata. */
async function forumPost(app, p, message) {
  const forum = await dc(app, 'GET', `/channels/${app.cfg.dc_channel}`), tags = forum.available_tags || [];
  const find = (name) => tags.find((t) => norm(t.name) === name && !t.moderated);
  const tag = find(p.kind || 'altro') || find('altro') || ((forum.flags & 16) ? tags.find((t) => !t.moderated) : null);
  const post = await dc(app, 'POST', `/channels/${app.cfg.dc_channel}/threads`, {
    name: postName(app, p), auto_archive_duration: 10080, ...(tag ? { applied_tags: [tag.id] } : {}), message,
  });
  return { id: post.message?.id || post.id, chan: post.id };
}

/** Aggiorna la scheda; se nel frattempo Discord ha archiviato il post, lo riapre. */
async function editDcCard(app, p) {
  const send = () => dc(app, 'PATCH', `/channels/${dcChan(app, p)}/messages/${p.dc_msg}`, dcCard(app, p));
  try { await send(); } catch (e) {
    if (!p.dc_chan || p.dc_chan === app.cfg.dc_channel || !/archiv/i.test(e.message)) throw e;
    await dc(app, 'PATCH', `/channels/${p.dc_chan}`, { archived: false });
    await send();
  }
}
export const renamePost = (app, p) => (hasDc(app) && isPost(p) ? dc(app, 'PATCH', `/channels/${p.dc_chan}`, { name: postName(app, p) }).catch((e) => logError(app, 'titolo del post Discord', e)) : null);

export async function sendTgCard(app, p) {
  const t = tgCard(app, p);
  if (art(p)) {
    try {
      return { withPhoto: 1, id: (await sendTg(app, 'sendPhoto', { photo: POSTER + art(p), caption: t.text, parse_mode: 'HTML', reply_markup: t.keyboard })).message_id };
    } catch (e) { if (e.code !== 400 || e.migrate) throw e; }
  }
  return { withPhoto: 0, id: (await sendTg(app, 'sendMessage', { text: t.text, parse_mode: 'HTML', reply_markup: t.keyboard })).message_id };
}

/** Chi ha questo film nella propria lista (tranne chi organizza): va avvisato per nome. */
export async function wishers(app, p) {
  const r = p.film ? await app.all(`SELECT a.platform, a.pid, pe.name FROM wishes w JOIN accounts a ON a.person_id=w.person_id JOIN people pe ON pe.id=w.person_id
    WHERE w.film_id=? AND w.person_id<>? ORDER BY pe.name LIMIT 60`, p.film.id, p.host ?? 0) : [];
  const dcs = r.filter((x) => x.platform === 'dc').map((x) => x.pid), tgs = r.filter((x) => x.platform === 'tg');
  return {
    users: dcs, dc: dcs.length ? `\nVolevate vederlo: ${dcs.map((x) => `<@${x}>`).join(' ')}` : '',
    tg: tgs.length ? `Volevate vedere <b>${html(p.film.title)}</b>: ${tgs.map((x) => `<a href="tg://user?id=${x.pid}">${html(x.name)}</a>`).join(', ')}` : '',
  };
}
export async function sendTgWithWishers(app, p, wish) {
  const card = await sendTgCard(app, p);
  if (wish.tg) await sendTg(app, 'sendMessage', { text: wish.tg, parse_mode: 'HTML', reply_parameters: { message_id: card.id, allow_sending_without_reply: true } }).catch((e) => logError(app, 'avviso a chi voleva il film', e));
  return card;
}

/** @param {{next?:boolean, thread?:string}} o next: appuntamento successivo di una serie; thread: post del forum in cui continuare */
export async function announce(app, p, { next, thread } = {}) {
  const c = dcCard(app, p), ping = next ? mentions(app, p, 'dc') : dcPing(app), wish = next ? { users: [], dc: '', tg: '' } : await wishers(app, p); // per le puntate dopo la prima basta chi segue
  const loud = dcAlerts(app);
  const intro = p.options ? 'Quando lo guardiamo? Votate la data' : isIdea(p) ? 'Nuova proposta' : next ? 'Prossimo appuntamento' : 'Nuova serata';
  const res = await both(app, 'annuncio', {
    onDc: async () => {
      const message = loud ? { ...c, content: `${ping.text}${intro}: **${md(p.title)}**${wish.dc}`, allowed_mentions: { ...ping.allow, users: [...new Set([...(ping.allow.users || []), ...wish.users])] } }
        : { ...c, content: `${intro}: **${md(p.title)}**`, allowed_mentions: { parse: [] } };
      if (thread) return { id: (await dc(app, 'POST', `/channels/${thread}/messages`, message)).id, chan: thread };
      if (app.cfg.dc_forum) return forumPost(app, p, message);
      return { id: (await dc(app, 'POST', `/channels/${app.cfg.dc_channel}/messages`, message)).id, chan: app.cfg.dc_channel };
    },
    onTg: () => sendTgWithWishers(app, p, wish),
  });
  let event = null;
  if (!p.tbd && !isIdea(p)) event = await createEvent(app, p);
  await app.run(`UPDATE parties SET dc_msg=?, dc_chan=?, tg_msg=?, tg_photo=?, dc_event=? WHERE id=?`, res.dc?.id ?? null, res.dc?.chan ?? null, res.tg?.id ?? null, res.tg?.withPhoto ?? 0, event?.id ?? null, p.id);
  return res;
}

/** L'evento Discord vuole un'ora precisa: con l'ora da decidere nasce solo quando viene fissata. */
export const createEvent = (app, p) => (hasDc(app) && dcAlerts(app) ? dc(app, 'POST', `/guilds/${app.cfg.dc_guild}/scheduled-events`, eventBody(app, p)).catch((e) => logError(app, 'evento Discord', e)) : null);
export const patchEvent = (app, p, body) => (hasDc(app) && p.dc_event ? dc(app, 'PATCH', `/guilds/${app.cfg.dc_guild}/scheduled-events/${p.dc_event}`, body).catch((e) => logError(app, 'evento Discord', e)) : null);

const iso = (ts) => new Date(ts * 1000).toISOString();
export function eventBody(app, p) {
  const voice = app.cfg.dc_voice;
  return {
    name: cut(p.title, 100), privacy_level: 2, scheduled_start_time: iso(p.starts), scheduled_end_time: iso(p.starts + duration(p)),
    description: cut([p.film && factLine(p.film) + '.', p.note, app.base].filter(Boolean).join('\n'), 1000),
    ...(voice ? { entity_type: 2, channel_id: voice } : { entity_type: 3, channel_id: null, entity_metadata: { location: 'Discord' } }),
  };
}

/** Riallinea la scheda pubblicata su entrambe le piattaforme. */
export async function refreshCards(app, p, skip) {
  const t = tgCard(app, p);
  await Promise.all([
    skip !== 'dc' && hasDc(app) && p.dc_msg && editDcCard(app, p).catch((e) => logError(app, 'scheda Discord', e)),
    skip !== 'tg' && hasTg(app) && p.tg_msg && tg(app, p.tg_photo ? 'editMessageCaption' : 'editMessageText', {
      chat_id: app.cfg.tg_chat, message_id: p.tg_msg, [p.tg_photo ? 'caption' : 'text']: t.text, parse_mode: 'HTML', reply_markup: t.keyboard,
    }).catch((e) => /not modified/.test(e.message) || logError(app, 'scheda Telegram', e)),
  ]);
}

/** Pubblica la scheda dentro un post scritto a mano, dove il bot finora non aveva messo nulla. */
export async function postCard(app, p) {
  if (!hasDc(app) || p.dc_msg || !p.dc_chan) return;
  try {
    p.dc_msg = (await dc(app, 'POST', `/channels/${p.dc_chan}/messages`, { ...dcCard(app, p), allowed_mentions: { parse: [] } })).id;
    await app.run(`UPDATE parties SET dc_msg=? WHERE id=?`, p.dc_msg, p.id);
  } catch (e) { await logError(app, 'scheda nel post Discord', e); }
}

/** Avviso breve, agganciato alla scheda della serata. wish: chi aveva il titolo in lista, da menzionare. */
export async function notify(app, p, where, textDc, textTg, all, wish) {
  const ping = all ? dcPing(app) : mentions(app, p, 'dc'), who = all ? { text: '' } : mentions(app, p, 'tg');
  return both(app, where, {
    onDc: dcAlerts(app) && (() => dc(app, 'POST', `/channels/${dcChan(app, p)}/messages`, {
      content: `${ping.text}${textDc}${wish?.dc || ''}`, allowed_mentions: wish?.users.length ? { ...ping.allow, users: [...new Set([...(ping.allow.users || []), ...wish.users])] } : ping.allow,
      ...(p.dc_msg ? { message_reference: { message_id: p.dc_msg, fail_if_not_exists: false } } : {}),
    })),
    onTg: () => sendTg(app, 'sendMessage', {
      text: textTg + (who.text ? `\n${who.text}` : '') + (wish?.tg ? `\n${wish.tg}` : ''), parse_mode: 'HTML', link_preview_options: { is_disabled: true },
      ...(p.tg_msg ? { reply_parameters: { message_id: p.tg_msg, allow_sending_without_reply: true } } : {}),
    }),
  });
}

/** Riaggancia alla serata la scheda Telegram da cui arriva la risposta, se non era stata registrata. */
export async function adoptTgCard(app, partyId, message) {
  await app.run(`UPDATE parties SET tg_msg=?, tg_photo=? WHERE id=? AND tg_msg IS NULL`, message.message_id, message.photo ? 1 : 0, partyId);
}

// ---- Azioni ----

export function startTime(app, date, time) {
  if (!validDate(date)) throw new UserError('Il giorno non è valido.');
  if (time !== TBD && !validTime(time)) throw new UserError("L'ora non è valida: scrivila come 21:30.");
  const ts = toUnix(date, time === TBD ? '23:59' : time, app.tz);
  if (ts <= app.now) throw new UserError('Questa data è già passata.');
  if (ts > app.now + 366 * 86400) throw new UserError('Scegli una data entro un anno.');
  return ts;
}

/** Cosa si guarda: un titolo del catalogo, oppure uno scritto a mano. Se è una serie che esiste davvero, si aggancia la sua scheda. */
export async function pickWork(app, { filmId, title, kind }) {
  if (filmId) { const film = await getFilm(app, filmId, { fresh: true }); return { film, name: partyName(film), kind: film.kind || 'film' }; }
  const name = cut(String(title || '').trim(), 120);
  if (!name) throw new UserError('Scegli cosa guardare o scrivi un titolo.');
  kind = KINDS.includes(kind) ? kind : 'altro';
  const film = SHOWS.includes(kind) ? await exactShow(app, name).then((id) => id && getFilm(app, id, { fresh: true })).catch(() => null) : null;
  return { film, name, kind };
}

/** Crea la serata e la annuncia ovunque. Un doppio tocco non ne crea due. */
export async function createParty(app, { filmId, title, kind, date, time, note, person, rep }) {
  const starts = startTime(app, date, time);
  const { film, name, kind: k } = await pickWork(app, { filmId, title, kind });
  const tbd = time === TBD ? 1 : 0, s = k === 'film' ? {} : checkSeries(rep, film);
  const near = tbd ? null : await app.one(`SELECT title, starts FROM parties WHERE status='on' AND tbd=0 AND ABS(starts-?)<10800 LIMIT 1`, starts);
  const soon = starts - app.now < 40 * 60 ? 1 : 0;
  const row = await app.one(`INSERT INTO parties(film_id,title,starts,note,host,created,changed,r_30,tbd,kind,poster,rep_days,rep_at,ep,ep_n,ep_last) VALUES(?,?,?,?,?,?,?,?,?,?,NULL,?,?,?,?,?) ON CONFLICT DO NOTHING RETURNING id`,
    film?.id ?? null, name, starts, cut(String(note || '').trim(), 300) || null, person.id, app.now, app.now, soon, tbd, k, s.days ?? null, s.days ? starts : null, s.ep ?? null, s.n ?? null, s.last ?? null);
  if (!row) {
    const old = await app.one(`SELECT id FROM parties WHERE status='on' AND title=? AND starts=?`, name, starts);
    return { party: await loadParty(app, old.id), existed: true };
  }
  await app.run(`INSERT INTO rsvps(party_id,person_id,answer) VALUES(?,?,'yes')`, row.id, person.id);
  const party = await loadParty(app, row.id);
  const res = await announce(app, party);
  return { party, near, sent: res.sent };
}

/** Proposta senza data: si pubblica subito, il giorno si fissa o si vota dopo. */
export async function createIdea(app, { filmId, title, kind, note, person }) {
  const { film, name, kind: k } = await pickWork(app, { filmId, title, kind });
  const row = await app.one(`INSERT INTO parties(film_id,title,starts,note,host,status,created,changed,tbd,kind) SELECT ?1,?2,0,?3,?4,'idea',?5,?5,1,?6
    WHERE NOT EXISTS(SELECT 1 FROM parties WHERE status='idea' AND title=?2 AND created>?5-90*86400) RETURNING id`,
  film?.id ?? null, name, cut(String(note || '').trim(), 300) || null, person.id, app.now, k);
  if (!row) return { party: await loadParty(app, (await app.one(`SELECT id FROM parties WHERE status='idea' AND title=? ORDER BY id DESC LIMIT 1`, name)).id), existed: true };
  await app.run(`INSERT INTO rsvps(party_id,person_id,answer) VALUES(?,?,'yes')`, row.id, person.id);
  const party = await loadParty(app, row.id);
  return { party, sent: (await announce(app, party)).sent };
}

/** Toglie la data a una serata: torna tra le proposte con le risposte già date. more: altre modifiche da dire nello stesso avviso. */
export async function unfixParty(app, id, person, more = null) {
  const old = await loadParty(app, id);
  mayEdit(old, person);
  if (isIdea(old)) return old;
  if (old.starts <= app.now) throw new UserError('Questa serata è già iniziata.');
  await app.run(`UPDATE parties SET status='idea', starts=0, tbd=1, rep_days=NULL, rep_at=NULL, r_am=0, r_30=0, dc_event=NULL, created=?1, changed=?1, seq=seq+1 WHERE id=?2 AND status='on'`, app.now, id);
  const p = await loadParty(app, id);
  await refreshCards(app, p);
  await notify(app, p, 'data tolta', `Data da decidere: **${md(p.title)}** non è più ${dcWhen(app, old)}.${more?.dc || ''}`, `🗓 Data da decidere: <b>${html(p.title)}</b> non è più ${when(app, old)}.${more?.tg || ''}`, false, more?.wish);
  await renamePost(app, p);
  await patchEvent(app, old, { status: 4 });
  return p;
}

/** Serie a puntate: ogni quanti giorni, da quale episodio, quanti per volta, fino a quale. */
export function checkSeries(rep, film) {
  if (!rep) return {};
  const int = (v, max) => { const n = Math.floor(+v); return n >= 1 && n <= max ? n : null; };
  const days = +rep.days || 0, ep = int(rep.ep, 9999), n = ep ? int(rep.n, 24) || 1 : null;
  // Se la serie è finita e si sa quanti episodi ha, si ferma da sola.
  const last = ep ? int(rep.last, 9999) || (days && film?.over && film.episodes >= ep ? film.episodes : null) : null;
  if (days && ![1, 7, 14].includes(days)) throw new UserError('Scegli se si ripete ogni giorno, ogni settimana o ogni due settimane.');
  if (last && last < ep) throw new UserError("L'ultimo episodio viene prima di quello da cui partite.");
  return { days: days || null, ep, n: last ? Math.min(n, last - ep + 1) : n, last };
}

export function mayEdit(p, person) {
  if (p.status === 'off') throw new UserError('Questa serata è stata annullata.');
  if (p.host !== person.id && !person.admin) throw new UserError(`Può farlo solo chi ha creato la serata (${p.hostname || '?'}) o un amministratore.`);
}

/** @param {{stop?:boolean}} o stop: ferma tutta la serie, invece di saltare solo questa volta */
export async function cancelParty(app, id, person, { stop } = {}) {
  let p = await loadParty(app, id);
  mayEdit(p, person);
  const idea = isIdea(p), past = !idea && p.starts + duration(p) < app.now, skip = p.rep_days && !stop && !past, was = p;
  const done = await app.one(`UPDATE parties SET status='off', poll_end=NULL, changed=?, seq=seq+1 WHERE id=? AND status<>'off' RETURNING id`, app.now, id);
  if (!done) return p;
  p = { ...p, status: 'off', options: null };
  if (past) return p; // tolta dall'archivio perché non si è fatta: nessun avviso
  await refreshCards(app, p);
  if (idea) await notify(app, p, 'proposta ritirata', `Proposta ritirata: **${md(p.title)}**.`, `❌ Proposta ritirata: <b>${html(p.title)}</b>.`);
  else if (skip) await notify(app, p, 'annullamento', `Questa volta si salta: **${md(p.title)}**, ${dcWhen(app, p)}.`, `⏭ Questa volta si salta: <b>${html(p.title)}</b>, ${when(app, p)}.`);
  else await notify(app, p, 'annullamento', `Serata annullata: **${md(p.title)}**, ${dcWhen(app, p)}.`, `❌ Serata annullata: <b>${html(p.title)}</b>, ${when(app, p)}.`);
  if (!skip) await renamePost(app, p);
  await patchEvent(app, p, { status: p.started ? 3 : 4 });
  if (skip) p.next = await nextOccurrence(app, was, { same: true });
  return p;
}

/** Cambia giorno, ora o entrambi. Quello che non viene indicato resta com'è. more: altre modifiche da dire nello stesso avviso. */
export async function moveParty(app, id, { date, time }, person, reason = '', more = null) {
  const old = await loadParty(app, id);
  mayEdit(old, person);
  const idea = isIdea(old);
  if (!idea && old.starts <= app.now) throw new UserError('Questa serata è già iniziata.');
  if (idea && !date) throw new UserError('Questa proposta non ha ancora un giorno: indica anche quello.');
  const was = idea ? {} : local(old.starts, app.tz);
  date ||= was.date; time ||= idea || old.tbd ? TBD : was.time;
  const starts = startTime(app, date, time), tbd = time === TBD ? 1 : 0;
  if (!idea && starts === old.starts && tbd === old.tbd) throw new UserError(old.tbd ? "Non è cambiato nulla: indica l'ora o un altro giorno." : 'La serata è già fissata in quel momento.');
  // Una serie nata con l'ora da decidere prende da qui il suo orario fisso.
  const slot = old.rep_days && old.tbd && !tbd ? starts : old.rep_at;
  const r = await app.run(`UPDATE OR IGNORE parties SET status='on', poll_end=NULL, rep_at=?, starts=?, tbd=?, changed=?, seq=seq+1, r_am=0, r_30=? WHERE id=?`, slot, starts, tbd, app.now, starts - app.now < 40 * 60 ? 1 : 0, id);
  if (!r.meta.changes) throw new UserError('Esiste già una serata uguale in quel momento.');
  const p = await loadParty(app, id);
  await refreshCards(app, p);
  if (idea) {
    await notify(app, p, 'data decisa', `${reason || 'Data decisa'}: **${md(p.title)}** è ${dcWhen(app, p)}.${more?.dc || ''}`, `🗓 ${reason || 'Data decisa'}: <b>${html(p.title)}</b> è ${when(app, p)}.${more?.tg || ''}`, true, more?.wish);
  } else if (old.tbd && !tbd && date === was.date) {
    await notify(app, p, 'ora decisa', `Ora decisa: **${md(p.title)}** è ${dcWhen(app, p)}.${more?.dc || ''}`, `🕘 Ora decisa: <b>${html(p.title)}</b> è ${when(app, p)}.${more?.tg || ''}`, true, more?.wish);
  } else {
    const ask = 'Se non puoi più, cambia la tua risposta.';
    await notify(app, p, 'spostamento', `Serata spostata: **${md(p.title)}** ora è ${dcWhen(app, p)}. Prima era ${dcWhen(app, old)}.${more?.dc || ''} ${ask}`, `🔁 Serata spostata: <b>${html(p.title)}</b> ora è ${when(app, p)}. Prima era ${when(app, old)}.${more?.tg || ''} ${ask}`, false, more?.wish);
  }
  await renamePost(app, p);
  if (tbd) {
    if (p.dc_event) { await patchEvent(app, p, { status: 4 }); await app.run(`UPDATE parties SET dc_event=NULL WHERE id=?`, id); }
  } else if (p.dc_event) await patchEvent(app, p, { scheduled_start_time: iso(starts), scheduled_end_time: iso(starts + duration(p)) });
  else { const ev = await createEvent(app, p); if (ev?.id) await app.run(`UPDATE parties SET dc_event=? WHERE id=?`, ev.id, id); }
  return p;
}

export async function answer(app, id, person, value) {
  if (!ANSWERS[value]) throw new UserError('Risposta non valida.');
  const p = await loadParty(app, id);
  if (p.status === 'off') throw new UserError('Questa serata è stata annullata.');
  if (!isIdea(p) && p.starts + duration(p) < app.now) throw new UserError('Questa serata è già finita.');
  await app.run(`INSERT INTO rsvps(party_id,person_id,answer) VALUES(?,?,?) ON CONFLICT(party_id,person_id) DO UPDATE SET answer=excluded.answer, src=NULL`, id, person.id, value);
  return loadParty(app, id);
}

// ---- Promemoria: eseguito ogni 5 minuti ----

async function claim(app, id, flag) {
  if (!FLAGS.has(flag)) throw new Error(flag);
  return !!(await app.one(`UPDATE parties SET ${flag}=1 WHERE id=? AND ${flag}=0 RETURNING id`, id));
}

export async function tickParties(app) {
  const rows = await app.all(`SELECT id,starts,changed,tbd,r_am,r_30,started,ended FROM parties WHERE status='on' AND ended=0 AND starts < ? ORDER BY starts LIMIT 6`, app.now + 86400);
  const here = local(app.now, app.tz);
  for (const r of rows) {
    const left = r.starts - app.now;
    if (left > 0) {
      const ten = toUnix(here.date, '10:00', app.tz);
      if (!r.r_30 && !r.tbd && left <= 31 * 60) {
        if (!(await claim(app, r.id, 'r_30'))) continue;
        const p = await loadParty(app, r.id), min = Math.max(1, Math.round(left / 60));
        const res = await notify(app, p, 'promemoria', `Si comincia tra ${min} minuti: **${md(p.title)}**${app.cfg.dc_voice ? ` in <#${app.cfg.dc_voice}>` : ''}.`,
          `⏰ Si comincia tra ${min} minuti: <b>${html(p.title)}</b>.`);
        if (!res.sent && left > 10 * 60) await app.run(`UPDATE parties SET r_30=0 WHERE id=?`, r.id);
      } else if (!r.r_am && local(r.starts, app.tz).date === here.date && app.now >= ten && r.changed < ten && left > 2 * 3600) {
        if (!(await claim(app, r.id, 'r_am'))) continue;
        const p = await loadParty(app, r.id), yes = names(p, 'yes').length;
        const tail = (yes ? `Per ora ${plural(yes, 'persona interessata', 'persone interessate')}.` : 'Nessuno ha ancora risposto.') + (p.tbd ? ` ${p.hostname || 'Chi organizza'} può fissare l'ora con /sposta` : '');
        const w = when(app, p);
        const res = await notify(app, p, 'avviso del mattino', `Promemoria: **${md(p.title)}** ${w}. ${md(tail)}`, `☀️ Promemoria: <b>${html(p.title)}</b> ${w}. ${html(tail)}`, true);
        if (!res.sent) await app.run(`UPDATE parties SET r_am=0 WHERE id=?`, r.id);
      }
      continue;
    }
    const p = await loadParty(app, r.id), over = app.now > p.starts + duration(p);
    const flag = over ? 'ended' : 'started';
    if (r.tbd && !over) continue;
    if (r[flag] || !(await claim(app, r.id, flag))) continue;
    await patchEvent(app, p, { status: over ? 3 : 2 });
    if (over && p.rep_days) await nextOccurrence(app, p);
  }
}

// ---- Scelte rapide per i comandi ----

export function dayChoices(app, n = 25) {
  const today = local(app.now, app.tz).date;
  return Array.from({ length: n }, (_, i) => addDays(today, i));
}
export const TIMES = ['18:00', '19:00', '20:00', '20:30', '21:00', '21:30', '22:00', '22:30', '23:00'];
