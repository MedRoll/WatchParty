import { UserError, html, cut, safeEqual } from './util.js';
import { TBD, dayShort, local, parseWhen, validDate } from './time.js';
import { personFor, logError, setCfg } from './db.js';
import { catalog, factLine, filmName, getFilm, resolveFilm, setWish, whoLine } from './films.js';
import { cleanNick } from './letterboxd.js';
import { adoptTgCard, answer, cancelParty, createParty, dayChoices, editable, isIdea, loadParty, moveParty, refreshCards, TIMES, upcoming, when } from './parties.js';
import { cancelText, createdText, linkNickname, pollText } from './discord.js';
import { tg } from './net.js';
import { openPoll, parseOptions, vote } from './polls.js';
import { rankingText, rate, rateTg } from './archive.js';
import { approveLogin, confirmMerge, mergeAsk, readMerge } from './login.js';
import { importButtons, importFile, importHelp } from './import.js';

export const TG_COMMANDS = [
  ['serata', 'Organizza una serata: /serata Alien domani 21:30'],
  ['serate', 'Le prossime serate'],
  ['film', 'Film, serie e anime che vogliamo vedere'],
  ['aggiungi', 'Aggiungi un film, una serie o un anime: titolo o link'],
  ['scegli', 'Scegli film, serie e anime toccando le locandine'],
  ['importa', 'Porta qui la tua watchlist di Letterboxd'],
  ['calendario', 'Apri il calendario'],
  ['entra', 'Collega un telefono o un PC al sito: /entra 123456'],
  ['letterboxd', 'Toglie dalla lista i film già visti: /letterboxd nickname'],
  ['sposta', 'Cambia giorno o ora: /sposta domani 21:15'],
  ['modifica', 'Modifica una tua serata: titolo, giorno, ora, note, episodi'],
  ['annulla', 'Annulla una tua serata'],
  ['vota', 'Fai votare la data: /vota Alien venerdì 21:30, sabato 21:00'],
  ['serie', 'Una serata che si ripete, a puntate'],
  ['classifica', 'Il nostro anno di serate'],
].map(([command, description]) => ({ command, description }));

const btn = (text, callback_data) => ({ text: cut(text, 60), callback_data });
const rowsOf = (list, n) => list.reduce((a, x, i) => (i % n ? a[a.length - 1].push(x) : a.push([x]), a), []);
// Nei pulsanti: '-' da chiedere, '=' resta com'è, 'x' ora da decidere
const compact = (d, t) => `${d ? d.replace(/-/g, '') : '-'}:${t === TBD ? 'x' : t ? t.replace(':', '') : '-'}`;
const expandDate = (d) => (/^\d{8}$/.test(d) ? `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6)}` : null);
const expandTime = (t) => (t === 'x' ? TBD : /^\d{4}$/.test(t) ? `${t.slice(0, 2)}:${t.slice(2)}` : null);

export function handleTelegram(app, req, update) {
  if (!app.cfg.tg_secret || !safeEqual(req.headers.get('x-telegram-bot-api-secret-token') || '', app.cfg.tg_secret)) return new Response('no', { status: 401 });
  app.wait(process(app, update));
  return new Response('ok');
}

async function process(app, u) {
  try {
    if (u.callback_query) await onButton(app, u.callback_query);
    else if (u.message) await onMessage(app, u.message);
  } catch (e) { await logError(app, 'Telegram', e); }
}

const displayName = (f) => [f.first_name, f.last_name].filter(Boolean).join(' ') || f.username || 'Senza nome';

/** Riconosce la persona e verifica che faccia parte del gruppo collegato. */
async function identify(app, from, chatId, strict) {
  const name = cut(displayName(from), 60), inGroup = String(chatId) === app.cfg.tg_chat;
  const known = await app.one(`SELECT admin, member_until FROM accounts WHERE platform='tg' AND pid=?`, String(from.id));
  let ok = inGroup || (known?.member_until > app.now), admin = known ? !!known.admin : undefined;
  if (strict || !ok) {
    try {
      const m = await tg(app, 'getChatMember', { chat_id: app.cfg.tg_chat, user_id: from.id });
      ok = ['creator', 'administrator', 'member'].includes(m.status) || (m.status === 'restricted' && m.is_member);
      admin = ['creator', 'administrator'].includes(m.status);
    } catch { /* il bot non è amministratore: vale quanto visto nel gruppo */ }
  }
  if (!ok) throw new UserError('Non ti riconosco ancora: scrivi una volta /calendario nel gruppo, poi torna qui.');
  const person = await personFor(app, 'tg', from.id, name, admin);
  if (!(known?.member_until > app.now + 86400)) await app.run(`UPDATE accounts SET member_until=? WHERE platform='tg' AND pid=?`, app.now + 7 * 86400, String(from.id));
  return person;
}

async function onMessage(app, msg) {
  const chat = String(msg.chat.id), priv = msg.chat.type === 'private';
  if (msg.migrate_to_chat_id && chat === app.cfg.tg_chat) return setCfg(app, { tg_chat: String(msg.migrate_to_chat_id) });
  const text = (msg.text || msg.caption || '').trim();
  const doc = priv && msg.document;
  if ((!text && !doc) || msg.from?.is_bot && !msg.sender_chat) return;
  const reply = (t, kb, extra) => tg(app, 'sendMessage', {
    chat_id: msg.chat.id, text: t, parse_mode: 'HTML', link_preview_options: { is_disabled: true },
    ...(priv ? {} : { reply_parameters: { message_id: msg.message_id, allow_sending_without_reply: true } }),
    ...(msg.is_topic_message ? { message_thread_id: msg.message_thread_id } : {}),
    ...(kb ? { reply_markup: { inline_keyboard: kb } } : {}), ...extra,
  });

  const m = text.match(/^\/([a-z]+)(?:@(\w+))?(?:\s+([\s\S]*))?$/i);
  if (m?.[2] && m[2].toLowerCase() !== (app.cfg.tg_bot || '').toLowerCase()) return;
  const cmd = m?.[1].toLowerCase(), arg = (m?.[3] || '').trim();

  if (cmd === 'start' && !priv && app.cfg.tg_code && safeEqual(arg, app.cfg.tg_code)) {
    await setCfg(app, { tg_chat: chat, tg_title: msg.chat.title || 'Gruppo', tg_topic: msg.is_topic_message ? String(msg.message_thread_id) : '', tg_code: '' });
    return reply('Collegato! Le serate verranno annunciate qui.\nProva con /serata, /film o /calendario');
  }
  if (!app.cfg.tg_chat) return m && reply('Il bot non è ancora collegato a un gruppo: si fa dalla pagina di configurazione.');
  if (!priv && chat !== app.cfg.tg_chat) return m && reply('Questo bot è collegato a un altro gruppo.');
  if (!m && !priv) return;

  try {
    if (msg.sender_chat) throw new UserError('Stai scrivendo come amministratore anonimo: disattiva l\'anonimato per usare i comandi.');
    const person = await identify(app, msg.from, chat, cmd === 'annulla' || cmd === 'sposta');
    if (doc) return await reply(html(await importFile(app, { doc, chat: msg.from.id, person })));
    if (!m) return await addFlow(app, text, msg.from.id, person, reply);
    await onCommand(app, { cmd, arg, person, reply, priv, uid: msg.from.id });
  } catch (e) {
    if (!(e instanceof UserError)) await logError(app, 'comando Telegram', e);
    await reply(html(e instanceof UserError ? e.message : 'Qualcosa è andato storto. Riprova tra poco.'));
  }
}

/** I link personali si danno solo in privato; nel gruppo un pulsante apre la chat col bot. */
function personalLink(app, person, priv, where) {
  const film = where === 'film';
  return priv
    ? [[{ text: film ? 'Scegli cosa vedere' : 'Apri il calendario', url: `${app.base}/#${where}=${person.token}` }]]
    : [[{ text: film ? 'Scegli cosa vedere' : 'Apri il tuo calendario', url: `https://t.me/${app.cfg.tg_bot}?start=${where}` }]];
}

async function onCommand(app, { cmd, arg, person, reply, priv, uid }) {
  switch (cmd) {
    case 'start':
      if (/^entra\d{8}$/.test(arg)) return onCommand(app, { cmd: 'entra', arg: arg.slice(5), person, reply, priv, uid });
      if (/^entra\d{6}$/.test(arg)) return reply(`Vuoi collegare a te il dispositivo che mostra il codice <b>${arg.slice(5)}</b>?\n\nConferma solo se l'hai chiesto tu: da quel dispositivo si potrà rispondere e creare serate a tuo nome.`, [[btn('Sì, sono io', `e:${arg.slice(5)}:${uid}`)]]);
      if (arg === 'film') return onCommand(app, { cmd: 'scegli', arg: '', person, reply, priv, uid });
      if (arg === 'importa') return onCommand(app, { cmd: 'importa', arg: '', person, reply, priv, uid });
      if (arg === 'modifica') return onCommand(app, { cmd: 'modifica', arg: '', person, reply, priv, uid });
      if (arg === 'io') return onCommand(app, { cmd: 'calendario', arg: '', person, reply, priv, uid });
      return reply(`Ciao ${html(person.name)}! Questo è <b>Arkanight WatchParty</b>: da qui organizzi le serate del gruppo.\n\n1. Scegli film, serie e anime che vuoi vedere: /scegli\nHai già una watchlist su Letterboxd? Portala qui: /importa\n2. Collega Letterboxd, così i film che segni come visti spariscono dalla lista: /letterboxd nickname\n3. Crea una serata: /serata Alien domani 21:30`, personalLink(app, person, priv, 'film'));
    case 'serata': {
      if (!arg) return reply('Scrivi cosa guardare, e se vuoi anche giorno e ora:\n<code>/serata Alien domani 21:30</code>', personalLink(app, person, priv, 'io'));
      const w = parseWhen(arg, app.now, app.tz);
      if (!w.rest) { w.rest = arg; w.date = w.time = null; }
      const r = await resolveFilm(app, w.rest);
      if (r.id) return partyStep(app, { film: r.id, date: w.date, time: w.time, uid, person, show: reply });
      return reply('Quale?', r.options.map((f) => [btn(filmName(f), `s:${f.id}:${compact(w.date, w.time)}:${uid}`)]));
    }
    case 'serate': {
      const list = await upcoming(app, 10);
      return reply(list.length ? '<b>Prossime serate</b>\n\n' + list.map((p) => `<b>${html(p.title)}</b>\n${when(app, p)}`).join('\n\n') : 'Nessuna serata in programma. Creane una con /serata', personalLink(app, person, priv, 'io'));
    }
    case 'film': { const v = await filmPage(app, 0, arg); return reply(v.text, v.kb); }
    case 'aggiungi': return addFlow(app, arg, uid, person, reply);
    case 'scegli': return reply(priv ? 'Tocca le locandine di film, serie e anime che vuoi vedere. Il link è personale: non condividerlo.' : 'Ti apro la tua pagina in privato:', personalLink(app, person, priv, 'film'));
    case 'calendario': return reply(priv ? 'Dal tuo calendario rispondi alle serate e ne crei di nuove. Il link è personale: non condividerlo.' : `Il calendario del gruppo: ${app.base}`, personalLink(app, person, priv, 'io'));
    case 'importa': return priv ? reply(importHelp, importButtons) : reply('Si fa in privato, bastano un paio di minuti:', [[{ text: 'Importa la watchlist', url: `https://t.me/${app.cfg.tg_bot}?start=importa` }]]);
    case 'entra': {
      const m = await readMerge(app, arg, person);
      if (!m) return reply(html(await approveLogin(app, arg, person)));
      if (m.same) return reply('Questi account sono già uniti.');
      return reply(html(mergeAsk(m, person)), [[btn('Sì, sono miei: unisci', `u:${m.code}:${uid}`)]]);
    }
    case 'letterboxd': {
      const t = await linkNickname(app, person, cleanNick(arg), 'tg');
      const me = await app.one(`SELECT p.* FROM accounts a JOIN people p ON p.id=a.person_id WHERE a.platform='tg' AND a.pid=?`, String(uid));
      return reply(html(t), personalLink(app, me, priv, 'film'));
    }
    case 'vota': {
      const w = parseOptions(app, arg);
      if (!w.title || w.options.length < 2) return reply('Scrivi il titolo e almeno due giorni, separati da virgole:\n<code>/vota Alien venerdì 21:30, sabato 21:00, domenica</code>', personalLink(app, person, priv, 'io'));
      const r = await resolveFilm(app, w.title);
      if (!r.id) return reply(`Ci sono più titoli possibili: ${html(r.options.map(filmName).join(', '))}.\nRiscrivi il comando con l'anno, per esempio: <code>/vota ${html(filmName(r.options[0]))} venerdì 21:30, sabato</code>`);
      return reply(html(pollText(await openPoll(app, { filmId: r.id, options: w.options, person }))));
    }
    case 'serie': return reply('Le serie a puntate si creano dal sito: "Nuova serata", scegli la serie o l\'anime e spunta "Si ripete".', personalLink(app, person, priv, 'io'));
    case 'classifica': return reply(await rankingText(app, person, { b: (x) => `<b>${html(x)}</b>`, e: html }), app.base ? [[{ text: 'Vedi tutto sul sito', url: `${app.base}/#visti` }]] : undefined);
    case 'modifica': {
      const list = await editable(app, person);
      if (!list.length) return reply('Non hai serate da modificare. Può farlo solo chi le ha create o un amministratore.');
      if (!priv) return reply('Ti faccio scegliere in privato:', [[{ text: 'Modifica una serata', url: `https://t.me/${app.cfg.tg_bot}?start=modifica` }]]);
      return reply('Quale serata modifichi? Si apre il sito, già pronto. I link sono personali: non condividerli.', list.slice(0, 10).map((p) => [{ text: cut(`${p.title}, ${isIdea(p) ? 'senza data' : dayShort(local(p.starts, app.tz).date)}`, 60), url: `${app.base}/?modifica=${p.id}#io=${person.token}` }]));
    }
    case 'annulla': case 'sposta': {
      const list = await editable(app, person);
      if (!list.length) return reply('Non hai serate da modificare. Può farlo solo chi le ha create o un amministratore.');
      let to = '-:-';
      if (cmd === 'sposta' && arg) {
        const w = parseWhen(arg, app.now, app.tz);
        if (w.rest) throw new UserError('Non capisco la nuova data. Scrivi per esempio: /sposta domani 21:15, oppure solo /sposta 21:15');
        to = compact(w.date, w.time).replace(/-/g, '=');
      }
      return reply(cmd === 'annulla' ? 'Quale serata annullo?' : 'Quale serata sposto?', list.slice(0, 10).map((p) => [btn(`${p.title}, ${isIdea(p) ? 'senza data' : dayShort(local(p.starts, app.tz).date)}`, cmd === 'annulla' ? `x:${p.id}:${uid}` : `m:${p.id}:${to}:${uid}`)]));
    }
    default: if (priv) return reply('Non conosco questo comando. Prova /serata, /serate, /film, /scegli o /calendario');
  }
}

async function addFlow(app, text, uid, person, reply) {
  if (!text) throw new UserError('Scrivi il titolo o incolla un link: /aggiungi Alien');
  const r = await resolveFilm(app, text);
  if (!r.id) return reply('Quale vuoi aggiungere?', r.options.map((f) => [btn(filmName(f), `a:${f.id}:${uid}`)]));
  return reply(wishText(await setWish(app, person, r.id, true)));
}
function wishText(r) {
  return `${r.on ? 'Aggiunto' : 'Tolto'}: <b>${html(filmName(r.film))}</b>\n${factLine(r.film, html)}\n${whoLine(r.names, html)}`;
}

const dayKb = (app, make) => rowsOf(dayChoices(app, 12).map((d, i) => btn(i === 0 ? 'Oggi' : i === 1 ? 'Domani' : dayShort(d), make(d))), 3);
const timeKb = (make) => [...rowsOf(TIMES.map((t) => btn(t, make(t))), 3), [btn('Ora da decidere', make(TBD))]];

/** Chiede solo quello che manca (giorno, ora), poi crea la serata. */
async function partyStep(app, { film, date, time, uid, person, show }) {
  const f = await getFilm(app, film);
  if (!date) return show(`<b>${html(filmName(f))}</b>\nChe giorno?`, dayKb(app, (d) => `s:${film}:${compact(d, time)}:${uid}`));
  if (!time) return show(`<b>${html(filmName(f))}</b>\nA che ora? Per un orario diverso: <code>/serata ${html(f.title)} ${date.slice(8)}/${date.slice(5, 7)} 21:15</code>`, timeKb((t) => `s:${film}:${compact(date, t)}:${uid}`));
  const r = await createParty(app, { filmId: film, date, time, person });
  return show(html(createdText(app, r)));
}

const PAGE = 8;
async function filmPage(app, page, q) {
  while (new TextEncoder().encode(q).length > 40) q = q.slice(0, -1);
  const { rows, total } = await catalog(app, { q, page, size: PAGE });
  if (!rows.length) return { text: q ? `Niente nel catalogo corrisponde a "${html(q)}".` : 'Il catalogo è ancora vuoto. Aggiungi film, serie e anime con /scegli o /aggiungi', kb: [] };
  const pages = Math.ceil(total / PAGE), k0 = page * PAGE;
  const list = rows.map((f, i) => {
    return `${k0 + i + 1}. <b>${html(filmName(f))}</b>\n${factLine(f, html)}\n<i>${whoLine(f.names, html)}</i>`;
  });
  return {
    text: `<b>${q ? `Ricerca: ${html(q)}` : 'Cosa vogliamo vedere'}</b>\n\n${list.join('\n\n')}\n\nTocca un numero se vuoi vederlo anche tu.${pages > 1 ? ` Pagina ${page + 1} di ${pages}.` : ''}`,
    kb: [...rowsOf(rows.map((f, i) => btn(`＋ ${k0 + i + 1}`, `w:${f.id}:${page}:${q}`)), 4),
      ...(pages > 1 ? [[...(page ? [btn('Indietro', `p:${page - 1}:${q}`)] : []), ...(page < pages - 1 ? [btn('Avanti', `p:${page + 1}:${q}`)] : [])]] : [])],
  };
}

async function onButton(app, cb) {
  const toast = (text, show_alert = false) => tg(app, 'answerCallbackQuery', { callback_query_id: cb.id, ...(text ? { text: cut(text, 190), show_alert } : {}) }).catch(() => {});
  try {
    const chat = cb.message?.chat;
    if (!chat || !app.cfg.tg_chat || (chat.type !== 'private' && String(chat.id) !== app.cfg.tg_chat)) return toast('Questo pulsante non è più valido.');
    const [kind, ...a] = (cb.data || '').split(':');
    const person = await identify(app, cb.from, chat.id, kind === 'x' || kind === 'y' || kind === 'm');
    const show = (text, kb) => tg(app, 'editMessageText', { chat_id: chat.id, message_id: cb.message.message_id, text, parse_mode: 'HTML', link_preview_options: { is_disabled: true }, reply_markup: { inline_keyboard: kb || [] } })
      .catch((e) => { if (!/not modified/.test(e.message)) throw e; });
    const own = (uid) => { if (String(uid) !== String(cb.from.id)) throw new UserError('Questa scelta spetta a chi ha scritto il comando.'); };

    if (kind === 'r') {
      if (String(chat.id) === app.cfg.tg_chat) await adoptTgCard(app, +a[0], cb.message);
      const p = await answer(app, +a[0], person, a[1]);
      await toast({ yes: 'Segnato: ti interessa!', maybe: 'Segnato: forse.', no: 'Segnato: no.' }[a[1]]);
      return await refreshCards(app, p);
    }
    if (kind === 'o') {
      if (String(chat.id) === app.cfg.tg_chat) await app.run(`UPDATE parties SET tg_msg=?, tg_photo=? WHERE id=(SELECT party_id FROM options WHERE id=?) AND tg_msg IS NULL`, cb.message.message_id, cb.message.photo ? 1 : 0, +a[0]);
      const v = await vote(app, +a[0], person);
      await toast(v.on ? 'Voto registrato. Puoi sceglierne altri.' : 'Voto tolto.');
      return await refreshCards(app, v.party);
    }
    if (kind === 'k') {
      const p = await rate(app, +a[0], person, +a[1]), m = await rateTg(app, p);
      await toast(`Hai dato ${a[1]} su 5`);
      return await show(m.text, m.reply_markup.inline_keyboard);
    }
    if (kind === 'w') {
      const r = await setWish(app, person, +a[0]);
      await toast(r.on ? `${filmName(r.film)} è nella tua lista` : `${filmName(r.film)} tolto dalla tua lista`);
      const v = await filmPage(app, +a[1], a.slice(2).join(':'));
      return await show(v.text, v.kb);
    }
    if (kind === 'p') { const v = await filmPage(app, Math.max(0, +a[0]), a.slice(1).join(':')); await toast(); return await show(v.text, v.kb); }
    if (kind === 'e') { own(a[1]); const t = await approveLogin(app, a[0], person); await toast(); return await show(html(t)); }
    if (kind === 'u') { own(a[1]); const t = await confirmMerge(app, a[0], person); await toast(); return await show(html(t)); }
    if (kind === 'a') { own(a[1]); const r = await setWish(app, person, +a[0], true); await toast(); return await show(wishText(r)); }
    if (kind === 's') {
      own(a[3]); await toast();
      return await partyStep(app, { film: +a[0], date: expandDate(a[1]), time: expandTime(a[2]), uid: cb.from.id, person, show });
    }
    if (kind === 'x' || kind === 'y') {
      own(a[1]);
      if (kind === 'x') {
        const p = await loadParty(app, +a[0]); await toast();
        return await show(`Annullo <b>${html(p.title)}</b>, ${when(app, p)}? Avviserò il gruppo.`, p.rep_days ? [[btn('Salta solo questa volta', `y:${p.id}:${a[1]}`)], [btn('Ferma tutta la serie', `y:${p.id}:${a[1]}:s`)]] : [[btn('Sì, annulla la serata', `y:${p.id}:${a[1]}`)]]);
      }
      await toast();
      return await show(html(cancelText(app, await cancelParty(app, +a[0], person, { stop: a[2] === 's' }))));
    }
    if (kind === 'm') {
      own(a[3]); await toast();
      const id = +a[0], date = expandDate(a[1]), time = expandTime(a[2]), p = await loadParty(app, id);
      const title = `<b>${html(p.title)}</b>, ${when(app, p)}`;
      if (a[1] !== '=' && !validDate(date)) return await show(`${title}\nIn che giorno?`, [...(isIdea(p) ? [] : [[btn('Stesso giorno', `m:${id}:=:-:${a[3]}`)]]), ...dayKb(app, (d) => `m:${id}:${compact(d)}:${a[3]}`)]);
      if (a[2] !== '=' && !time) return await show(`${title}\nA che ora? Per un orario diverso: <code>/sposta 21:15</code>`, [...(a[1] === '=' || p.tbd ? [] : [[btn('Stessa ora', `m:${id}:${a[1]}:=:${a[3]}`)]]), ...timeKb((t) => `m:${id}:${a[1]}:${compact(null, t).split(':')[1]}:${a[3]}`)]);
      const n = await moveParty(app, id, { date, time }, person);
      return await show(`Fatto: <b>${html(n.title)}</b> ora è ${when(app, n)}. Ho avvisato il gruppo.`);
    }
    return await toast('Questo pulsante non è più valido.');
  } catch (e) {
    if (!(e instanceof UserError)) await logError(app, 'pulsante Telegram', e);
    await toast(e instanceof UserError ? e.message : 'Qualcosa è andato storto. Riprova tra poco.', true);
  }
}
