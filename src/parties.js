import { UserError, html, md, cut, norm, plural } from './util.js';
import { TBD, dayShort, local, toUnix, validDate, validTime, whenText, addDays } from './time.js';
import { getFilm, filmName, filmFacts, showPoster } from './films.js';
import { tg, dc, hasTg, hasDc } from './net.js';
import { logError } from './db.js';

const POSTER = 'https://image.tmdb.org/t/p/w342';
const COLOR = 0xff9eb5, COLOR_OFF = 0x6b7f7a;
export const ANSWERS = { yes: 'Mi interessa', maybe: 'Forse', no: 'No' };
/** Tipi di serata: corrispondono alle etichette del forum Discord con lo stesso nome. */
export const KINDS = ['film', 'serie tv', 'anime', 'manga', 'altro'];
const FLAGS = new Set(['r_am', 'r_30', 'started', 'ended']);

/** Con l'ora da decidere la serata occupa la giornata: vale fino a mezzanotte. */
export const duration = (p) => (p.tbd ? 60 : ((p.film?.runtime || 130) + 20) * 60);
// status: 'on' in programma, 'idea' proposta senza data, 'off' annullata
export const isIdea = (p) => p.status === 'idea';
const art = (p) => p.film?.poster || p.poster;
export const when = (app, p) => (isIdea(p) ? 'data da decidere' : whenText(p.starts, app.now, app.tz, !!p.tbd));
const dcWhen = (app, p) => (p.tbd ? when(app, p) : `<t:${p.starts}:F>`);

// ---- Lettura ----

function shape(r) {
  if (!r) return null;
  const film = r.fid ? { id: r.fid, title: r.ftitle, year: r.year, runtime: r.runtime, director: r.director, actor1: r.actor1, actor2: r.actor2, poster: r.fposter } : null;
  return { ...r, film };
}
const SELECT = `SELECT p.*, f.id fid, f.title ftitle, f.year, f.runtime, f.director, f.actor1, f.actor2, f.poster fposter, h.name hostname
  FROM parties p LEFT JOIN films f ON f.id=p.film_id LEFT JOIN people h ON h.id=p.host`;

export async function loadParty(app, id) {
  const p = shape(await app.one(`${SELECT} WHERE p.id=?`, id));
  if (!p) throw new UserError('Questa serata non esiste più.');
  p.people = await app.all(`SELECT r.answer, pe.id, pe.name,
    (SELECT pid FROM accounts WHERE platform='dc' AND person_id=pe.id LIMIT 1) dc,
    (SELECT pid FROM accounts WHERE platform='tg' AND person_id=pe.id LIMIT 1) tg
    FROM rsvps r JOIN people pe ON pe.id=r.person_id WHERE r.party_id=? ORDER BY pe.name`, id);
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
  const off = p.status === 'off', f = p.film && filmFacts(p.film);
  const lines = [`🗓 ${dcWhen(app, p)}${off || p.tbd ? '' : ` (<t:${p.starts}:R>)`}`];
  if (f) lines.push(`⏱ ${f.durata}`, `🎬 Regia: ${md(f.regia)}`, `🎭 ${md(f.attori)}`);
  if (p.note) lines.push(`📝 ${md(p.note)}`);
  return {
    embeds: [{
      title: cut((off ? 'ANNULLATA: ' : '') + p.title, 250), description: lines.join('\n'), color: off ? COLOR_OFF : COLOR,
      ...(app.base ? { url: `${app.base}/?serata=${p.id}` } : {}),
      ...(art(p) ? { thumbnail: { url: POSTER + art(p) } } : {}),
      fields: off ? [] : answerLines(p, md).map((l) => ({ name: l.label, value: l.who, inline: true })),
      footer: { text: `Organizza ${p.hostname || 'il gruppo'}` },
    }],
    components: off ? [] : [{ type: 1, components: [
      { type: 2, style: 3, label: 'Mi interessa', custom_id: `r:${p.id}:yes` },
      { type: 2, style: 2, label: 'Forse', custom_id: `r:${p.id}:maybe` },
      { type: 2, style: 2, label: 'No', custom_id: `r:${p.id}:no` },
      ...(app.base ? [{ type: 2, style: 5, label: 'Calendario', url: app.base }] : []),
    ] }],
    allowed_mentions: { parse: [] },
  };
}

export function tgCard(app, p) {
  const off = p.status === 'off', f = p.film && filmFacts(p.film);
  const lines = [`<b>${off ? 'ANNULLATA: ' : '🎬 '}${html(cut(p.title, 180))}</b>`, `🗓 ${when(app, p)}`];
  if (f) lines.push(`⏱ ${f.durata}`, `🎥 Regia: ${html(f.regia)}`, `🎭 ${html(f.attori)}`);
  if (p.note) lines.push(`📝 ${html(p.note)}`);
  lines.push(`Organizza ${html(p.hostname || 'il gruppo')}`);
  if (!off) lines.push('', ...answerLines(p, html).map((l) => `${l.label}: ${l.who}`));
  return {
    text: lines.join('\n'),
    keyboard: { inline_keyboard: off ? [] : [
      [{ text: '✅ Mi interessa', callback_data: `r:${p.id}:yes` }, { text: '🤔 Forse', callback_data: `r:${p.id}:maybe` }, { text: '❌ No', callback_data: `r:${p.id}:no` }],
      ...(app.base ? [[{ text: '🗓 Calendario', url: app.base }]] : []),
    ] },
  };
}

function dcPing(app) {
  const v = app.cfg.dc_ping;
  if (v === 'everyone') return { text: '@everyone ', allow: { parse: ['everyone'] } };
  if (/^\d+$/.test(v || '')) return { text: `<@&${v}> `, allow: { parse: [], roles: [v] } };
  return { text: '', allow: { parse: [] } };
}
/** Menziona chi viene (o forse); se nessuno ha risposto avvisa tutti. */
function mentions(app, p, platform) {
  const who = p.people.filter((x) => x.answer !== 'no' && x[platform]).slice(0, 40);
  if (platform === 'tg') return { text: who.map((x) => `<a href="tg://user?id=${x.tg}">${html(x.name)}</a>`).join(', ') };
  if (!who.length) return dcPing(app);
  return { text: who.map((x) => `<@${x.dc}>`).join(' ') + ' ', allow: { parse: [], users: who.map((x) => x.dc) } };
}

async function sendTg(app, method, body) {
  const base = () => ({ chat_id: app.cfg.tg_chat, ...(app.cfg.tg_topic ? { message_thread_id: +app.cfg.tg_topic } : {}), ...body });
  return tg(app, method, base());
}

/** Esegue su entrambe le piattaforme: se una non risponde, l'altra va avanti. */
export async function both(app, where, { onDc, onTg }) {
  const [d, t] = await Promise.allSettled([hasDc(app) ? onDc() : null, hasTg(app) ? onTg() : null]);
  for (const x of [d, t]) if (x.status === 'rejected') await logError(app, where, x.reason);
  const used = [hasDc(app) && d, hasTg(app) && t].filter(Boolean);
  return { dc: d.value, tg: t.value, sent: !used.length || used.some((x) => x.status === 'fulfilled') };
}

/** Dove si trova la scheda Discord: un canale di testo, oppure il post nel forum. */
const dcChan = (app, p) => p.dc_chan || app.cfg.dc_channel;
const isPost = (p) => !!p.dc_msg && p.dc_chan === p.dc_msg; // nei forum il primo messaggio ha lo stesso id del post

function postName(app, p) {
  const l = local(p.starts, app.tz), w = `${dayShort(l.date)}${p.tbd ? ', ora da decidere' : ` ${l.time}`}`;
  return `${p.status === 'off' ? 'ANNULLATA: ' : ''}${cut(p.title, 60)}, ${w}`;
}

/** Apre un post nel forum, con l'etichetta che corrisponde al tipo di serata. */
async function forumPost(app, p, message) {
  const forum = await dc(app, 'GET', `/channels/${app.cfg.dc_channel}`), tags = forum.available_tags || [];
  const find = (name) => tags.find((t) => norm(t.name) === name && !t.moderated);
  const tag = find(p.film ? 'film' : p.kind || 'altro') || find('altro') || ((forum.flags & 16) ? tags.find((t) => !t.moderated) : null);
  const post = await dc(app, 'POST', `/channels/${app.cfg.dc_channel}/threads`, {
    name: postName(app, p), auto_archive_duration: 10080, ...(tag ? { applied_tags: [tag.id] } : {}), message,
  });
  return { id: post.message?.id || post.id, chan: post.id };
}

/** Aggiorna la scheda; se nel frattempo Discord ha archiviato il post, lo riapre. */
async function editDcCard(app, p) {
  const send = () => dc(app, 'PATCH', `/channels/${dcChan(app, p)}/messages/${p.dc_msg}`, dcCard(app, p));
  try { await send(); } catch (e) {
    if (!isPost(p) || !/archiv/i.test(e.message)) throw e;
    await dc(app, 'PATCH', `/channels/${p.dc_chan}`, { archived: false });
    await send();
  }
}
const renamePost = (app, p) => (hasDc(app) && isPost(p) ? dc(app, 'PATCH', `/channels/${p.dc_chan}`, { name: postName(app, p) }).catch((e) => logError(app, 'titolo del post Discord', e)) : null);

export async function sendTgCard(app, p) {
  const t = tgCard(app, p);
  if (art(p)) {
    try {
      return { withPhoto: 1, id: (await sendTg(app, 'sendPhoto', { photo: POSTER + art(p), caption: t.text, parse_mode: 'HTML', reply_markup: t.keyboard })).message_id };
    } catch (e) { if (e.code !== 400 || e.migrate) throw e; }
  }
  return { withPhoto: 0, id: (await sendTg(app, 'sendMessage', { text: t.text, parse_mode: 'HTML', reply_markup: t.keyboard })).message_id };
}

export async function announce(app, p) {
  const c = dcCard(app, p), ping = dcPing(app);
  const res = await both(app, 'annuncio', {
    onDc: async () => {
      const message = { ...c, content: `${ping.text}Nuova serata: **${md(p.title)}**`, allowed_mentions: ping.allow };
      if (app.cfg.dc_forum) return forumPost(app, p, message);
      return { id: (await dc(app, 'POST', `/channels/${app.cfg.dc_channel}/messages`, message)).id, chan: app.cfg.dc_channel };
    },
    onTg: () => sendTgCard(app, p),
  });
  let event = null;
  if (!p.tbd) event = await createEvent(app, p);
  await app.run(`UPDATE parties SET dc_msg=?, dc_chan=?, tg_msg=?, tg_photo=?, dc_event=? WHERE id=?`, res.dc?.id ?? null, res.dc?.chan ?? null, res.tg?.id ?? null, res.tg?.withPhoto ?? 0, event?.id ?? null, p.id);
  return res;
}

/** L'evento Discord vuole un'ora precisa: con l'ora da decidere nasce solo quando viene fissata. */
export const createEvent = (app, p) => (hasDc(app) ? dc(app, 'POST', `/guilds/${app.cfg.dc_guild}/scheduled-events`, eventBody(app, p)).catch((e) => logError(app, 'evento Discord', e)) : null);
const patchEvent = (app, p, body) => (hasDc(app) && p.dc_event ? dc(app, 'PATCH', `/guilds/${app.cfg.dc_guild}/scheduled-events/${p.dc_event}`, body).catch((e) => logError(app, 'evento Discord', e)) : null);

const iso = (ts) => new Date(ts * 1000).toISOString();
function eventBody(app, p) {
  const f = p.film && filmFacts(p.film), voice = app.cfg.dc_voice;
  return {
    name: cut(p.title, 100), privacy_level: 2, scheduled_start_time: iso(p.starts), scheduled_end_time: iso(p.starts + duration(p)),
    description: cut([f && `${f.durata}. Regia: ${f.regia}. Con ${f.attori}.`, p.note, app.base].filter(Boolean).join('\n'), 1000),
    ...(voice ? { entity_type: 2, channel_id: voice } : { entity_type: 3, channel_id: null, entity_metadata: { location: 'Discord' } }),
  };
}

/** Riallinea la scheda pubblicata su entrambe le piattaforme. */
export async function refreshCards(app, p, skip) {
  const t = tgCard(app, p);
  await Promise.all([
    skip !== 'dc' && hasDc(app) && p.dc_msg && editDcCard(app, p).catch((e) => logError(app, 'scheda Discord', e)),
    hasTg(app) && p.tg_msg && tg(app, p.tg_photo ? 'editMessageCaption' : 'editMessageText', {
      chat_id: app.cfg.tg_chat, message_id: p.tg_msg, [p.tg_photo ? 'caption' : 'text']: t.text, parse_mode: 'HTML', reply_markup: t.keyboard,
    }).catch((e) => /not modified/.test(e.message) || logError(app, 'scheda Telegram', e)),
  ]);
}

/** Avviso breve, agganciato alla scheda della serata. */
async function notify(app, p, where, textDc, textTg, all) {
  const ping = all ? dcPing(app) : mentions(app, p, 'dc'), who = all ? { text: '' } : mentions(app, p, 'tg');
  return both(app, where, {
    onDc: () => dc(app, 'POST', `/channels/${dcChan(app, p)}/messages`, {
      content: `${ping.text}${textDc}`, allowed_mentions: ping.allow,
      ...(p.dc_msg ? { message_reference: { message_id: p.dc_msg, fail_if_not_exists: false } } : {}),
    }),
    onTg: () => sendTg(app, 'sendMessage', {
      text: textTg + (who.text ? `\n${who.text}` : ''), parse_mode: 'HTML', link_preview_options: { is_disabled: true },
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

/** Crea la serata e la annuncia ovunque. Un doppio tocco non ne crea due. */
export async function createParty(app, { filmId, title, kind, date, time, note, person }) {
  const starts = startTime(app, date, time);
  const film = filmId ? await getFilm(app, filmId) : null;
  const name = film ? filmName(film) : cut(String(title || '').trim(), 120);
  if (!name) throw new UserError('Scegli un film o scrivi un titolo.');
  const poster = !film && ['serie tv', 'anime'].includes(kind) ? await showPoster(app, name).catch(() => null) : null;
  const tbd = time === TBD ? 1 : 0;
  const near = tbd ? null : await app.one(`SELECT title, starts FROM parties WHERE status='on' AND tbd=0 AND ABS(starts-?)<10800 LIMIT 1`, starts);
  const soon = starts - app.now < 40 * 60 ? 1 : 0;
  const row = await app.one(`INSERT INTO parties(film_id,title,starts,note,host,created,changed,r_30,tbd,kind,poster) VALUES(?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT DO NOTHING RETURNING id`,
    film?.id ?? null, name, starts, cut(String(note || '').trim(), 300) || null, person.id, app.now, app.now, soon, tbd, film ? 'film' : KINDS.includes(kind) ? kind : 'altro', poster);
  if (!row) {
    const old = await app.one(`SELECT id FROM parties WHERE status='on' AND title=? AND starts=?`, name, starts);
    return { party: await loadParty(app, old.id), existed: true };
  }
  await app.run(`INSERT INTO rsvps VALUES(?,?,'yes')`, row.id, person.id);
  const party = await loadParty(app, row.id);
  const res = await announce(app, party);
  return { party, near, sent: res.sent };
}

function mayEdit(p, person) {
  if (p.status === 'off') throw new UserError('Questa serata è stata annullata.');
  if (p.host !== person.id && !person.admin) throw new UserError(`Può farlo solo chi ha creato la serata (${p.hostname || '?'}) o un amministratore.`);
}

export async function cancelParty(app, id, person) {
  let p = await loadParty(app, id);
  mayEdit(p, person);
  const idea = isIdea(p);
  const done = await app.one(`UPDATE parties SET status='off', changed=?, seq=seq+1 WHERE id=? AND status<>'off' RETURNING id`, app.now, id);
  if (!done) return p;
  p = { ...p, status: 'off' };
  await refreshCards(app, p);
  if (idea) await notify(app, p, 'proposta ritirata', `Proposta ritirata: **${md(p.title)}**.`, `❌ Proposta ritirata: <b>${html(p.title)}</b>.`);
  else await notify(app, p, 'annullamento', `Serata annullata: **${md(p.title)}**, ${dcWhen(app, p)}.`, `❌ Serata annullata: <b>${html(p.title)}</b>, ${when(app, p)}.`);
  await renamePost(app, p);
  await patchEvent(app, p, { status: p.started ? 3 : 4 });
  return p;
}

/** Cambia giorno, ora o entrambi. Quello che non viene indicato resta com'è. */
export async function moveParty(app, id, { date, time }, person) {
  const old = await loadParty(app, id);
  mayEdit(old, person);
  const idea = isIdea(old);
  if (!idea && old.starts <= app.now) throw new UserError('Questa serata è già iniziata.');
  if (idea && !date) throw new UserError('Questa proposta non ha ancora un giorno: indica anche quello.');
  const was = idea ? {} : local(old.starts, app.tz);
  date ||= was.date; time ||= idea || old.tbd ? TBD : was.time;
  const starts = startTime(app, date, time), tbd = time === TBD ? 1 : 0;
  if (!idea && starts === old.starts && tbd === old.tbd) throw new UserError(old.tbd ? "Non è cambiato nulla: indica l'ora o un altro giorno." : 'La serata è già fissata in quel momento.');
  const r = await app.run(`UPDATE OR IGNORE parties SET status='on', starts=?, tbd=?, changed=?, seq=seq+1, r_am=0, r_30=? WHERE id=?`, starts, tbd, app.now, starts - app.now < 40 * 60 ? 1 : 0, id);
  if (!r.meta.changes) throw new UserError('Esiste già una serata uguale in quel momento.');
  const p = await loadParty(app, id);
  await refreshCards(app, p);
  if (idea) {
    await notify(app, p, 'data decisa', `Data decisa: **${md(p.title)}** è ${dcWhen(app, p)}.`, `🗓 Data decisa: <b>${html(p.title)}</b> è ${when(app, p)}.`, true);
  } else if (old.tbd && !tbd && date === was.date) {
    await notify(app, p, 'ora decisa', `Ora decisa: **${md(p.title)}** è ${dcWhen(app, p)}.`, `🕘 Ora decisa: <b>${html(p.title)}</b> è ${when(app, p)}.`, true);
  } else {
    const ask = 'Se non puoi più, cambia la tua risposta.';
    await notify(app, p, 'spostamento', `Serata spostata: **${md(p.title)}** ora è ${dcWhen(app, p)}. Prima era ${dcWhen(app, old)}. ${ask}`, `🔁 Serata spostata: <b>${html(p.title)}</b> ora è ${when(app, p)}. Prima era ${when(app, old)}. ${ask}`);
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
  await app.run(`INSERT INTO rsvps VALUES(?,?,?) ON CONFLICT(party_id,person_id) DO UPDATE SET answer=excluded.answer`, id, person.id, value);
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
  }
}

// ---- Scelte rapide per i comandi ----

export function dayChoices(app, n = 25) {
  const today = local(app.now, app.tz).date;
  return Array.from({ length: n }, (_, i) => addDays(today, i));
}
export const TIMES = ['18:00', '19:00', '20:00', '20:30', '21:00', '21:30', '22:00', '22:30', '23:00'];
